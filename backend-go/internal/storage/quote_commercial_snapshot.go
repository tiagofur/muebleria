package storage

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"sort"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/domain/engine"
)

// #642 / QUOTE-AUTH Slice 1: server-side capture of the immutable commercial
// snapshot (digital-thread §16A). The snapshot freezes the OUTPUT of the
// existing pricing engine, computed exactly once inside the same tenant
// transaction that creates the revision — plus the customer-facing
// descriptors and commercial identities read at that same instant. Nothing
// here is ever recomputed for an existing revision.

// quoteCommercialEnvelope is the frozen commercial identity of the project at
// capture time: name, customer, currency and the pricing levers the engine
// consumed.
type quoteCommercialEnvelope struct {
	ProjectName    string
	CustomerID     string
	CustomerName   string
	Currency       string
	MarginFactor   float64
	LaborFixedCost float64
	Status         string
	KitchenLayout  []byte
}

// loadQuoteCommercialEnvelope reads the project's commercial envelope inside
// the current tenant transaction. Same consistency boundary as the item
// snapshot build that precedes it in both creation commands.
func (s *PostgresStore) loadQuoteCommercialEnvelope(ctx context.Context, projectID string) (*quoteCommercialEnvelope, error) {
	var envelope quoteCommercialEnvelope
	var kitchenLayout []byte
	err := s.db(ctx).QueryRow(ctx, `
		SELECT p.name, p.customer_id::text, COALESCE(c.name, ''), p.currency,
			p.margin_factor, p.labor_fixed_cost, p.status, COALESCE(p.kitchen_layout, 'null'::jsonb)
		FROM projects p
		JOIN customers c ON c.id = p.customer_id
		WHERE p.id = $1
	`, projectID).Scan(
		&envelope.ProjectName,
		&envelope.CustomerID,
		&envelope.CustomerName,
		&envelope.Currency,
		&envelope.MarginFactor,
		&envelope.LaborFixedCost,
		&envelope.Status,
		&kitchenLayout,
	)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, domain.ErrDesignNotFound
		}
		return nil, err
	}
	if len(kitchenLayout) > 0 && string(kitchenLayout) != "null" {
		envelope.KitchenLayout = kitchenLayout
	}
	return &envelope, nil
}

// intersectConsumableChoices applies the #826 engine intersection to one quote
// item: only roles the definition physically consumes survive the freeze.
// BOM-neutral (engine guarantee) and skipped for unresolvable units, which the
// release gate keeps guarding.
func intersectConsumableChoices(item CreateQuoteRevisionItemCommand, catalog domain.Catalog) map[string]string {
	filtered, ok := engine.IntersectConsumedOptionChoices(domain.DesignRevisionItem{
		FurnitureInstanceID:   item.FurnitureInstanceID,
		FurnitureDefinitionID: item.FurnitureDefinitionID,
		DefinitionVersion:     item.DefinitionVersion,
		Parameters:            item.Parameters,
		MaterialChoices:       item.MaterialChoices,
	}, catalog)
	if !ok {
		return item.MaterialChoices
	}
	return filtered
}

// buildInitialQuoteCommercialSnapshot captures Q1's commercial truth from the
// project's editable commercial state: the SAME live state the user was
// quoted (quote lines with base mode, presets, pins and kitchen layout). The
// existing engine computes the breakdown once; per-unit descriptors come from
// the exact item snapshot being frozen in the same command.
// intersectConsumableChoices applies the #826 engine intersection to one quote
// item: only roles the definition physically consumes survive the freeze.
// BOM-neutral (engine guarantee) and skipped for unresolvable units, which the
// release gate keeps guarding.
// dimsAuthoritative (#974/#1311): the design-first Q1 prices the working
// copy's explicit dimensions — the SketchUp surface has no preset field, so
// the preset gate must not apply to it; the frozen contexts record that
// authority so later requotes carry it. The project-first Q1 keeps the
// commercial preset gate.
func (s *PostgresStore) buildInitialQuoteCommercialSnapshot(ctx context.Context, projectID string, items []CreateQuoteRevisionItemCommand, intersectConsumable bool, dimsAuthoritative bool, opening *designOpeningCommercial) (*domain.QuoteCommercialSnapshot, error) {
	envelope, err := s.loadQuoteCommercialEnvelope(ctx, projectID)
	if err != nil {
		return nil, err
	}

	projectItems, err := s.loadProjectItems(ctx, projectID)
	if err != nil {
		return nil, err
	}
	if dimsAuthoritative {
		for i := range projectItems {
			projectItems[i].DimsAuthoritative = true
		}
	}
	levelChoices, err := s.loadProjectLevelChoices(ctx, projectID)
	if err != nil {
		return nil, err
	}
	// A new canonical QuoteRevision captures the current editable state once.
	// It never copies the mutable project-level legacy snapshot because that
	// payload has no exact QuoteLine authority.
	pricingProject := domain.Project{
		ID:                  projectID,
		Name:                envelope.ProjectName,
		CustomerID:          envelope.CustomerID,
		Currency:            envelope.Currency,
		MarginFactor:        envelope.MarginFactor,
		LaborFixedCost:      envelope.LaborFixedCost,
		Status:              domain.ProjectStatus("draft"),
		Items:               projectItems,
		ProjectLevelChoices: levelChoices,
	}
	if len(envelope.KitchenLayout) > 0 {
		pricingProject.KitchenLayout = envelope.KitchenLayout
	}

	catalog, err := s.GetFullCatalog(ctx)
	if err != nil {
		return nil, err
	}
	// #1863: the line pays for what was added inside its unit.
	// #1884: and for the pieces its parameters add or remove.
	editsByLine := make(map[string]*domain.DesignInnerEdits, len(items))
	parametersByLine := make(map[string]map[string]any, len(items))
	for _, item := range items {
		if typed := domain.TypedFurnitureParameters(item.Parameters); typed != nil {
			parametersByLine[item.QuoteLineID] = typed
		}
		if !item.InnerEdits.IsEmpty() {
			editsByLine[item.QuoteLineID] = item.InnerEdits
		}
	}
	for i := range projectItems {
		projectItems[i].InnerEdits = editsByLine[projectItems[i].ID]
		projectItems[i].Parameters = parametersByLine[projectItems[i].ID]
	}
	projectItemByID := make(map[string]domain.ProjectItem, len(projectItems))
	for _, projectItem := range projectItems {
		projectItemByID[projectItem.ID] = projectItem
	}
	moduleByID := make(map[string]domain.Module, len(catalog.Modules))
	for _, module := range catalog.Modules {
		moduleByID[module.ID] = module
	}
	structureByID := make(map[string]domain.Structure, len(catalog.Structures))
	for _, structure := range catalog.Structures {
		structureByID[structure.ID] = structure
	}
	dropUnknownLevelChoices(levelChoices, catalog)
	for i := range items {
		projectItem, ok := projectItemByID[items[i].QuoteLineID]
		module, moduleOK := moduleByID[items[i].FurnitureDefinitionID]
		if !ok || !moduleOK {
			return nil, fmt.Errorf("%w: no se pudo congelar el contexto comercial de la unidad %s", domain.ErrQuoteUnitUnfreezable, items[i].FurnitureInstanceID)
		}
		if err := quoteUnitParametersError(items[i], module, catalog); err != nil {
			return nil, err
		}
		authoredChoices := items[i].MaterialChoices
		items[i].MaterialChoices = engine.EffectiveOptionChoices(items[i].MaterialChoices, levelChoices)
		// #826: project-level defaults merge blindly. Design-first quotes
		// freeze only roles the definition consumes so the frozen truth stays
		// release-resolvable; quote-first keeps #620's verbatim ride-along
		// (unmodeled units carry the customer's selected finish).
		if intersectConsumable {
			items[i].MaterialChoices = intersectConsumableChoices(items[i], catalog)
		}
		if items[i].PricingContext == nil {
			var structurePin *int
			structureIndependent := module.StructureID == ""
			if !structureIndependent {
				structurePin = projectItem.StructureRevisionPin
			}
			if !structureIndependent && structurePin == nil {
				structure, ok := structureByID[module.StructureID]
				if !ok {
					return nil, fmt.Errorf("%w: no se pudo congelar la revisión estructural de la unidad %s", domain.ErrQuoteUnitUnfreezable, items[i].FurnitureInstanceID)
				}
				revision := engine.StructureRevisionNumber(structure)
				structurePin = &revision
			}
			items[i].PricingContext = &domain.QuoteCommercialPricingContext{
				MeasurePresetID: projectItem.MeasurePresetID, BaseMode: projectItem.BaseMode,
				StructureRevisionPin: structurePin, StructureIndependent: structureIndependent,
				DimsAuthoritative: dimsAuthoritative,
			}
		}
		base, err := quotedBase(pricingProject, projectItem, module, catalog)
		if err != nil {
			return nil, err
		}
		items[i].PricingContext.BaseMode = base.BaseMode
		items[i].PricingContext.InnerEdits = items[i].InnerEdits.Clone()
		if intersectConsumable {
			// #1815: with the effective base mode now known, a base role the
			// project defaults merged (e.g. ZOCLO on legs) that the unit can
			// never consume is not frozen — it would differ from the design
			// revision forever and block production approval.
			items[i].MaterialChoices = engine.DropUnusedBaseTreatmentChoices(domain.DesignRevisionItem{
				FurnitureInstanceID: items[i].FurnitureInstanceID, FurnitureDefinitionID: items[i].FurnitureDefinitionID,
				DefinitionVersion: items[i].DefinitionVersion, Parameters: items[i].Parameters,
				MaterialChoices: items[i].MaterialChoices,
			}, catalog, items[i].PricingContext.BaseMode, authoredChoices)
		}
		items[i].PricingContext.BaseClearanceMm = base.BaseClearanceMm
		if base.PlinthSides != nil {
			items[i].PricingContext.PlinthSides = base.PlinthSides
		}
		// #1627: freeze the insert each mounted insert group resolves to now
		// (explicit or default), so the quoted release mounts what was priced.
		items[i].PricingContext.AccessoryChoices = engine.FrozenAccessoryChoices(module, catalog, items[i].MaterialChoices)
		items[i].PricedDims, items[i].ExtraHardware = pricedDims(projectItem, module), opening.hasDemand(items[i].FurnitureInstanceID)
	}
	// #1962: before pricing, so a choice the catalog no longer offers is
	// reported with its furniture instead of as an unpriceable configuration.
	units, unitsErr := s.buildQuoteCommercialUnits(ctx, items, catalog)
	var unavailable *domain.QuoteChoiceUnavailableError
	if errors.As(unitsErr, &unavailable) {
		return nil, unitsErr
	}
	// #986: the governed resolve's commercial demand joins the frozen price —
	// same derivation the release freeze persists. Q1 pricing items are the
	// project's quote-line-backed items: item.ID IS the stable line identity.
	profileDemand, demandProvenance, err := s.deriveSnapshotProfileDemand(ctx, pricingProject.Items, catalog, func(item domain.ProjectItem) string {
		return item.ID
	})
	if err != nil {
		return nil, fmt.Errorf("%w: %s", domain.ErrInvalidRevisionSnapshot, err.Error())
	}
	// #1263: the opening BOM's pricing demand joins the SAME matrix — one
	// hardware channel, one validation, sums that keep matching the frozen
	// breakdown. The frozen section rides separately with full provenance.
	profileDemand = mergeOpeningDemand(profileDemand, pricingProject.Items, func(item domain.ProjectItem) string {
		return item.ID
	}, items, opening)
	breakdown, err := engine.CalcProjectBreakdownWithProfileDemand(pricingProject, catalog, profileDemand)
	if err != nil {
		return nil, fmt.Errorf("%w: %s", domain.ErrInvalidRevisionSnapshot, err.Error())
	}

	if unitsErr != nil {
		return nil, unitsErr
	}
	lines, err := buildQuoteCommercialLines(pricingProject, catalog, items, profileDemand)
	if err != nil {
		return nil, err
	}
	var openingSection []domain.QuoteCommercialOpeningBOM
	var gripRuns []domain.QuoteCommercialGripRun
	if opening != nil {
		openingSection = opening.Snapshot
		gripRuns = opening.Runs
	}
	built, err := domain.BuildQuoteCommercialSnapshot(
		time.Now().UTC(),
		envelope.Currency,
		domain.QuoteCommercialIdentity{ID: envelope.CustomerID, Name: envelope.CustomerName},
		domain.QuoteCommercialIdentity{ID: projectID, Name: envelope.ProjectName},
		breakdown,
		lines,
		units,
		demandProvenance,
		openingSection,
	)
	if err != nil {
		return nil, err
	}
	// #1584: the frozen gola runs ride with the opening section they price.
	return domain.WithQuoteCommercialGripRuns(built, gripRuns)
}

// dropUnknownLevelChoices leaves only the project defaults that the catalog
// still offers.
func dropUnknownLevelChoices(levelChoices map[string]string, catalog domain.Catalog) {
	groupByCode := make(map[string]domain.OptionGroup, len(catalog.OptionGroups))
	for _, group := range catalog.OptionGroups {
		groupByCode[group.Code] = group
	}
	for groupCode, choiceID := range levelChoices {
		group, ok := groupByCode[groupCode]
		// #1627: a project-level «Sin inserto» on an optional insert group is
		// a real default — never silently dropped (the web prices it).
		if ok && (domain.IsExplicitNoAccessory(group, choiceID) || slices.Contains(group.OptionIDs, choiceID)) {
			continue
		}
		delete(levelChoices, groupCode)
	}
}

// quotedBase is how a line of the project stands: what the quote freezes and
// what its live price uses.
func quotedBase(project domain.Project, item domain.ProjectItem, module domain.Module, catalog domain.Catalog) (domain.QuoteCommercialPricingContext, error) {
	context, err := engine.ResolveBaseContextForItem(project, item, &catalog)
	if err != nil {
		return domain.QuoteCommercialPricingContext{}, fmt.Errorf("%w: %s", domain.ErrInvalidRevisionSnapshot, err.Error())
	}
	clearance := engine.ResolveBaseClearanceWithContext(module, context)
	out := domain.QuoteCommercialPricingContext{BaseMode: engine.ResolveBaseModeWithContext(module, context), BaseClearanceMm: &clearance}
	if context != nil && context.PlinthSides != nil {
		out.PlinthSides = &domain.QuoteCommercialPlinthSides{Left: context.PlinthSides.Left, Right: context.PlinthSides.Right, Back: context.PlinthSides.Back}
	}
	return out, nil
}

// mergeOpeningDemand folds the opening BOM demand into the profile-demand
// matrix, index-aligned with pricingItems. Each pricing item adopts the
// demand of the design units it carries: quoteLineForItem resolves the
// pricing item's commercial key (the line id in design-first Q1, the unit's
// line in requote — the same keying the profile demand uses). The merged
// matrix then prices both demands through the one channel.
func mergeOpeningDemand(profileDemand [][]engine.HardwareProfileDemandLine, pricingItems []domain.ProjectItem, quoteLineForItem func(domain.ProjectItem) string, items []CreateQuoteRevisionItemCommand, opening *designOpeningCommercial) [][]engine.HardwareProfileDemandLine {
	if opening == nil || len(opening.DemandByInstance) == 0 {
		return profileDemand
	}
	demandByLine := make(map[string][]engine.HardwareProfileDemandLine, len(items))
	for _, item := range items {
		if demand, ok := opening.DemandByInstance[item.FurnitureInstanceID]; ok {
			demandByLine[item.QuoteLineID] = append(demandByLine[item.QuoteLineID], demand...)
		}
	}
	merged := make([][]engine.HardwareProfileDemandLine, len(pricingItems))
	for i := range pricingItems {
		if i < len(profileDemand) {
			merged[i] = append(merged[i], profileDemand[i]...)
		}
		merged[i] = append(merged[i], demandByLine[quoteLineForItem(pricingItems[i])]...)
	}
	return merged
}

// buildRequoteCommercialSnapshot captures the next revision's commercial
// truth from the exact draft configuration the requote builder derived from
// the source QuoteRevision + DesignRevision. The pricing input is synthesized
// per ACTIVE physical unit (definition + frozen choices + dimensions) and
// resolved against the catalog exactly once, at requote time — a draft is
// never closed-status, so the legacy project snapshot is never consulted.
func (s *PostgresStore) buildRequoteCommercialSnapshot(ctx context.Context, projectID string, items []CreateQuoteRevisionItemCommand, opening *designOpeningCommercial) (*domain.QuoteCommercialSnapshot, error) {
	envelope, err := s.loadQuoteCommercialEnvelope(ctx, projectID)
	if err != nil {
		return nil, err
	}
	catalog, err := s.GetFullCatalog(ctx)
	if err != nil {
		return nil, err
	}
	// #826: the requote composition merges the source snapshot's frozen options
	// (which may predate consumability seeding) with the design overlay. The
	// NEW revision freezes only consumable roles — the source revision's
	// history stays untouched. Runs before CreateQuoteRevision persists this
	// same slice, so items and snapshot stay coherent.
	for i := range items {
		items[i].MaterialChoices = intersectConsumableChoices(items[i], catalog)
	}
	moduleByID := make(map[string]domain.Module, len(catalog.Modules))
	for _, module := range catalog.Modules {
		moduleByID[module.ID] = module
	}
	structureByID := make(map[string]domain.Structure, len(catalog.Structures))
	for _, structure := range catalog.Structures {
		structureByID[structure.ID] = structure
	}

	pricingItems := make([]domain.ProjectItem, 0, len(items))
	for i := range items {
		item := &items[i]
		if item.LifecycleStatus != "active" {
			continue
		}
		// #1312: a unit without a module definition cannot get any pricing
		// truth — fail closed with the unit identity instead of silently
		// freezing an unpriced line or a generic «corrupt» 409.
		if item.FurnitureDefinitionID == "" {
			return nil, fmt.Errorf("%w: la unidad %s no tiene definición de módulo; sincronizá el diseño antes de re-cotizar", domain.ErrQuoteUnitUnfreezable, item.FurnitureInstanceID)
		}
		if item.PricingContext == nil {
			module, ok := moduleByID[item.FurnitureDefinitionID]
			if !ok {
				return nil, fmt.Errorf("%w: module not found for project item: %s", domain.ErrQuoteUnitUnfreezable, item.FurnitureDefinitionID)
			}
			// #974/#1312: a design-only unit with explicit dimensions prices
			// by those dims (the same authority the design-first Q1 freezes);
			// a preset is only mandatory when there is nothing explicit to
			// price — never inferred from dims.
			dims := domain.CommercialDimsFromParameters(item.Parameters)
			if dims == nil && len(module.Presets) > 0 {
				return nil, fmt.Errorf("%w: la unidad nueva %s no tiene un preset comercial exacto; no se infiere desde sus dimensiones", domain.ErrQuoteUnitUnfreezable, item.FurnitureInstanceID)
			}
			clearance := engine.ResolveBaseClearanceWithContext(module, nil)
			item.PricingContext = &domain.QuoteCommercialPricingContext{
				BaseMode: engine.ResolveBaseModeWithContext(module, nil), BaseClearanceMm: &clearance,
				StructureIndependent: module.StructureID == "",
				DimsAuthoritative:    dims != nil,
			}
			if module.StructureID != "" {
				structure, ok := structureByID[module.StructureID]
				if !ok {
					return nil, fmt.Errorf("%w: no se pudo congelar la revisión estructural de la unidad nueva %s", domain.ErrQuoteUnitUnfreezable, item.FurnitureInstanceID)
				}
				revision := engine.StructureRevisionNumber(structure)
				item.PricingContext.StructureRevisionPin = &revision
			}
		}
		// #1627: a requote is a new commercial truth — re-freeze the inserts
		// from the current choices and catalog (never the source's map).
		if module, ok := moduleByID[item.FurnitureDefinitionID]; ok {
			if err := quoteUnitParametersError(*item, module, catalog); err != nil {
				return nil, err
			}
			item.PricingContext.AccessoryChoices = engine.FrozenAccessoryChoices(module, catalog, item.MaterialChoices)
		}
		// #1863: the edits this revision sells, never those of its source.
		item.PricingContext.InnerEdits = item.InnerEdits.Clone()
		choices := item.MaterialChoices
		if choices == nil {
			choices = map[string]string{}
		}
		pricingContext := domain.CloneQuoteCommercialPricingContext(item.PricingContext)
		pricingItems = append(pricingItems, domain.ProjectItem{
			ID:                   item.FurnitureInstanceID,
			ModuleID:             item.FurnitureDefinitionID,
			Quantity:             1,
			OptionChoices:        choices,
			MeasurePresetID:      pricingContext.MeasurePresetID,
			CustomDims:           domain.CommercialDimsFromParameters(item.Parameters),
			BaseMode:             pricingContext.BaseMode,
			StructureRevisionPin: pricingContext.StructureRevisionPin,
			FrozenPricingContext: pricingContext,
			DimsAuthoritative:    pricingContext.DimsAuthoritative,
			InnerEdits:           pricingContext.InnerEdits,
			Parameters:           domain.TypedFurnitureParameters(item.Parameters),
		})
		item.PricedDims = pricedDims(pricingItems[len(pricingItems)-1], moduleByID[item.FurnitureDefinitionID])
		item.ExtraHardware = opening.hasDemand(item.FurnitureInstanceID)
	}
	if len(pricingItems) == 0 {
		return nil, fmt.Errorf("%w: el borrador no tiene unidades activas para congelar la verdad comercial", domain.ErrInvalidRevisionSnapshot)
	}

	pricingProject := domain.Project{
		ID:             projectID,
		Name:           envelope.ProjectName,
		CustomerID:     envelope.CustomerID,
		Currency:       envelope.Currency,
		MarginFactor:   envelope.MarginFactor,
		LaborFixedCost: envelope.LaborFixedCost,
		Status:         "draft",
		Items:          pricingItems,
	}

	// #1962: before pricing, so a choice the catalog no longer offers is
	// reported with its furniture instead of as an unpriceable configuration.
	units, unitsErr := s.buildQuoteCommercialUnits(ctx, items, catalog)
	var unavailable *domain.QuoteChoiceUnavailableError
	if errors.As(unitsErr, &unavailable) {
		return nil, unitsErr
	}
	// #986: requote pricing items ARE physical units (item.ID =
	// FurnitureInstanceID); demand resolves per unit and its provenance joins
	// the item's stable quote line.
	lineByInstance := make(map[string]string, len(items))
	for _, item := range items {
		lineByInstance[item.FurnitureInstanceID] = item.QuoteLineID
	}
	profileDemand, demandProvenance, err := s.deriveSnapshotProfileDemand(ctx, pricingProject.Items, catalog, func(item domain.ProjectItem) string {
		return lineByInstance[item.ID]
	})
	if err != nil {
		return nil, fmt.Errorf("%w: %s", domain.ErrInvalidRevisionSnapshot, err.Error())
	}
	// #1263: the design revision's frozen opening joins the requote exactly
	// like Q1 — same channel, same validation; changing or removing the
	// opening reflects in the next revision's lines.
	profileDemand = mergeOpeningDemand(profileDemand, pricingProject.Items, func(item domain.ProjectItem) string {
		return lineByInstance[item.ID]
	}, items, opening)
	breakdown, err := engine.CalcProjectBreakdownWithProfileDemand(pricingProject, catalog, profileDemand)
	if err != nil {
		return nil, fmt.Errorf("%w: %s", domain.ErrInvalidRevisionSnapshot, err.Error())
	}

	if unitsErr != nil {
		return nil, unitsErr
	}
	lines, err := buildQuoteCommercialLines(pricingProject, catalog, items, profileDemand)
	if err != nil {
		return nil, err
	}
	var openingSection []domain.QuoteCommercialOpeningBOM
	var gripRuns []domain.QuoteCommercialGripRun
	if opening != nil {
		openingSection = opening.Snapshot
		gripRuns = opening.Runs
	}
	built, err := domain.BuildQuoteCommercialSnapshot(
		time.Now().UTC(),
		envelope.Currency,
		domain.QuoteCommercialIdentity{ID: envelope.CustomerID, Name: envelope.CustomerName},
		domain.QuoteCommercialIdentity{ID: projectID, Name: envelope.ProjectName},
		breakdown,
		lines,
		units,
		demandProvenance,
		openingSection,
	)
	if err != nil {
		return nil, err
	}
	// #1584: the frozen gola runs ride with the opening section they price.
	return domain.WithQuoteCommercialGripRuns(built, gripRuns)
}

// deriveSnapshotProfileDemand derives the per-item profile hardware demand for
// one pricing project (#986) plus its frozen per-unit provenance keyed by quote line.
// Inputs come from the shared org loader (#875): no published release ⇒ empty
// profiles ⇒ nil demand and the pricing stays byte-identical to the pre-demand
// engine. lineIDForItem resolves the stable commercial identity of one pricing
// item; a pricing item carrying demand whose line identity cannot be resolved
// fails the snapshot — demand without provenance is unauditable commercial
// truth.
func (s *PostgresStore) deriveSnapshotProfileDemand(
	ctx context.Context,
	pricingItems []domain.ProjectItem,
	catalog domain.Catalog,
	lineIDForItem func(domain.ProjectItem) string,
) ([][]engine.HardwareProfileDemandLine, []domain.QuoteCommercialProfileDemand, error) {
	inputs, err := s.ReleaseServerResolveInputs(ctx, OrgFromCtx(ctx))
	if err != nil {
		return nil, nil, err
	}
	if len(inputs.ProfilesByID) == 0 {
		return nil, nil, nil
	}
	matrix := make([][]engine.HardwareProfileDemandLine, 0, len(pricingItems))
	provenance := []domain.QuoteCommercialProfileDemand{}
	for _, item := range pricingItems {
		demand, err := engine.DeriveQuoteUnitProfileDemand(engine.ProjectItemAsDemandUnit(item), catalog, inputs)
		if err != nil {
			return nil, nil, err
		}
		matrix = append(matrix, demand)
		if len(demand) == 0 {
			continue
		}
		lineID := lineIDForItem(item)
		if strings.TrimSpace(lineID) == "" {
			return nil, nil, fmt.Errorf("%w: la demanda de herrajes por perfil de la unidad %s no tiene línea comercial estable", domain.ErrInvalidRevisionSnapshot, item.ID)
		}
		// ONE provenance entry per physical pricing unit — two units of the
		// same quote line stay two entries, so the frozen trail always adds up
		// against the priced demand instead of hiding the per-unit split.
		lines := make([]domain.QuoteCommercialDemandLine, 0, len(demand))
		for _, demandLine := range demand {
			lines = append(lines, quoteCommercialDemandLineFromEngine(demandLine))
		}
		provenance = append(provenance, domain.QuoteCommercialProfileDemand{
			QuoteLineID:  lineID,
			UnitQuantity: item.Quantity,
			Lines:        lines,
		})
	}
	return matrix, provenance, nil
}

// quoteCommercialDemandLineFromEngine mirrors one engine demand line into the
// frozen domain shape, source by source.
func quoteCommercialDemandLineFromEngine(line engine.HardwareProfileDemandLine) domain.QuoteCommercialDemandLine {
	converted := domain.QuoteCommercialDemandLine{
		HardwareID: line.HardwareID,
		Quantity:   line.Quantity,
		Sources:    make([]domain.QuoteCommercialDemandSource, 0, len(line.Sources)),
	}
	for _, source := range line.Sources {
		converted.Sources = append(converted.Sources, domain.QuoteCommercialDemandSource{
			TechnicalProfileID:       source.TechnicalProfileID,
			TechnicalProfileRevision: source.TechnicalProfileRevision,
			RecipeID:                 source.RecipeID,
			RecipeRevision:           source.RecipeRevision,
			RelationshipID:           source.RelationshipID,
			ContactCount:             source.ContactCount,
			StationCount:             source.StationCount,
		})
	}
	return converted
}

// buildQuoteCommercialLines freezes stable commercial grouping, explicit
// quantity and authoritative per-line amount contributions. Pricing is run
// with the exact inputs for each line and zero fixed labor; the snapshot-level
// fixed labor is therefore added exactly once. profileDemandPerItem is the
// #986 matrix derived for the SAME pricing items — every line's amounts include
// its units' profile demand so the line sums keep matching the authoritative
// snapshot breakdown exactly.
func buildQuoteCommercialLines(pricingProject domain.Project, catalog domain.Catalog, items []CreateQuoteRevisionItemCommand, profileDemandPerItem [][]engine.HardwareProfileDemandLine) ([]domain.QuoteCommercialLine, error) {
	type lineInput struct {
		instanceIDs []string
		active      int
		items       []domain.ProjectItem
		demand      [][]engine.HardwareProfileDemandLine
	}
	byLine := map[string]*lineInput{}
	lineByInstance := make(map[string]string, len(items))
	for _, item := range items {
		if !isValidUUID(item.QuoteLineID) {
			return nil, fmt.Errorf("%w: la unidad %s no tiene quoteLineId estable", domain.ErrInvalidRevisionSnapshot, item.FurnitureInstanceID)
		}
		line := byLine[item.QuoteLineID]
		if line == nil {
			line = &lineInput{}
			byLine[item.QuoteLineID] = line
		}
		line.instanceIDs = append(line.instanceIDs, item.FurnitureInstanceID)
		lineByInstance[item.FurnitureInstanceID] = item.QuoteLineID
		if item.LifecycleStatus == "" || item.LifecycleStatus == "active" {
			line.active++
		}
	}
	for i, item := range pricingProject.Items {
		lineID := item.ID
		if mapped := lineByInstance[item.ID]; mapped != "" {
			lineID = mapped
		}
		line := byLine[lineID]
		if line == nil {
			return nil, fmt.Errorf("%w: la línea %s no tiene unidades físicas congeladas", domain.ErrInvalidRevisionSnapshot, lineID)
		}
		line.items = append(line.items, item)
		if i < len(profileDemandPerItem) {
			line.demand = append(line.demand, profileDemandPerItem[i])
		}
	}

	lines := make([]domain.QuoteCommercialLine, 0, len(byLine))
	for lineID, input := range byLine {
		amounts := domain.QuoteCommercialLineAmounts{}
		if len(input.items) > 0 {
			lineProject := pricingProject
			lineProject.Status = domain.ProjectStatus("draft")
			lineProject.PriceSnapshot = nil
			lineProject.LaborFixedCost = 0
			lineProject.Items = input.items
			breakdown, err := engine.CalcProjectBreakdownWithProfileDemand(lineProject, catalog, input.demand)
			if err != nil {
				return nil, fmt.Errorf("%w: línea %s: %s", domain.ErrInvalidRevisionSnapshot, lineID, err.Error())
			}
			amounts = domain.QuoteCommercialLineAmounts{
				MaterialsCost: breakdown.MaterialsCost,
				EdgeTotal:     breakdown.EdgeTotal,
				HardwareTotal: breakdown.HardwareTotal,
				DirectCost:    breakdown.DirectCost,
				LaborModular:  breakdown.LaborModular,
				SalePrice:     breakdown.SalePrice,
			}
		}
		lines = append(lines, domain.QuoteCommercialLine{
			QuoteLineID:          lineID,
			Quantity:             input.active,
			FurnitureInstanceIDs: input.instanceIDs,
			Amounts:              amounts,
		})
	}
	return lines, nil
}

// buildQuoteCommercialUnits freezes the customer-facing descriptor of every
// physical unit: module code/name and option group/choice labels read from
// the owning organization's catalog at capture time. Missing customer-facing
// labels fail typed/actionable; raw UUIDs are never frozen as presentation.
func (s *PostgresStore) buildQuoteCommercialUnits(ctx context.Context, items []CreateQuoteRevisionItemCommand, catalog domain.Catalog) ([]domain.QuoteCommercialUnit, error) {
	groupsByCode := make(map[string]domain.OptionGroup, len(catalog.OptionGroups))
	for _, group := range catalog.OptionGroups {
		groupsByCode[group.Code] = group
	}
	orgID := OrgFromCtx(ctx)

	moduleIDs := make([]string, 0, len(items))
	seenModule := map[string]bool{}
	groupCodes := make([]string, 0)
	seenGroup := map[string]bool{}
	choiceIDs := make([]string, 0)
	seenChoice := map[string]bool{}
	for _, item := range items {
		if item.FurnitureDefinitionID != "" && !seenModule[item.FurnitureDefinitionID] {
			seenModule[item.FurnitureDefinitionID] = true
			moduleIDs = append(moduleIDs, item.FurnitureDefinitionID)
		}
		for groupCode, choiceID := range item.MaterialChoices {
			if code := choiceGroupCode(groupCode); !seenGroup[code] {
				seenGroup[code] = true
				groupCodes = append(groupCodes, code)
			}
			if choiceID != "" && !seenChoice[choiceID] {
				seenChoice[choiceID] = true
				choiceIDs = append(choiceIDs, choiceID)
			}
		}
	}

	moduleLabels, err := s.loadCatalogLabels(ctx, orgID, "modules", moduleIDs)
	if err != nil {
		return nil, err
	}
	choiceLabels, err := s.loadChoiceLabels(ctx, orgID, choiceIDs)
	if err != nil {
		return nil, err
	}
	groupLabels, err := s.loadOptionGroupLabels(ctx, orgID, groupCodes)
	if err != nil {
		return nil, err
	}
	hardwareByID := make(map[string]domain.Hardware, len(catalog.Hardware))
	for _, hw := range catalog.Hardware {
		hardwareByID[hw.ID] = hw
	}

	units := make([]domain.QuoteCommercialUnit, 0, len(items))
	for _, item := range items {
		if !isValidUUID(item.QuoteLineID) {
			return nil, fmt.Errorf("%w: la unidad %s no tiene quoteLineId estable", domain.ErrInvalidRevisionSnapshot, item.FurnitureInstanceID)
		}
		lifecycle := item.LifecycleStatus
		if lifecycle == "" {
			lifecycle = "active"
		}
		unit := domain.QuoteCommercialUnit{
			FurnitureInstanceID: item.FurnitureInstanceID,
			QuoteLineID:         item.QuoteLineID,
			LifecycleStatus:     lifecycle,
			Options:             []domain.QuoteCommercialOption{},
			PricingContext:      domain.CloneQuoteCommercialPricingContext(item.PricingContext),
		}
		label, ok := moduleLabels[item.FurnitureDefinitionID]
		if !ok || strings.TrimSpace(label.Code) == "" || strings.TrimSpace(label.Name) == "" {
			return nil, fmt.Errorf("%w: el módulo %s no tiene descriptor comercial; corregí el catálogo antes de cotizar", domain.ErrInvalidRevisionSnapshot, item.FurnitureDefinitionID)
		}
		unit.ModuleCode = label.Code
		unit.ModuleName = label.Name
		if err := validateUnitFinishChoices(item, catalog, hardwareByID); err != nil {
			return nil, err
		}
		for groupCode, choiceID := range item.MaterialChoices {
			groupLabel := groupLabels[choiceGroupCode(groupCode)]
			if strings.TrimSpace(groupLabel) == "" {
				return nil, fmt.Errorf("%w: el grupo de opción %s no tiene label comercial; corregí el catálogo antes de cotizar", domain.ErrInvalidRevisionSnapshot, groupCode)
			}
			choiceLabel, ok := choiceLabels[choiceID]
			// #1627: «Sin inserto» explícito se congela con su propio label.
			if group, found := groupsByCode[choiceGroupCode(groupCode)]; found && domain.IsExplicitNoAccessory(group, choiceID) {
				choiceLabel, ok = domain.AccessoryNoneLabel, true
			}
			if !ok || strings.TrimSpace(choiceLabel) == "" {
				return nil, domain.QuoteChoiceUnavailable(unit.ModuleName, groupLabel)
			}
			option := domain.QuoteCommercialOption{
				GroupCode:   groupCode,
				GroupLabel:  groupLabel,
				ChoiceID:    choiceID,
				ChoiceLabel: choiceLabel,
			}
			if finishID := item.OptionFinishes[groupCode]; finishID != "" {
				option.FinishID = finishID
				option.FinishLabel = domain.HardwareFinishLabelES(finishID)
			}
			unit.Options = append(unit.Options, option)
		}
		sort.Slice(unit.Options, func(i, j int) bool {
			if unit.Options[i].GroupCode == unit.Options[j].GroupCode {
				return unit.Options[i].ChoiceID < unit.Options[j].ChoiceID
			}
			return unit.Options[i].GroupCode < unit.Options[j].GroupCode
		})
		units = append(units, unit)
	}
	return units, nil
}

// validateUnitFinishChoices enforces the #1209 freeze contract on one item:
// every finish choice must sit on a group with a hardware choice, name an id
// of the preset vocabulary, and belong to the chosen hardware's declared
// offer. A freeze never invents or drops a finish — the quote build fails.
func validateUnitFinishChoices(item CreateQuoteRevisionItemCommand, catalog domain.Catalog, hardwareByID map[string]domain.Hardware) error {
	if len(item.OptionFinishes) == 0 {
		return nil
	}
	unit := item.FurnitureInstanceID
	for groupCode, finishID := range item.OptionFinishes {
		choiceID := item.MaterialChoices[groupCode]
		if choiceID == "" {
			return fmt.Errorf("%w: la unidad %s elige acabado %q en el grupo %s sin elección de herraje", domain.ErrInvalidRevisionSnapshot, unit, finishID, groupCode)
		}
		if !domain.HardwareFinishIDValid(finishID) {
			return fmt.Errorf("%w: la unidad %s elige acabado %q fuera del vocabulario (grupo %s)", domain.ErrInvalidRevisionSnapshot, unit, finishID, groupCode)
		}
		hw, ok := hardwareByID[choiceID]
		if !ok {
			return fmt.Errorf("%w: la unidad %s elige acabado %q para la opción %s que no es herraje del catálogo", domain.ErrInvalidRevisionSnapshot, unit, finishID, choiceID)
		}
		offered := false
		for _, offeredID := range hw.AvailableFinishes {
			if offeredID == finishID {
				offered = true
				break
			}
		}
		if !offered {
			return fmt.Errorf("%w: el herraje %s (%s) no ofrece el acabado %q elegido en la unidad %s", domain.ErrInvalidRevisionSnapshot, hw.Code, hw.ID, finishID, unit)
		}
	}
	return nil
}

// choiceGroupCode is the option group behind a choice key: one drawer's own
// insert (#1583) is keyed `<group>@<bay>` and takes its labels from <group>.
func choiceGroupCode(key string) string {
	code, _, _ := strings.Cut(key, domain.AccessoryBayChoiceSeparator)
	return code
}

type catalogLabel struct {
	Code string
	Name string
}

// loadCatalogLabels resolves id → {code, name} for one catalog table of the
// owning organization. Valid UUID ids only; anything else simply misses.
func (s *PostgresStore) loadCatalogLabels(ctx context.Context, orgID string, table string, ids []string) (map[string]catalogLabel, error) {
	labels := map[string]catalogLabel{}
	validIDs := make([]string, 0, len(ids))
	for _, id := range ids {
		if isValidUUID(id) {
			validIDs = append(validIDs, id)
		}
	}
	if len(validIDs) == 0 {
		return labels, nil
	}
	rows, err := s.db(ctx).Query(ctx, fmt.Sprintf(`
		SELECT id::text, code, name FROM %s WHERE organization_id = $1 AND id = ANY($2::uuid[])`, table), orgID, validIDs)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var id string
		var label catalogLabel
		if err := rows.Scan(&id, &label.Code, &label.Name); err != nil {
			return nil, err
		}
		labels[id] = label
	}
	return labels, rows.Err()
}

// loadChoiceLabels resolves choice entity ids across the catalog entity tables
// an option group can offer (materials, edges, hardware and, since #1472,
// agregados) of the owning organization. agregados.id is TEXT, hence the cast.
func (s *PostgresStore) loadChoiceLabels(ctx context.Context, orgID string, choiceIDs []string) (map[string]string, error) {
	labels := map[string]string{}
	if len(choiceIDs) == 0 {
		return labels, nil
	}
	for _, table := range []string{"material_boards", "edge_bands", "hardwares", "agregados"} {
		rows, err := s.db(ctx).Query(ctx, fmt.Sprintf(`
			SELECT id::text, name FROM %s WHERE organization_id = $1 AND id::text = ANY($2::text[])`, table), orgID, choiceIDs)
		if err != nil {
			return nil, err
		}
		for rows.Next() {
			var id, name string
			if err := rows.Scan(&id, &name); err != nil {
				rows.Close()
				return nil, err
			}
			labels[id] = name
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return nil, err
		}
	}
	return labels, nil
}

// loadOptionGroupLabels resolves option group codes to their customer-facing
// names in the owning organization's catalog.
func (s *PostgresStore) loadOptionGroupLabels(ctx context.Context, orgID string, codes []string) (map[string]string, error) {
	labels := map[string]string{}
	if len(codes) == 0 {
		return labels, nil
	}
	rows, err := s.db(ctx).Query(ctx, `
		SELECT code, name FROM option_groups WHERE organization_id = $1 AND code = ANY($2)`, orgID, codes)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var code, name string
		if err := rows.Scan(&code, &name); err != nil {
			return nil, err
		}
		labels[code] = name
	}
	return labels, rows.Err()
}

// parseQuoteCommercialSnapshot decodes a stored commercial snapshot
// fail-closed: corrupt or structurally invalid payloads are rejected, never
// guessed or partially loaded.
func parseQuoteCommercialSnapshot(payload []byte) (*domain.QuoteCommercialSnapshot, error) {
	if len(payload) == 0 || string(payload) == "null" {
		return nil, nil
	}
	var snapshot domain.QuoteCommercialSnapshot
	if err := json.Unmarshal(payload, &snapshot); err != nil {
		return nil, fmt.Errorf("%w: commercial snapshot payload corrupto", domain.ErrInvalidRevisionSnapshot)
	}
	if err := domain.ValidateQuoteCommercialSnapshot(&snapshot); err != nil {
		return nil, err
	}
	return &snapshot, nil
}
