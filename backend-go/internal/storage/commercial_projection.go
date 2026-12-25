package storage

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"reflect"
	"sort"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/domain/engine"
)

// GetDesignCommercialProjection calculates a non-binding estimate from the
// exact Design working copy inside the request's repeatable-read tenant
// transaction. Explicitly shared organizations keep their established read
// access even though they cannot acquire write-oriented row locks.
func (s *PostgresStore) GetDesignCommercialProjection(ctx context.Context, projectID, designID string) (*domain.CommercialProjection, error) {
	if !isValidUUID(projectID) || !isValidUUID(designID) {
		return nil, domain.ErrDesignNotFound
	}
	project, err := s.GetProjectByID(ctx, projectID)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, domain.ErrDesignNotFound
		}
		return nil, err
	}
	if project == nil {
		return nil, domain.ErrDesignNotFound
	}
	orgID := OrgFromCtx(ctx)
	saleAmountsVisible := project.OrganizationID == orgID || project.SalesOrganizationID == orgID
	costsVisible := false
	if saleAmountsVisible {
		organization, organizationErr := s.GetOrganizationByID(ctx, orgID)
		if organizationErr != nil {
			return nil, organizationErr
		}
		costsVisible = commercialProjectionCostsVisibleToOrganization(project, organization)
	}
	var authorized bool
	err = s.db(ctx).QueryRow(ctx, `
		SELECT true
		FROM designs
		WHERE id = $1 AND project_id = $2
	`, designID, projectID).Scan(&authorized)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, domain.ErrDesignNotFound
		}
		return nil, err
	}
	wc, err := s.GetDesignWorkingCopy(ctx, designID)
	if err != nil || wc.ProjectID != projectID {
		if err == nil {
			err = domain.ErrDesignNotFound
		}
		return nil, err
	}
	// #1263: authoring_defaults join the fingerprint — the twin in
	// design_quote_lifecycle.go hashes the exact same struct (the opening
	// selection prices the quote; identical items with a different opening
	// are not the same commercial truth).
	workingFingerprint, err := hashJSON(struct {
		BaseRevisionID    *string                        `json:"baseRevisionId"`
		Items             []domain.DesignWorkingItem     `json:"items"`
		AuthoringDefaults domain.DesignAuthoringDefaults `json:"authoringDefaults"`
	}{wc.BaseRevisionID, wc.Items, wc.AuthoringDefaults.Normalize()})
	if err != nil {
		return nil, err
	}
	workingVersion := wc.UpdatedAt.UTC().Format(time.RFC3339Nano)
	if wc.UpdatedAt.IsZero() {
		workingVersion = workingFingerprint
	}
	now := time.Now().UTC()
	result := &domain.CommercialProjection{
		Schema: domain.CommercialProjectionSchema, Status: domain.CommercialProjectionIncomplete,
		ProjectID: projectID, DesignID: designID, WorkingVersion: workingVersion,
		WorkingFingerprint: workingFingerprint, PricingAuthority: "calc-project-breakdown",
		CalculatedAt: now, Currency: project.Currency, ItemCount: len(wc.Items), Issues: []string{},
		CostsWithheld: !costsVisible, SaleAmountsWithheld: false,
	}
	pricingContextByInstance := map[string]commercialProjectionPricingContext{}
	if saleAmountsVisible {
		pricingContextByInstance, err = s.commercialProjectionPricingContexts(ctx, projectID)
		if err != nil {
			return nil, err
		}
	}

	pricingItems := make([]domain.ProjectItem, 0, len(wc.Items))
	definitionsOf := s.moduleParameterDefinitionsLookup()
	for _, item := range wc.Items {
		if item.FurnitureDefinitionID == "" {
			result.Issues = append(result.Issues, "working_item_missing_furniture_definition")
			continue
		}
		definitions, defErr := definitionsOf(ctx, item.FurnitureDefinitionID)
		if defErr != nil {
			return nil, defErr
		}
		if !commercialProjectionParametersPriceable(item.Parameters, definitions, item.InnerEdits) {
			result.Issues = append(result.Issues, "working_item_parameters_not_priceable")
			continue
		}
		baseMode := ""
		if saleAmountsVisible {
			pricingContext, found := pricingContextByInstance[item.FurnitureInstanceID]
			if !found || !pricingContext.Priceable {
				result.Issues = append(result.Issues, "working_item_pricing_context_missing")
				continue
			}
			baseMode = pricingContext.BaseMode
		}
		choices := item.MaterialChoices
		if choices == nil {
			choices = map[string]string{}
		}
		// #974: the estimate prices the placed dimensions — the SketchUp
		// working copy carries explicit dims and no preset field, so the
		// preset gate must not apply to it (quotation keeps its own gate).
		pricingItems = append(pricingItems, domain.ProjectItem{
			ID: item.FurnitureInstanceID, ModuleID: item.FurnitureDefinitionID, Quantity: 1,
			OptionChoices: choices, CustomDims: domain.CommercialDimsFromParameters(item.Parameters), BaseMode: baseMode,
			DimsAuthoritative: true, InnerEdits: item.InnerEdits,
		})
	}
	if len(wc.Items) == 0 {
		result.Issues = append(result.Issues, "working_copy_empty")
	} else if len(pricingItems) != len(wc.Items) {
		result.Issues = append(result.Issues, "working_copy_incomplete")
	}

	revisions, err := s.ListQuoteRevisionsByProject(ctx, projectID)
	if err != nil {
		return nil, err
	}
	result.Reference, result.AcceptedReference, result.LatestPublishedReference = selectCommercialProjectionReferences(revisions)
	if !saleAmountsVisible {
		result.CostsWithheld = true
		result.SaleAmountsWithheld = true
		result.Issues = append(result.Issues, "commercial_amounts_withheld_for_organization")
		return result, nil
	}

	envelope, err := s.loadQuoteCommercialEnvelope(ctx, projectID)
	if err != nil {
		return nil, err
	}

	if len(result.Issues) == 0 {
		levelChoices, choicesErr := s.loadProjectLevelChoices(ctx, projectID)
		if choicesErr != nil {
			return nil, choicesErr
		}
		catalog, catalogErr := s.GetFullCatalog(ctx)
		if catalogErr != nil {
			return nil, catalogErr
		}
		catalogFingerprint, hashErr := hashJSON(catalog)
		if hashErr != nil {
			return nil, hashErr
		}
		result.CatalogFingerprint = &catalogFingerprint
		pricingLayout, layoutErr := s.designPricingKitchenLayout(ctx, projectID, envelope.KitchenLayout, pricingItems)
		if layoutErr != nil {
			return nil, layoutErr
		}
		pricingProject := domain.Project{
			ID: projectID, Name: envelope.ProjectName, CustomerID: envelope.CustomerID,
			Currency: envelope.Currency, MarginFactor: envelope.MarginFactor,
			LaborFixedCost: envelope.LaborFixedCost, Status: "draft", Items: pricingItems,
			KitchenLayout: pricingLayout, ProjectLevelChoices: levelChoices,
		}
		// #986: the governed resolve's commercial demand joins the live
		// projection — same derivation contract as the quote snapshots. A
		// derivation failure degrades exactly like incomplete pricing inputs:
		// the projection surfaces the issue and never prices partial truth.
		profileDemand, demandErr := s.DeriveLiveProfileDemand(ctx, &pricingProject, catalog)
		var breakdown domain.QuoteBreakdown
		var calcErr error
		if demandErr == nil {
			breakdown, calcErr = engine.CalcProjectBreakdownWithProfileDemand(pricingProject, catalog, profileDemand)
			if calcErr != nil {
				demandErr = calcErr
			}
		}
		if demandErr != nil {
			result.Issues = append(result.Issues, "pricing_inputs_incomplete:"+demandErr.Error())
		} else {
			projectionFingerprint, hashErr := hashJSON(struct {
				Working string         `json:"working"`
				Catalog string         `json:"catalog"`
				Project domain.Project `json:"project"`
			}{workingFingerprint, catalogFingerprint, pricingProject})
			if hashErr != nil {
				return nil, hashErr
			}
			result.ProjectionFingerprint = &projectionFingerprint
			result.Amounts = domain.CommercialProjectionAmountsFromBreakdown(breakdown)
			result.Status = domain.CommercialProjectionCurrent
			result.Comparison = compareCommercialProjection(result)
		}
	}
	if !costsVisible {
		domain.RedactCommercialProjectionCosts(result)
	}
	return result, nil
}

func commercialProjectionCostsVisibleToOrganization(project *domain.Project, organization *domain.Organization) bool {
	if project == nil || organization == nil || organization.Type != domain.OrganizationTypeFactory {
		return false
	}
	return organization.ID == project.OrganizationID || organization.ID == project.ManufacturingOrganizationID
}

type commercialProjectionPricingContext struct {
	BaseMode  string
	Priceable bool
}

func (s *PostgresStore) commercialProjectionPricingContexts(ctx context.Context, projectID string) (map[string]commercialProjectionPricingContext, error) {
	rows, err := s.db(ctx).Query(ctx, `
		SELECT fi.id::text, fi.origin, pi.base_mode
		FROM furniture_instances fi
		LEFT JOIN quote_line_furniture_instances qlfi
		  ON qlfi.furniture_instance_id = fi.id AND qlfi.project_id = fi.project_id AND qlfi.state = 'current'
		LEFT JOIN project_items pi ON pi.id = qlfi.quote_line_id AND pi.project_id = qlfi.project_id
		WHERE fi.project_id = $1 AND fi.lifecycle_status = 'active'
	`, projectID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	contexts := map[string]commercialProjectionPricingContext{}
	for rows.Next() {
		var instanceID, origin string
		var linkedBaseMode *string
		if err := rows.Scan(&instanceID, &origin, &linkedBaseMode); err != nil {
			return nil, err
		}
		context := commercialProjectionPricingContext{Priceable: origin != string(domain.FurnitureInstanceOriginQuote)}
		if linkedBaseMode != nil {
			context.BaseMode = *linkedBaseMode
			context.Priceable = true
		}
		contexts[instanceID] = context
	}
	return contexts, rows.Err()
}

func commercialProjectionParametersPriceable(parameters map[string]any, definitions []domain.FurnitureParameterDefinition, edits *domain.DesignInnerEdits) bool {
	dimensionKeys := map[string]struct{}{"widthMm": {}, "heightMm": {}, "depthMm": {}}
	defaults := make(map[string]any, len(definitions))
	byName := make(map[string]domain.FurnitureParameterDefinition, len(definitions))
	for _, definition := range definitions {
		byName[definition.Name] = definition
		if definition.DefaultValue != nil {
			defaults[definition.Name] = definition.DefaultValue
		}
	}
	hasDimension := false
	for key, value := range parameters {
		if _, ok := dimensionKeys[key]; ok {
			hasDimension = true
			continue
		}
		// CalcProjectBreakdown has no per-unit typed-parameter input: it
		// prices the catalog-default composition. A typed value EQUAL to the
		// module's declared default IS that composition (#1809 — the plugin
		// writes every typed default into the working item); any other value,
		// or a key the module does not declare, still fails closed instead of
		// silently pricing a composition the unit does not have.
		// #1863: a quantity the furniture's inner edits carry piece by piece is
		// priced through them.
		if definition, known := byName[key]; known && engine.InnerEditsPriceParameter(definition, value, edits) {
			continue
		}
		declared, ok := defaults[key]
		if !ok || !furnitureParameterValueEqual(value, declared) {
			return false
		}
	}
	return !hasDimension || domain.CommercialDimsFromParameters(parameters) != nil
}

// furnitureParameterValueEqual compares a working-item value with a declared
// default: numbers by value (JSON numbers decode as float64, defaults may be
// ints), everything else exactly.
func furnitureParameterValueEqual(value, declared any) bool {
	if a, ok := parameterNumber(value); ok {
		b, ok := parameterNumber(declared)
		return ok && a == b
	}
	return reflect.DeepEqual(value, declared)
}

func parameterNumber(value any) (float64, bool) {
	switch v := value.(type) {
	case float64:
		return v, true
	case float32:
		return float64(v), true
	case int:
		return float64(v), true
	case int64:
		return float64(v), true
	case json.Number:
		f, err := v.Float64()
		return f, err == nil
	}
	return 0, false
}

// moduleParameterDefinitionsLookup memoizes the typed-parameter definitions
// of each module for one projection/Q1 build (tenant-scoped read). A module
// that does not exist in this organization has no definitions, so any typed
// parameter on it fails closed.
func (s *PostgresStore) moduleParameterDefinitionsLookup() func(ctx context.Context, moduleID string) ([]domain.FurnitureParameterDefinition, error) {
	cache := map[string][]domain.FurnitureParameterDefinition{}
	return func(ctx context.Context, moduleID string) ([]domain.FurnitureParameterDefinition, error) {
		if definitions, ok := cache[moduleID]; ok {
			return definitions, nil
		}
		module, err := s.GetModuleByID(ctx, moduleID)
		if err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				cache[moduleID] = nil
				return nil, nil
			}
			return nil, err
		}
		var definitions []domain.FurnitureParameterDefinition
		if module != nil {
			definitions = module.ParameterDefinitions
		}
		cache[moduleID] = definitions
		return definitions, nil
	}
}

// designPricingKitchenLayout translates the editable quote-line placement
// identity (ProjectItem + zero-based instanceIndex) to the physical
// FurnitureInstance identity used by DesignWorkingCopy pricing items.
func (s *PostgresStore) designPricingKitchenLayout(ctx context.Context, projectID string, raw json.RawMessage, pricingItems []domain.ProjectItem) (json.RawMessage, error) {
	if len(raw) == 0 || string(raw) == "null" {
		return raw, nil
	}
	var layout map[string]any
	if err := json.Unmarshal(raw, &layout); err != nil {
		return raw, nil // CalcProjectBreakdown reports the canonical layout error.
	}
	placements, ok := layout["placements"].([]any)
	if !ok {
		return raw, nil
	}

	rows, err := s.db(ctx).Query(ctx, `
		SELECT quote_line_id::text, furniture_instance_id::text
		FROM quote_line_furniture_instances
		WHERE project_id = $1 AND state = 'current'
		ORDER BY quote_line_id, created_at, furniture_instance_id
	`, projectID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	unitsByLine := make(map[string][]string)
	for rows.Next() {
		var lineID, instanceID string
		if err := rows.Scan(&lineID, &instanceID); err != nil {
			return nil, err
		}
		unitsByLine[lineID] = append(unitsByLine[lineID], instanceID)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}

	workingInstances := make(map[string]struct{}, len(pricingItems))
	for _, item := range pricingItems {
		workingInstances[item.ID] = struct{}{}
	}
	layout["placements"] = mapDesignPricingPlacements(placements, unitsByLine, workingInstances)
	mapped, err := json.Marshal(layout)
	if err != nil {
		return nil, err
	}
	return mapped, nil
}

func mapDesignPricingPlacements(placements []any, unitsByLine map[string][]string, workingInstances map[string]struct{}) []any {
	mapped := make([]any, 0, len(placements))
	for _, value := range placements {
		placement, ok := value.(map[string]any)
		if !ok {
			continue
		}
		lineID, _ := placement["itemId"].(string)
		instanceID := lineID
		if _, alreadyPhysical := workingInstances[instanceID]; !alreadyPhysical {
			index, validIndex := placement["instanceIndex"].(float64)
			if !validIndex || index < 0 || index != float64(int(index)) {
				continue
			}
			units := unitsByLine[lineID]
			if int(index) >= len(units) {
				continue
			}
			instanceID = units[int(index)]
		}
		if _, present := workingInstances[instanceID]; !present {
			continue
		}
		placement["itemId"] = instanceID
		mapped = append(mapped, placement)
	}
	return mapped
}

func hashJSON(value any) (string, error) {
	bytes, err := json.Marshal(value)
	if err != nil {
		return "", fmt.Errorf("commercial projection fingerprint: %w", err)
	}
	sum := sha256.Sum256(bytes)
	return "sha256-" + hex.EncodeToString(sum[:]), nil
}

func selectCommercialProjectionReferences(revisions []domain.QuoteRevisionDetail) (selected, accepted, latestPublished *domain.CommercialProjectionReference) {
	sort.SliceStable(revisions, func(i, j int) bool { return revisions[i].RevisionNumber < revisions[j].RevisionNumber })
	for i := range revisions {
		revision := revisions[i]
		ref := commercialProjectionReference(revision)
		selected = ref
		if revision.Status == "accepted" {
			accepted = ref
		}
		if revision.PublishedAt != nil {
			latestPublished = ref
		}
	}
	if accepted != nil {
		selected = accepted
	}
	return
}

func commercialProjectionReference(revision domain.QuoteRevisionDetail) *domain.CommercialProjectionReference {
	ref := &domain.CommercialProjectionReference{QuoteRevisionID: revision.ID, RevisionNumber: revision.RevisionNumber, Status: revision.Status}
	if revision.CommercialSnapshot != nil {
		currency := revision.CommercialSnapshot.Currency
		ref.Currency = &currency
		if !revision.CommercialAmountsWithheld {
			value := revision.CommercialSnapshot.Breakdown.SalePrice
			ref.SaleTotal = &value
		}
	}
	return ref
}

func compareCommercialProjection(p *domain.CommercialProjection) *domain.CommercialProjectionComparison {
	if p.Amounts == nil || p.Amounts.SaleTotal == nil || p.Reference == nil || p.Reference.SaleTotal == nil || p.Reference.Currency == nil || p.Currency != *p.Reference.Currency {
		return nil
	}
	delta := *p.Amounts.SaleTotal - *p.Reference.SaleTotal
	comparison := &domain.CommercialProjectionComparison{AbsoluteDelta: delta}
	if *p.Reference.SaleTotal != 0 {
		percent := delta / *p.Reference.SaleTotal * 100
		comparison.PercentageDelta = &percent
	}
	return comparison
}
