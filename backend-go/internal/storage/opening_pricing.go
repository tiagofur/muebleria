package storage

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/domain/engine"
)

// How a resolved gola reaches a price and a comparison (#1968). The resolution
// itself lives in design_opening_quote.go.

func (o *designOpeningCommercial) recipe(instanceID string) *domain.GripSnapshotRecipe {
	if o == nil {
		return nil
	}
	return o.Recipes[instanceID]
}

// withFrozenRecipes prices each unit with the gola pieces its quote froze.
func (o *designOpeningCommercial) withFrozenRecipes(items []CreateQuoteRevisionItemCommand) *designOpeningCommercial {
	recipes := map[string]*domain.GripSnapshotRecipe{}
	for _, item := range items {
		if item.PricingContext != nil && item.PricingContext.GripRecipe != nil {
			recipes[item.FurnitureInstanceID] = item.PricingContext.GripRecipe
		}
	}
	if o == nil {
		if len(recipes) == 0 {
			return nil
		}
		return &designOpeningCommercial{Recipes: recipes}
	}
	frozen := *o
	frozen.Recipes = recipes
	return &frozen
}

// priceUnits gives every furniture its own gola: a line with one is priced
// unit by unit, because two furniture of a line can open differently. Lines
// without gola stay as they are. profileDemand is aligned with items.
func (o *designOpeningCommercial) priceUnits(items []domain.ProjectItem, profileDemand [][]engine.HardwareProfileDemandLine, instancesOf func(domain.ProjectItem) []string) ([]domain.ProjectItem, [][]engine.HardwareProfileDemandLine, error) {
	if o == nil {
		return items, profileDemand, nil
	}
	units := make([]domain.ProjectItem, 0, len(items))
	demand := make([][]engine.HardwareProfileDemandLine, 0, len(items))
	for i, item := range items {
		var own []engine.HardwareProfileDemandLine
		if i < len(profileDemand) {
			own = profileDemand[i]
		}
		instances := instancesOf(item)
		opens := false
		for _, id := range instances {
			opens = opens || o.Recipes[id] != nil || len(o.DemandByInstance[id]) > 0
		}
		if !opens {
			units, demand = append(units, item), append(demand, own)
			continue
		}
		if len(instances) != item.Quantity {
			return nil, nil, fmt.Errorf("%w: la línea %s tiene %d unidades y %d muebles", domain.ErrInvalidRevisionSnapshot, item.ID, item.Quantity, len(instances))
		}
		for _, id := range instances {
			unit := item
			unit.Quantity, unit.GripRecipe = 1, o.Recipes[id]
			units = append(units, unit)
			demand = append(demand, append(append([]engine.HardwareProfileDemandLine(nil), own...), o.DemandByInstance[id]...))
		}
	}
	return units, demand, nil
}

// deriveQuoteLineOpenings resolves the gola of a quote made from the project's
// lines, before any design places them.
func (s *PostgresStore) deriveQuoteLineOpenings(ctx context.Context, projectID string, items []CreateQuoteRevisionItemCommand) (*designOpeningCommercial, error) {
	defaults, err := s.loadProjectLevelChoices(ctx, projectID)
	if err != nil {
		return nil, err
	}
	units := make([]designOpeningUnit, 0, len(items))
	for _, item := range items {
		units = append(units, designOpeningUnit{
			FurnitureInstanceID: item.FurnitureInstanceID, FurnitureDefinitionID: item.FurnitureDefinitionID, QuoteLineID: item.QuoteLineID,
			Parameters: storedNumbers(item.Parameters), MaterialChoices: engine.EffectiveOptionChoices(item.MaterialChoices, defaults),
		})
	}
	return s.deriveDesignOpeningCommercial(ctx, projectID, units, nil)
}

// PrepareLivePricing returns the project and the hardware demand its live
// estimate prices: the governed demand (#986) plus the gola its next quote
// charges (#1968).
func (s *PostgresStore) PrepareLivePricing(ctx context.Context, project *domain.Project, catalog domain.Catalog) (domain.Project, [][]engine.HardwareProfileDemandLine, error) {
	if project == nil {
		return domain.Project{}, nil, nil
	}
	demand, err := s.DeriveLiveProfileDemand(ctx, project, catalog)
	if err != nil {
		return domain.Project{}, nil, err
	}
	if engine.IsProjectClosed(project.Status) && project.PriceSnapshot != nil {
		return *project, demand, nil // its price is frozen
	}
	opening, instances, err := s.liveOpening(ctx, *project, catalog)
	if err != nil {
		return domain.Project{}, nil, errors.New(openingReason(err))
	}
	priced := *project
	priced.Items, demand, err = opening.priceUnits(project.Items, demand, func(item domain.ProjectItem) []string { return instances[item.ID] })
	return priced, demand, err
}

// liveOpening resolves the gola of the editable lines. A line stands for the
// units it does not have yet: those open as the project does.
func (s *PostgresStore) liveOpening(ctx context.Context, project domain.Project, catalog domain.Catalog) (*designOpeningCommercial, map[string][]string, error) {
	if len(project.Items) == 0 {
		return nil, nil, nil
	}
	grip, err := s.GetProjectGrip(ctx, project.ID)
	if errors.Is(err, ErrProjectGripNotFound) {
		return nil, nil, nil
	}
	if err != nil {
		return nil, nil, err
	}
	if grip.Snapshot == nil && len(grip.Overrides) == 0 {
		return nil, nil, nil
	}
	rows, err := s.db(ctx).Query(ctx, `
		SELECT q.quote_line_id::text, q.furniture_instance_id::text
		  FROM quote_line_furniture_instances q
		  JOIN furniture_instances fi ON fi.id = q.furniture_instance_id
		 WHERE q.project_id::text = $1 AND q.state = 'current'
		 ORDER BY q.quote_line_id, fi.created_at, fi.id`, project.ID)
	if err != nil {
		return nil, nil, err
	}
	defer rows.Close()
	instances := make(map[string][]string, len(project.Items))
	for rows.Next() {
		var line, instance string
		if err := rows.Scan(&line, &instance); err != nil {
			return nil, nil, err
		}
		instances[line] = append(instances[line], instance)
	}
	if err := rows.Err(); err != nil {
		return nil, nil, err
	}
	modules := make(map[string]domain.Module, len(catalog.Modules))
	for _, module := range catalog.Modules {
		modules[module.ID] = module
	}
	units := []designOpeningUnit{}
	for _, item := range project.Items {
		ids := instances[item.ID]
		if len(ids) > item.Quantity {
			ids = ids[:max(item.Quantity, 0)]
		}
		for n := len(ids); n < item.Quantity; n++ {
			ids = append(ids, fmt.Sprintf("%s#%d", item.ID, n))
		}
		instances[item.ID] = ids
		parameters := make(map[string]any, len(item.Parameters)+3)
		for key, value := range item.Parameters {
			parameters[key] = value
		}
		if dims := pricedDims(item, modules[item.ModuleID]); dims != nil {
			parameters["widthMm"], parameters["heightMm"], parameters["depthMm"] = float64(dims.WidthMm), float64(dims.HeightMm), float64(dims.DepthMm)
		}
		choices := engine.EffectiveOptionChoices(item.OptionChoices, project.ProjectLevelChoices)
		for _, id := range ids {
			units = append(units, designOpeningUnit{
				FurnitureInstanceID: id, FurnitureDefinitionID: item.ModuleID, QuoteLineID: item.ID,
				Parameters: parameters, MaterialChoices: choices,
			})
		}
	}
	opening, err := s.resolveOpeningCommercial(ctx, grip, catalog, units, nil)
	return opening, instances, err
}

// openingDifferences finds the units whose gola is not the one their quote
// charged. The quote's own runs are replayed, so furniture that a design puts
// side by side is not a change by itself (#1584).
func (s *PostgresStore) openingDifferences(ctx context.Context, projectID string, quote *domain.QuoteCommercialSnapshot, design []domain.DesignRevisionItem) (map[string]domain.StructuredDifference, error) {
	if quote == nil {
		return nil, nil
	}
	grip, err := s.GetProjectGrip(ctx, projectID)
	if err != nil {
		return nil, err
	}
	if len(quote.OpeningBOM) == 0 && grip.Snapshot == nil && len(grip.Overrides) == 0 {
		return nil, nil
	}
	catalog, err := s.GetFullCatalog(ctx)
	if err != nil {
		return nil, err
	}
	known := make(map[string]bool, len(catalog.Modules))
	for _, module := range catalog.Modules {
		known[module.ID] = true
	}
	lineOf := make(map[string]string, len(quote.Units))
	for _, unit := range quote.Units {
		lineOf[unit.FurnitureInstanceID] = unit.QuoteLineID
	}
	units := make([]designOpeningUnit, 0, len(design))
	for _, item := range design {
		line := lineOf[item.FurnitureInstanceID]
		if line == "" || !known[item.FurnitureDefinitionID] {
			continue
		}
		units = append(units, designOpeningUnit{
			FurnitureInstanceID: item.FurnitureInstanceID, FurnitureDefinitionID: item.FurnitureDefinitionID, QuoteLineID: line,
			Parameters: item.Parameters, MaterialChoices: item.MaterialChoices,
		})
	}
	differences := map[string]domain.StructuredDifference{}
	replayed := append([]domain.QuoteCommercialGripRun{}, quote.GripRuns...)
	opening, err := s.resolveOpeningCommercial(ctx, grip, catalog, units, replayed)
	if errors.Is(err, domain.ErrInvalidRevisionSnapshot) {
		for _, unit := range units {
			_, unitErr := s.resolveOpeningCommercial(ctx, grip, catalog, []designOpeningUnit{unit}, []domain.QuoteCommercialGripRun{})
			if unitErr != nil {
				differences[unit.FurnitureInstanceID] = domain.StructuredDifference{Path: domain.DiffPathOpeningUnknown,
					DesignValue: openingReason(unitErr)}
			}
		}
		if len(differences) > 0 {
			return differences, nil
		}
	}
	if err != nil {
		return nil, err
	}
	// The boards and fronts of the gola are not hardware lines, so they are
	// compared by what each unit was priced with. A quote older than that
	// (#1968) says nothing about them when it did charge the gola hardware.
	const none = "Sin gola"
	charged := map[string]bool{}
	for _, entry := range quote.OpeningBOM {
		charged[entry.QuoteLineID] = true
	}
	for _, run := range quote.GripRuns {
		// The run is charged once, on the line of its first furniture.
		for _, member := range run.MemberFurnitureInstanceIDs {
			charged[lineOf[member]] = true
		}
	}
	frozen := make(map[string]*domain.GripSnapshotRecipe, len(quote.Units))
	for _, unit := range quote.Units {
		if unit.PricingContext != nil {
			frozen[unit.FurnitureInstanceID] = unit.PricingContext.GripRecipe
		}
	}
	for _, unit := range units {
		before, now := frozen[unit.FurnitureInstanceID], opening.recipe(unit.FurnitureInstanceID)
		if before == nil && charged[unit.QuoteLineID] {
			continue
		}
		same, err := engine.SameGripPieces(before, now)
		if err != nil {
			return nil, fmt.Errorf("%w: %s", domain.ErrInvalidRevisionSnapshot, err.Error())
		}
		if !same {
			differences[unit.FurnitureInstanceID] = domain.StructuredDifference{Path: domain.DiffPathOpening, QuoteValue: gripName(before), DesignValue: gripName(now)}
		}
	}
	if sameOpeningCommercialLines(quote, opening) {
		return differences, nil
	}
	quoted := map[string][]string{}
	for _, entry := range quote.OpeningBOM {
		quoted[entry.QuoteLineID] = append(quoted[entry.QuoteLineID], openingEntryKey(entry.Lines))
	}
	designed := map[string][]domain.QuoteCommercialOpeningBOMLine{}
	if opening != nil {
		for id, lines := range opening.linesByInstance() {
			designed[id] = lines
		}
	}
	pending := []designOpeningUnit{}
	for _, unit := range units {
		lines := designed[unit.FurnitureInstanceID]
		if len(lines) == 0 {
			pending = append(pending, unit)
			continue
		}
		key, found := openingEntryKey(lines), false
		for i, candidate := range quoted[unit.QuoteLineID] {
			if candidate == key {
				quoted[unit.QuoteLineID] = append(quoted[unit.QuoteLineID][:i:i], quoted[unit.QuoteLineID][i+1:]...)
				found = true
				break
			}
		}
		if _, known := differences[unit.FurnitureInstanceID]; !found && !known {
			differences[unit.FurnitureInstanceID] = domain.StructuredDifference{Path: domain.DiffPathOpening, QuoteValue: none, DesignValue: key}
		}
	}
	// What the quote charged and no unit has: first the units that now have
	// another gola, then the ones that have none.
	for _, unit := range units {
		if change, ok := differences[unit.FurnitureInstanceID]; ok && len(designed[unit.FurnitureInstanceID]) > 0 && len(quoted[unit.QuoteLineID]) > 0 {
			change.QuoteValue = quoted[unit.QuoteLineID][0]
			quoted[unit.QuoteLineID] = quoted[unit.QuoteLineID][1:]
			differences[unit.FurnitureInstanceID] = change
		}
	}
	for _, unit := range pending {
		if left := quoted[unit.QuoteLineID]; len(left) > 0 && opening.recipe(unit.FurnitureInstanceID) == nil {
			differences[unit.FurnitureInstanceID] = domain.StructuredDifference{Path: domain.DiffPathOpening, QuoteValue: left[0], DesignValue: none}
			quoted[unit.QuoteLineID] = left[1:]
		}
	}
	return differences, nil
}

// openingEntryKey names the gola of one unit for a person and compares it.
func openingEntryKey(lines []domain.QuoteCommercialOpeningBOMLine) string {
	parts := make([]string, 0, len(lines))
	for _, line := range lines {
		part := fmt.Sprintf("%s %s × %g", line.ProfileCode, openingMemberLabel(line.MemberKey), line.Quantity)
		if line.CutLengthMm > 0 {
			part = fmt.Sprintf("%s %s de %d mm", line.ProfileCode, openingMemberLabel(line.MemberKey), line.CutLengthMm)
		}
		parts = append(parts, part)
	}
	return strings.Join(parts, ", ")
}

func openingMemberLabel(key string) string {
	switch key {
	case domain.GolaRoleProfile:
		return "perfil"
	case domain.GolaRoleSupports:
		return "soportes"
	case domain.GolaRoleEndCaps:
		return "tapas"
	default:
		return key
	}
}

// gripName names a gola by the profiles it mounts.
func gripName(recipe *domain.GripSnapshotRecipe) string {
	if recipe == nil {
		return "Sin gola"
	}
	names := []string{}
	for _, profile := range []*domain.FrozenGripProfile{recipe.TopProfile, recipe.BetweenProfile, recipe.BottomProfile} {
		if profile != nil {
			names = append(names, profile.Code)
		}
	}
	return "Gola " + strings.Join(names, " + ")
}

// storedNumbers reads the parameters as they come back from the database: a
// line with the measures of the catalog still carries them as integers.
func storedNumbers(parameters map[string]any) map[string]any {
	out := make(map[string]any, len(parameters))
	for key, value := range parameters {
		if number, ok := value.(int); ok {
			value = float64(number)
		}
		out[key] = value
	}
	return out
}

// openingReason is why a gola cannot be resolved, without the internal prefix.
func openingReason(err error) string {
	return strings.TrimPrefix(err.Error(), domain.ErrInvalidRevisionSnapshot.Error()+": ")
}
