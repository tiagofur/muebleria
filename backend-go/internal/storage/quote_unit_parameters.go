package storage

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"reflect"

	"github.com/jackc/pgx/v5"

	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/domain/engine"
)

// Contrato (#1884): lleva los parámetros tipados de cada unidad a las líneas
// que se cobran. Lo consumen la proyección, Q1, la recotización, la
// actualización de precios y el precio vivo; el motor los aplica.

// designUnitParametersPriceable refuses a designed unit whose dimensions or
// typed parameters have no price. module is the unit's definition.
func designUnitParametersPriceable(parameters map[string]any, module domain.Module) error {
	hasDimension := len(domain.TypedFurnitureParameters(parameters)) != len(parameters)
	if hasDimension && domain.CommercialDimsFromParameters(parameters) == nil {
		return &engine.UnitParametersError{Furniture: engine.FurnitureLabel(module), Reason: "le faltan medidas"}
	}
	_, err := engine.PriceableUnitParameters(module, parameters)
	return err
}

// quoteUnitParametersError checks a unit against the catalog it is about to be
// frozen with; the returned error is safe to show.
func quoteUnitParametersError(item CreateQuoteRevisionItemCommand, module domain.Module, catalog domain.Catalog) error {
	if _, _, err := engine.ComposePricedModule(module, catalog, item.Parameters); err != nil {
		return fmt.Errorf("%w: %w", domain.ErrQuoteUnitUnfreezable, err)
	}
	return nil
}

// designModuleLookup memoizes the definition of each designed unit for one
// projection/Q1 build (tenant-scoped read). A definition that does not exist in
// this organization declares nothing, so any typed parameter on it is refused.
func (s *PostgresStore) designModuleLookup() func(ctx context.Context, moduleID string) (domain.Module, error) {
	cache := map[string]domain.Module{}
	return func(ctx context.Context, moduleID string) (domain.Module, error) {
		if module, ok := cache[moduleID]; ok {
			return module, nil
		}
		found := domain.Module{ID: moduleID}
		module, err := s.GetModuleByID(ctx, moduleID)
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return domain.Module{}, err
		}
		if err == nil && module != nil {
			found = *module
		}
		cache[moduleID] = found
		return found, nil
	}
}

// attachQuotedParameters gives the project's live quote lines the typed
// parameters their latest quote revision sold, so the live price is that of the
// same furniture. A line whose furniture was replaced since then keeps none.
func (s *PostgresStore) attachQuotedParameters(ctx context.Context, project *domain.Project) error {
	rows, err := s.db(ctx).Query(ctx, `
		SELECT q.quote_line_id::text, COALESCE(ri.furniture_definition_id::text, ''), ri.parameters
		FROM quote_revision_items ri
		JOIN quote_line_furniture_instances q
		  ON q.furniture_instance_id = ri.furniture_instance_id AND q.project_id = ri.project_id AND q.state = 'current'
		WHERE ri.project_id = $1 AND ri.lifecycle_status = 'active'
		  AND ri.quote_revision_id = (
			SELECT id FROM quote_revisions WHERE project_id = $1 ORDER BY revision_number DESC LIMIT 1
		  )
		ORDER BY q.quote_line_id, ri.furniture_instance_id
	`, project.ID)
	if err != nil {
		return err
	}
	defer rows.Close()
	type lineUnit struct {
		moduleID   string
		parameters map[string]any
	}
	unitsByLine := map[string][]lineUnit{}
	for rows.Next() {
		var lineID, moduleID string
		var raw []byte
		if err := rows.Scan(&lineID, &moduleID, &raw); err != nil {
			return err
		}
		var parameters map[string]any
		if err := json.Unmarshal(raw, &parameters); err != nil {
			return fmt.Errorf("%w: parámetros cotizados de la línea %s", domain.ErrInvalidRevisionSnapshot, lineID)
		}
		unitsByLine[lineID] = append(unitsByLine[lineID], lineUnit{moduleID, domain.TypedFurnitureParameters(parameters)})
	}
	if err := rows.Err(); err != nil {
		return err
	}
	rows.Close()

	moduleOf := s.designModuleLookup()
	for i := range project.Items {
		item := &project.Items[i]
		first := true
		for _, unit := range unitsByLine[item.ID] {
			if unit.moduleID != item.ModuleID {
				continue
			}
			if first {
				item.Parameters, first = unit.parameters, false
				continue
			}
			if reflect.DeepEqual(item.Parameters, unit.parameters) {
				continue
			}
			// A value left out is its default: compare what each one means.
			module, err := moduleOf(ctx, item.ModuleID)
			if err != nil {
				return err
			}
			current, err := engine.PriceableUnitParameters(module, item.Parameters)
			if err != nil {
				return err
			}
			other, err := engine.PriceableUnitParameters(module, unit.parameters)
			if err != nil {
				return err
			}
			if !reflect.DeepEqual(current, other) {
				return &engine.UnitParametersError{Furniture: engine.FurnitureLabel(module),
					Reason: "su línea tiene unidades con parámetros distintos; el precio válido es el de la última cotización"}
			}
			if len(item.Parameters) == 0 {
				item.Parameters = unit.parameters
			}
		}
	}
	return nil
}
