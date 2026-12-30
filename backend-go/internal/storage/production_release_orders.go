package storage

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"

	"github.com/jackc/pgx/v5"

	"github.com/tiagofur/muebles-backend/internal/domain"
)

// Contrato: la fábrica libera la obra de una tienda (#456). Sólo con el pedido
// aceptado, por la cotización exacta del pedido y con sus propias recetas.

type releaseOrder struct {
	OrderID          string
	FactoryID        string
	SubmissionNumber int
	QuoteRevisionID  string
}

// releaseOrderOf returns the accepted order a factory releases a project for,
// or nil when the project belongs to the workshop that acts.
func (s *PostgresStore) releaseOrderOf(ctx context.Context, projectID, projectOrgID string) (*releaseOrder, error) {
	acting := OrgFromCtx(ctx)
	if acting == "" || acting == projectOrgID {
		return nil, nil
	}
	order := releaseOrder{FactoryID: acting}
	var status domain.ManufacturingOrderStatus
	// The lock keeps the order accepted until the release is written.
	err := s.db(ctx).QueryRow(ctx, `SELECT id, status, submission_number, quote_revision_id FROM lock_manufacturing_order_release($1)`, projectID).
		Scan(&order.OrderID, &status, &order.SubmissionNumber, &order.QuoteRevisionID)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, domain.ErrReleaseOrderRequired
	}
	if err != nil {
		return nil, fmt.Errorf("order of the release: %w", err)
	}
	if !status.AllowsRelease() {
		return nil, domain.ErrReleaseOrderRequired
	}
	return &order, nil
}

// orderedReleaseItems gives the units of a design as the products the factory
// accepted: its product and its options in place of the copies of the store.
// The sizes are the ones of the design, which the commercial gate already
// compared with the quote. What only exists in the catalog of the store stops it.
func (s *PostgresStore) orderedReleaseItems(ctx context.Context, designRevisionID string, order *releaseOrder, items []domain.DesignRevisionItem) ([]domain.DesignRevisionItem, error) {
	type unit struct {
		productID string
		sold      map[string]string
		options   map[string]string
		fixed     map[string]int
	}
	rows, err := s.db(ctx).Query(ctx, `
		SELECT i.furniture_instance_id, i.product_id, sold.material_choices, used.options,
		       COALESCE(m.structure_id::text, '') = '', COALESCE(m.width_mm, 0), COALESCE(m.height_mm, 0), COALESCE(m.depth_mm, 0)
		  FROM manufacturing_order_items i
		  JOIN quote_revision_items sold ON sold.quote_revision_id = $3 AND sold.furniture_instance_id = i.furniture_instance_id
		  JOIN quote_revision_catalog_items used ON used.quote_revision_id = $3 AND used.furniture_instance_id = i.furniture_instance_id
		  LEFT JOIN modules m ON m.id = i.product_id AND m.organization_id = $4
		 WHERE i.order_id = $1 AND i.submission_number = $2`, order.OrderID, order.SubmissionNumber, order.QuoteRevisionID, order.FactoryID)
	if err != nil {
		return nil, fmt.Errorf("units of the order: %w", err)
	}
	defer rows.Close()
	units := map[string]unit{}
	for rows.Next() {
		var id string
		var sold, options []byte
		var published []domain.QuoteCatalogOption
		u := unit{options: map[string]string{}}
		var fixed bool
		var width, height, depth int
		if err := rows.Scan(&id, &u.productID, &sold, &options, &fixed, &width, &height, &depth); err != nil {
			return nil, err
		}
		if fixed {
			u.fixed = map[string]int{"widthMm": width, "heightMm": height, "depthMm": depth}
		}
		if json.Unmarshal(sold, &u.sold) != nil || json.Unmarshal(options, &published) != nil {
			return nil, fmt.Errorf("%w: unit %s of the order", domain.ErrInvalidRevisionSnapshot, id)
		}
		for _, option := range published {
			u.options[option.Role] = option.OptionID
		}
		units[id] = u
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}

	out := make([]domain.DesignRevisionItem, 0, len(items))
	for _, item := range items {
		stop := func(reason string) error {
			return &domain.ReleaseUnitResolutionFailure{FurnitureInstanceID: item.FurnitureInstanceID, FurnitureDefinitionID: item.FurnitureDefinitionID, Reason: reason}
		}
		u, ok := units[item.FurnitureInstanceID]
		switch {
		case item.DesignRevisionID != designRevisionID || !ok:
			return nil, stop("el mueble no está en el pedido de la tienda")
		case !item.InnerEdits.IsEmpty():
			return nil, stop("la tienda cambió el interior del mueble en su diseño, y el pedido es del mueble publicado")
		case !maps.Equal(item.MaterialChoices, u.sold):
			return nil, stop("los materiales del diseño no son los del pedido")
		}
		item.FurnitureDefinitionID, item.DefinitionVersion = u.productID, nil
		item.MaterialChoices = u.options
		// A quote pins the size of every unit, and furniture of fixed parts takes
		// none. Its own size says nothing new; another one is still refused.
		item.Parameters = maps.Clone(item.Parameters)
		for name, size := range u.fixed {
			if value, ok := item.Parameters[name].(float64); ok && size > 0 && value == float64(size) {
				delete(item.Parameters, name)
			}
		}
		out = append(out, item)
	}
	return out, nil
}
