package engine

import (
	"fmt"
	"sort"
	"strings"

	"github.com/tiagofur/muebles-backend/internal/domain"
)

// Contrato (#1863): aplica las ediciones internas de un mueble sobre la
// expansión fresca de su definición. Espejo Go de AuthoringEdits.compose del
// plugin; una edición imposible se rechaza con su código, nunca se descarta.

// InnerEditError is an inner edit the definition cannot carry.
type InnerEditError struct {
	Code     string
	EntityID string
	Message  string
}

func (e *InnerEditError) Error() string {
	return fmt.Sprintf("edición interna no fabricable (%s): %s", e.Code, e.Message)
}

// composedInnerEdits is one furniture's edit set resolved against its
// definition: the full authoring snapshot plus what changed in the demand.
type composedInnerEdits struct {
	occurrences []AuthoringOccurrence
	placements  []AuthoringManualPlacement
	// partSets: per edited template, the default part ids and the final ones.
	partSets map[string]innerPartSet
	// partDelta: per edited template, occurrences added (+) or removed (-).
	partDelta map[string]int
	// copyDelta is partDelta keyed by catalog component.
	copyDelta map[string]int
	// hardwareDelta: per catalog hardware, units added (+) or removed (-).
	hardwareDelta map[string]int
	// hardwareSwaps: placement id → the hardware that replaces the default.
	hardwareSwaps map[string]string
}

type innerPartSet struct {
	defaultIDs []string
	finalIDs   []string
}

// composeInnerEdits resolves the edits over the default expansion described by
// input (occurrences and placements of input are ignored).
func composeInnerEdits(input AuthoringResolveInput, edits *domain.DesignInnerEdits) (*composedInnerEdits, error) {
	definition := input.Module
	input.Module = ApplyEvaluatedComponentBindings(input.Module, input.EvaluatedParameters)
	input.Module = ApplyEvaluatedAgregadoBindings(input.Module, input.EvaluatedParameters)
	index, boards, err := resolveDefaultTemplates(input)
	if err != nil {
		return nil, err
	}
	boardsByTemplate := map[string][]layoutBoard{}
	for _, board := range boards {
		boardsByTemplate[board.defID] = append(boardsByTemplate[board.defID], board)
	}

	edited := map[string][]domain.DesignInnerOccurrence{}
	for _, templateID := range sortedKeys(edits.Components) {
		defaults := boardsByTemplate[templateID]
		if len(defaults) == 0 {
			// The parameter that owns this component switched it off.
			if countBoundTemplate(definition, input.EvaluatedParameters, templateID) {
				continue
			}
			return nil, &InnerEditError{Code: "OCCURRENCE_UNKNOWN_TEMPLATE", EntityID: templateID,
				Message: fmt.Sprintf("el componente editado %s ya no forma parte del mueble", templateID)}
		}
		occurrences := edits.Components[templateID]
		if countBoundTemplate(definition, input.EvaluatedParameters, templateID) {
			occurrences = reconcileInnerCount(occurrences, defaults)
		}
		edited[templateID] = occurrences
	}

	out := &composedInnerEdits{
		partSets: map[string]innerPartSet{}, partDelta: map[string]int{}, copyDelta: map[string]int{},
		hardwareDelta: map[string]int{}, hardwareSwaps: map[string]string{},
	}
	for i := range boards {
		if _, touched := edited[boards[i].defID]; !touched {
			out.occurrences = append(out.occurrences, innerOccurrence(boards[i].id, &boards[i], nil))
		}
	}
	for _, templateID := range sortedKeys(edited) {
		defaults := boardsByTemplate[templateID]
		set := innerPartSet{}
		for i := range defaults {
			set.defaultIDs = append(set.defaultIDs, defaults[i].id)
		}
		for _, occurrence := range edited[templateID] {
			set.finalIDs = append(set.finalIDs, occurrence.ComponentInstanceID)
			out.occurrences = append(out.occurrences,
				innerOccurrence(occurrence.ComponentInstanceID, &defaults[0], innerTranslation(occurrence, defaults)))
		}
		out.partSets[templateID] = set
		if delta := len(set.finalIDs) - len(set.defaultIDs); delta != 0 {
			out.partDelta[templateID] = delta
			out.copyDelta[defaults[0].catalogComponentID] += delta
		}
	}
	issues := []domain.ContractIssue{}
	planOccurrences(&authoringPlan{templates: map[string][]plannedCopy{}, emitted: map[string]bool{}}, out.occurrences, index, &issues)
	if len(issues) > 0 {
		return nil, innerEditErrorFromIssue(issues[0])
	}
	if err := out.composeHardware(input.Catalog, boards, edited, boardsByTemplate, edits.Hardware); err != nil {
		return nil, err
	}
	return out, nil
}

// composeHardware: a placement follows its host — a removed occurrence takes
// its own with it, an added one gets those its reusable part declares — and
// then the overrides apply.
func (out *composedInnerEdits) composeHardware(catalog domain.Catalog, boards []layoutBoard, edited map[string][]domain.DesignInnerOccurrence, boardsByTemplate map[string][]layoutBoard, overrides map[string]domain.DesignInnerHardwareChange) error {
	defaults, _ := effectiveManualPlacements(boards, nil, false, catalog)
	byHost := map[string][]AuthoringManualPlacement{}
	for _, placement := range defaults {
		byHost[placement.board.id] = append(byHost[placement.board.id], placement.intent)
		out.hardwareDelta[placement.intent.CatalogHardwareID]--
	}
	out.placements = []AuthoringManualPlacement{}
	for i := range boards {
		if _, touched := edited[boards[i].defID]; !touched {
			out.placements = append(out.placements, byHost[boards[i].id]...)
		}
	}
	for _, templateID := range sortedKeys(edited) {
		own := map[string]bool{}
		for _, board := range boardsByTemplate[templateID] {
			own[board.id] = true
		}
		template := boardsByTemplate[templateID][0].id
		for _, occurrence := range edited[templateID] {
			id := occurrence.ComponentInstanceID
			if own[id] {
				out.placements = append(out.placements, byHost[id]...)
				continue
			}
			for _, placement := range byHost[template] {
				placement.HardwarePlacementID = id + strings.TrimPrefix(placement.HardwarePlacementID, template)
				placement.HostComponentInstanceID = id
				out.placements = append(out.placements, placement)
			}
		}
	}

	applied := map[string]bool{}
	for i := range out.placements {
		placement := &out.placements[i]
		change, ok := overrides[placement.HardwarePlacementID]
		if ok {
			applied[placement.HardwarePlacementID] = true
			if change.OffsetMm != nil {
				placement.OffsetMm = *change.OffsetMm
			}
			if change.CatalogHardwareID != "" && change.CatalogHardwareID != placement.CatalogHardwareID {
				if hardware, found := findHardware(catalog, change.CatalogHardwareID); !found || !hardware.Active {
					return &InnerEditError{Code: "HARDWARE_REFERENCE_INVALID", EntityID: placement.HardwarePlacementID,
						Message: fmt.Sprintf("el herraje %s elegido para %s no existe o está inactivo", change.CatalogHardwareID, placement.HardwarePlacementID)}
				}
				placement.CatalogHardwareID = change.CatalogHardwareID
				out.hardwareSwaps[placement.HardwarePlacementID] = change.CatalogHardwareID
			}
		}
		out.hardwareDelta[placement.CatalogHardwareID]++
	}
	for id, delta := range out.hardwareDelta {
		if delta == 0 {
			delete(out.hardwareDelta, id)
		}
	}
	// An override whose piece is gone has nothing left to change; one whose
	// piece is still here names hardware the definition no longer places.
	for _, id := range sortedKeys(overrides) {
		if applied[id] {
			continue
		}
		for _, occurrence := range out.occurrences {
			if strings.HasPrefix(id, occurrence.ComponentInstanceID+"-hw-") {
				return &InnerEditError{Code: "HARDWARE_PLACEMENT_INVALID", EntityID: id,
					Message: fmt.Sprintf("el herraje editado %s ya no existe en la pieza %s", id, occurrence.ComponentInstanceID)}
			}
		}
	}
	return nil
}

func innerOccurrence(id string, template *layoutBoard, translation *[3]float64) AuthoringOccurrence {
	occurrence := AuthoringOccurrence{
		ComponentInstanceID: id, ComponentDefinitionID: template.defID,
		CatalogComponentID: template.catalogComponentID, Role: template.optionRole,
	}
	if translation != nil {
		occurrence.Transform = &AuthoringOccurrenceTransform{Frame: "assembly", TranslationMm: *translation}
	}
	return occurrence
}

// innerTranslation completes the coordinates that follow the definition with
// the occurrence's own default pose, or the reusable part's first one.
func innerTranslation(occurrence domain.DesignInnerOccurrence, defaults []layoutBoard) *[3]float64 {
	if occurrence.PositionMm == nil {
		return nil
	}
	own := &defaults[0]
	for i := range defaults {
		if defaults[i].id == occurrence.ComponentInstanceID {
			own = &defaults[i]
		}
	}
	translation := [3]float64{own.x, own.y, own.z}
	for axis, value := range occurrence.PositionMm {
		if value != nil {
			translation[axis] = *value
		}
	}
	return &translation
}

// reconcileInnerCount: a quantity parameter owns the count. Shrinking drops
// unpositioned occurrences first and then the newest; growing takes the free
// default slots.
func reconcileInnerCount(occurrences []domain.DesignInnerOccurrence, defaults []layoutBoard) []domain.DesignInnerOccurrence {
	entries := append([]domain.DesignInnerOccurrence(nil), occurrences...)
	for len(entries) > len(defaults) {
		drop := len(entries) - 1
		for i := len(entries) - 1; i >= 0; i-- {
			if entries[i].PositionMm == nil {
				drop = i
				break
			}
		}
		entries = append(entries[:drop], entries[drop+1:]...)
	}
	used := map[string]bool{}
	for _, entry := range entries {
		used[entry.ComponentInstanceID] = true
	}
	for i := 0; len(entries) < len(defaults) && i < len(defaults); i++ {
		if !used[defaults[i].id] {
			entries = append(entries, domain.DesignInnerOccurrence{ComponentInstanceID: defaults[i].id})
		}
	}
	return entries
}

// countBoundTemplate reports whether an evaluated quantity/condition parameter
// owns the template's count. A pricing line evaluates none: there the edited
// set is the count, so an added shelf is always charged.
func countBoundTemplate(module domain.Module, values map[string]any, templateID string) bool {
	for _, definition := range module.ParameterDefinitions {
		binding := definition.Binding
		if binding == nil || "mod-"+binding.ComponentID != templateID || values[definition.Name] == nil {
			continue
		}
		if binding.Kind == domain.FurnitureParameterBindingComponentQuantity || binding.Kind == domain.FurnitureParameterBindingComponentCondition {
			return true
		}
	}
	return false
}

func innerEditErrorFromIssue(issue domain.ContractIssue) *InnerEditError {
	entity := issue.EntityID
	if entity == "" {
		entity = issue.Path
	}
	return &InnerEditError{Code: issue.Code, EntityID: entity, Message: issue.Message}
}

// InnerEditsEffect is what a furniture's edits change of what is SOLD: parts
// added or removed and hardware swapped. Moving something changes neither.
func InnerEditsEffect(item domain.DesignRevisionItem, catalog domain.Catalog) (*domain.DesignInnerEditsEffect, error) {
	if item.InnerEdits.IsEmpty() {
		return &domain.DesignInnerEditsEffect{}, nil
	}
	module, err := catalogModuleByID(item.FurnitureDefinitionID, catalog)
	if err != nil {
		return nil, err
	}
	definitions := append(append([]domain.FurnitureParameterDefinition(nil), module.ParameterDefinitions...), domain.ProjectFurnitureDimensionParameters()...)
	values, issues, err := domain.EvaluateFurnitureParameters(definitions, item.Parameters)
	if err != nil {
		return nil, err
	}
	if len(issues) > 0 {
		return nil, fmt.Errorf("invalid furniture parameters: %v", issues)
	}
	dims, err := releaseUnitLayoutDims(module, item)
	if err != nil {
		return nil, err
	}
	composed, err := composeInnerEdits(AuthoringResolveInput{Module: module, Catalog: catalog, Dims: dims,
		OptionChoices: item.MaterialChoices, EvaluatedParameters: values}, item.InnerEdits)
	if err != nil {
		return nil, err
	}
	return &domain.DesignInnerEditsEffect{Parts: composed.partDelta, Hardware: composed.hardwareSwaps}, nil
}

// applyToBom rewrites the resolved cut list and hardware demand of the plain
// definition with the edits. Everything unedited stays byte-identical.
func (out *composedInnerEdits) applyToBom(bom domain.ResolvedBom, module domain.Module, catalog domain.Catalog, choices map[string]string) (domain.ResolvedBom, error) {
	parts, err := out.editedParts(bom.BoardParts)
	if err != nil {
		return domain.ResolvedBom{}, err
	}
	lines := append([]domain.ResolvedHardwareLine(nil), bom.HardwareLines...)
	out.scaleLinkedLines(lines, module, catalog, choices)
	for _, hardwareID := range sortedKeys(out.hardwareDelta) {
		lines = shiftHardwareDemand(lines, hardwareID, float64(out.hardwareDelta[hardwareID]))
	}
	kept := make([]domain.ResolvedHardwareLine, 0, len(lines))
	for i, line := range lines {
		if line.Quantity <= 0 && (i >= len(bom.HardwareLines) || bom.HardwareLines[i].Quantity > 0) {
			continue
		}
		kept = append(kept, line)
	}
	bom.BoardParts, bom.HardwareLines = parts, kept
	return bom, nil
}

func (out *composedInnerEdits) editedParts(parts []domain.ResolvedBoardPart) ([]domain.ResolvedBoardPart, error) {
	byID := make(map[string]domain.ResolvedBoardPart, len(parts))
	for _, part := range parts {
		byID[part.ID] = part
	}
	templateOf := map[string]string{}
	for templateID, set := range out.partSets {
		for _, id := range set.defaultIDs {
			if _, ok := byID[id]; !ok {
				return nil, &InnerEditError{Code: "OCCURRENCE_UNKNOWN_TEMPLATE", EntityID: id,
					Message: fmt.Sprintf("la pieza editada %s no está en el despiece del mueble", id)}
			}
			templateOf[id] = templateID
		}
	}
	emitted := map[string]bool{}
	result := make([]domain.ResolvedBoardPart, 0, len(parts))
	for _, part := range parts {
		templateID, touched := templateOf[part.ID]
		if !touched {
			result = append(result, part)
			continue
		}
		if emitted[templateID] {
			continue
		}
		emitted[templateID] = true
		for _, id := range out.partSets[templateID].finalIDs {
			// Copies of one reusable part are cut alike: position never
			// changes a measure.
			final, own := byID[id]
			if !own || templateOf[id] != templateID {
				final = part
				final.ID = id
			}
			result = append(result, final)
		}
	}
	return result, nil
}

// scaleLinkedLines keeps per-copy hardware (#1394, e.g. shelf supports) with
// the edited number of copies.
func (out *composedInnerEdits) scaleLinkedLines(lines []domain.ResolvedHardwareLine, module domain.Module, catalog domain.Catalog, choices map[string]string) {
	if len(out.copyDelta) == 0 {
		return
	}
	for _, line := range collectAllHardwareLines(module, catalog, choices) {
		delta := out.copyDelta[strings.TrimSpace(line.ComponentID)]
		if strings.TrimSpace(line.ComponentID) == "" || delta == 0 {
			continue
		}
		hardwareID := resolvedBulkHardwareID(line, choices)
		for i := range lines {
			if lines[i].ID == line.ID && lines[i].HardwareID == hardwareID {
				lines[i].Quantity += line.Quantity * float64(delta)
				break
			}
		}
	}
}

// shiftHardwareDemand adds or takes positioned units of one hardware. Units
// leave the line that bought them: positions first, then any other line.
func shiftHardwareDemand(lines []domain.ResolvedHardwareLine, hardwareID string, delta float64) []domain.ResolvedHardwareLine {
	const positionedRole = "POSITIONED"
	order := make([]int, 0, len(lines))
	for i := range lines {
		if lines[i].HardwareID == hardwareID {
			order = append(order, i)
		}
	}
	sort.SliceStable(order, func(a, b int) bool {
		return lines[order[a]].OptionRole == positionedRole && lines[order[b]].OptionRole != positionedRole
	})
	if delta > 0 {
		if len(order) > 0 && lines[order[0]].OptionRole == positionedRole {
			lines[order[0]].Quantity += delta
			return lines
		}
		return append(lines, domain.ResolvedHardwareLine{
			ID: "placement-mod-" + hardwareID, Quantity: delta, OptionRole: positionedRole, HardwareID: hardwareID,
		})
	}
	pending := -delta
	for _, i := range order {
		taken := min(pending, max(lines[i].Quantity, 0))
		lines[i].Quantity -= taken
		pending -= taken
	}
	return lines
}

// priceInnerEdits prices the edited furniture: an added shelf is paid for, a
// moved one costs the same. The pricing line has no typed parameters: the
// definition's own composition is the base, as for the rest of its BOM, and
// the edited set is the count.
func priceInnerEdits(bom domain.ResolvedBom, item domain.ProjectItem, module domain.Module, choices map[string]string, catalog domain.Catalog) (domain.ResolvedBom, error) {
	input := AuthoringResolveInput{Module: module, Catalog: catalog, OptionChoices: choices}
	if item.CustomDims != nil {
		input.Dims = &LayoutDims{WidthMm: item.CustomDims.WidthMm, HeightMm: item.CustomDims.HeightMm, DepthMm: item.CustomDims.DepthMm}
	}
	composed, err := composeInnerEdits(input, item.InnerEdits)
	if err != nil {
		return domain.ResolvedBom{}, err
	}
	return composed.applyToBom(bom, module, catalog, choices)
}

// InnerEditsPriceParameter reports whether a non-default value of a quantity
// parameter is already priced through the edits: they carry exactly that many
// occurrences of its component.
func InnerEditsPriceParameter(definition domain.FurnitureParameterDefinition, value any, edits *domain.DesignInnerEdits) bool {
	binding := definition.Binding
	count, numeric := value.(float64)
	if edits == nil || binding == nil || !numeric || binding.Kind != domain.FurnitureParameterBindingComponentQuantity {
		return false
	}
	occurrences, edited := edits.Components["mod-"+binding.ComponentID]
	return edited && float64(len(occurrences)) == count
}
