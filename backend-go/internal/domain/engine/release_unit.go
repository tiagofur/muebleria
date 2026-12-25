package engine

import (
	"fmt"
	"math"
	"strings"

	"github.com/tiagofur/muebles-backend/internal/domain"
)

// ResolvedReleaseUnit preserves physical identity around the existing BOM engine.
// It is not a persisted snapshot, collection deduplication or machining proof.
type ResolvedReleaseUnit struct {
	FurnitureInstanceID   string
	FurnitureDefinitionID string
	EvaluatedParameters   map[string]any
	BOM                   domain.ResolvedBom
	// #793 — module industrial identity frozen at resolve time (same catalog
	// read as the BOM): the r5 PTX label route serializes THESE, never a
	// live re-read. Zero/empty values (older snapshots) mean the identity was
	// not frozen — consumers fail closed instead of substituting the catalog.
	ModuleCode     string
	ModuleName     string
	ModuleWidthMm  int
	ModuleHeightMm int
	ModuleDepthMm  int
}

// ReleaseUnitOpening (#1305) carries the per-furniture opening resolution
// the release consumes: the resolved front region (BOM + routing layout),
// the pinned member set (derived hardware in the layout), the resolved body
// modifiers (side notches) and the resolved member BOM lines (production
// hardware demand). All four come from ONE ResolveDesignOpening output over
// the revision's frozen selection — the release never re-derives them.
type ReleaseUnitOpening struct {
	Fronts    []OpeningResolvedFront
	Members   *OpeningMembers
	Modifiers []ResolvedOpeningBodyModifier
	BOMLines  []OpeningResolvedBOMLine
}

// openingMemberHardwareLines synthesizes the opening members' production
// hardware lines from the resolved member BOM (#1263 rules — profile run in
// metres, supports per length, caps per exposed end). No OptionRole: the
// demand derives from the versioned opening selection, never from a material
// choice, so the choices≡consumed gate ignores it. Lines without a resolved
// hardware id place no demand (truthful absence — the underivable-BOM case
// blocks upstream at the selection gate, never here).
func openingMemberHardwareLines(moduleCode string, lines []OpeningResolvedBOMLine) []domain.ResolvedHardwareLine {
	out := make([]domain.ResolvedHardwareLine, 0, len(lines))
	for _, line := range lines {
		if line.HardwareID == "" || line.Quantity <= 0 {
			continue
		}
		out = append(out, domain.ResolvedHardwareLine{
			ID:         fmt.Sprintf("%s-opening-%s", moduleCode, line.LineID),
			Quantity:   line.Quantity,
			HardwareID: line.HardwareID,
		})
	}
	return out
}

// unitOpeningFor resolves the map entry for one physical unit; a nil/absent
// map or a unit the opening does not govern resolves with no opening.
func unitOpeningFor(openings map[string]ReleaseUnitOpening, furnitureInstanceID string) *ReleaseUnitOpening {
	if len(openings) == 0 {
		return nil
	}
	if opening, ok := openings[furnitureInstanceID]; ok {
		return &opening
	}
	return nil
}

// ResolveReleaseUnit resolves one unversioned revision item from an already
// tenant-scoped catalog. Callers must capture that catalog and result atomically;
// this pure function does not make a mutable catalog historically authoritative.
func ResolveReleaseUnit(item domain.DesignRevisionItem, catalog domain.Catalog) (*ResolvedReleaseUnit, error) {
	return resolveReleaseUnit(item, catalog, nil, nil, nil)
}

func resolveReleaseUnit(item domain.DesignRevisionItem, catalog domain.Catalog, collection *releaseExpansionBudget, baseCtx *BaseResolutionContext, opening *ReleaseUnitOpening) (*ResolvedReleaseUnit, error) {
	return resolveReleaseUnitOpt(item, catalog, collection, true, baseCtx, opening)
}

// resolveReleaseUnitOpt with strictChoices=false skips the choices≡consumed
// tail validation: the #826 consumption helpers resolve with the FULL
// commercial seed (extra roles included) to derive the consumed set, then let
// callers intersect or reject explicitly. baseCtx (#830) is the unit's frozen
// base-treatment authority; nil resolves with the module catalog defaults.
func resolveReleaseUnitOpt(item domain.DesignRevisionItem, catalog domain.Catalog, collection *releaseExpansionBudget, strictChoices bool, baseCtx *BaseResolutionContext, opening *ReleaseUnitOpening) (*ResolvedReleaseUnit, error) {
	if strings.TrimSpace(item.FurnitureInstanceID) == "" || strings.TrimSpace(item.FurnitureDefinitionID) == "" {
		return nil, fmt.Errorf("release unit requires physical and definition identities")
	}
	if item.DefinitionVersion != nil {
		return nil, fmt.Errorf("release unit definition version requires unsupported historical catalog resolution")
	}
	var module domain.Module
	matches := 0
	for _, candidate := range catalog.Modules {
		if candidate.ID == item.FurnitureDefinitionID {
			module = candidate
			matches++
		}
	}
	if matches != 1 {
		return nil, fmt.Errorf("release unit requires exactly one matching definition")
	}
	if issues := domain.ValidatePersistedFurnitureParameterDefinitions(module.ParameterDefinitions); len(issues) > 0 {
		return nil, &domain.FurnitureParameterDefinitionsError{Issues: issues}
	}
	if issues := domain.ValidateModuleFurnitureParameterConsumers(module, catalog); len(issues) > 0 {
		return nil, &domain.FurnitureParameterDefinitionsError{Issues: issues}
	}
	// Component and agregado bindings name their target in different fields:
	// the kind of target is part of the identity (#1886).
	targets := map[string]string{}
	for _, definition := range module.ParameterDefinitions {
		if definition.Binding != nil {
			target := "component " + definition.Binding.ComponentID
			if definition.Binding.AgregadoID != "" {
				target = "agregado " + definition.Binding.AgregadoID
			}
			if other, taken := targets[target]; taken {
				return nil, fmt.Errorf("release unit has competing consumers for %s: parameters %s and %s", target, other, definition.Name)
			}
			targets[target] = definition.Name
		}
		// Relationship bindings of GOVERNED kinds are allowed since the v2
		// routing program (#577/#875): the BOM itself never materializes
		// joints — the frozen routing derive resolves them definition-default
		// under the org's governed inputs (factory policy + pinned recipes)
		// and fails closed on any ungoverned joint. Kinds the resolver cannot
		// govern are still rejected here exactly as before: an
		// unrepresentable joint never silently fabricates nothing.
		if definition.Binding != nil && definition.Binding.Relationship != nil {
			switch definition.Binding.Relationship.Kind {
			case "floor-side", "fixed-shelf-side", "back-panel":
				// Governed kinds: the frozen routing derive owns them.
				// back-panel joined the ladder with #874 (productive J1
				// 2026-10-04, 2aa9cb9a) — the derive resolves it through the
				// same fixed-shelf joinery class; the whitelist predating
				// that commit blocked every module carrying the binding
				// (#1309 smoke finding).
			default:
				return nil, fmt.Errorf("release unit relationship binding %s carries ungovernable kind %q", definition.Name, definition.Binding.Relationship.Kind)
			}
		}
	}
	definitions := append([]domain.FurnitureParameterDefinition(nil), module.ParameterDefinitions...)
	definitions = append(definitions, domain.ProjectFurnitureDimensionParameters()...)
	values, issues, err := domain.EvaluateFurnitureParameters(definitions, item.Parameters)
	if err != nil {
		return nil, err
	}
	if len(issues) > 0 {
		return nil, fmt.Errorf("invalid release unit parameters: %v", issues)
	}
	var dims *domain.ItemCustomDims
	if strings.TrimSpace(module.StructureID) != "" {
		dimensions := make([]int, 0, 3)
		for _, name := range []string{"widthMm", "heightMm", "depthMm"} {
			value, ok := item.Parameters[name].(float64)
			if !ok || !releaseUnitSafeInteger(value) || value <= 0 {
				return nil, fmt.Errorf("release unit requires explicit positive integer %s", name)
			}
			dimensions = append(dimensions, int(value))
		}
		dims = &domain.ItemCustomDims{WidthMm: dimensions[0], HeightMm: dimensions[1], DepthMm: dimensions[2]}
	} else {
		for _, name := range []string{"widthMm", "heightMm", "depthMm"} {
			if _, present := item.Parameters[name]; present {
				return nil, fmt.Errorf("fixed release unit does not support dimension overrides")
			}
		}
		// Fixed modules do not expand component consumers or parametric bases.
		if len(module.Components) > 0 || len(module.Agregados) > 0 || (module.BaseMode != "" && module.BaseMode != "none") {
			return nil, fmt.Errorf("fixed release unit requires fixed board parts without composition or base synthesis")
		}
	}
	for _, definition := range module.ParameterDefinitions {
		if definition.Binding != nil && (definition.Binding.Kind == domain.FurnitureParameterBindingComponentQuantity || definition.Binding.Kind == domain.FurnitureParameterBindingAgregadoQuantity) {
			value, ok := values[definition.Name].(float64)
			if !ok || !releaseUnitSafeInteger(value) || value < 0 {
				return nil, fmt.Errorf("release unit requires a safe component quantity for %s", definition.Name)
			}
		}
	}
	prepared := ApplyEvaluatedComponentBindings(module, values)
	prepared = ApplyEvaluatedAgregadoBindings(prepared, values)
	if err := validateReleaseUnitExpansion(prepared, catalog, collection, item.MaterialChoices); err != nil {
		return nil, fmt.Errorf("release unit expansion: %w", err)
	}
	// #727: publishedDesignAuthority — the item's explicit dimensions are the
	// manufacturing truth; commercial measure presets are not consulted.
	// #830: the frozen base context (quoted authority) resolves the same
	// effective base mode the pricing snapshot froze for this exact unit.
	// #1305: the design opening's resolved fronts constrain the door parts of
	// the SAME BOM expansion the machining layout will consume, and the
	// resolved member lines (profile run, supports, caps) join the hardware
	// demand — one governed resolve for the cut list, the machining evidence
	// and the purchase requirements.
	var unitOpening *ReleaseUnitOpening
	if opening != nil && (len(opening.Fronts) > 0 || len(opening.BOMLines) > 0) {
		unitOpening = opening
	}
	var bom domain.ResolvedBom
	if unitOpening != nil {
		bom, err = ResolveBomForReleaseWithOpening(prepared, item.MaterialChoices, catalog, dims, baseCtx, unitOpening.Fronts, unitOpening.Modifiers, unitOpening.Members)
	} else {
		bom, err = ResolveBomForRelease(prepared, item.MaterialChoices, catalog, dims, baseCtx)
	}
	if err != nil {
		return nil, err
	}
	if unitOpening != nil {
		bom.HardwareLines = append(bom.HardwareLines, openingMemberHardwareLines(module.Code, unitOpening.BOMLines)...)
	}
	if strictChoices {
		if err := validateReleaseUnitChoices(prepared, item.MaterialChoices, catalog, bom); err != nil {
			return nil, err
		}
	}
	// #1863: the choices above are judged on the plain definition — removing
	// every shelf never turns the shelf material into a surplus choice.
	if !item.InnerEdits.IsEmpty() {
		input := AuthoringResolveInput{Module: module, Catalog: catalog, OptionChoices: item.MaterialChoices, EvaluatedParameters: values}
		if dims != nil {
			input.Dims = &LayoutDims{WidthMm: dims.WidthMm, HeightMm: dims.HeightMm, DepthMm: dims.DepthMm}
		}
		if opening != nil {
			input.Fronts = opening.Fronts
		}
		composed, err := composeInnerEdits(input, item.InnerEdits)
		if err != nil {
			return nil, err
		}
		if bom, err = composed.applyToBom(bom, prepared, catalog, item.MaterialChoices); err != nil {
			return nil, err
		}
	}
	// #793 — freeze the module's industrial identity with the same catalog
	// read that resolved the BOM. Effective dims: the item's explicit
	// dimensions when the unit is parametric, else the definition's declared
	// dims (0 = not declared → empty optional cells downstream).
	widthMm, heightMm, depthMm := module.WidthMm, module.HeightMm, module.DepthMm
	if dims != nil {
		widthMm, heightMm, depthMm = dims.WidthMm, dims.HeightMm, dims.DepthMm
	}
	return &ResolvedReleaseUnit{FurnitureInstanceID: item.FurnitureInstanceID,
		FurnitureDefinitionID: module.ID, EvaluatedParameters: values, BOM: bom,
		ModuleCode: module.Code, ModuleName: module.Name,
		ModuleWidthMm: widthMm, ModuleHeightMm: heightMm, ModuleDepthMm: depthMm}, nil
}

func releaseUnitSafeInteger(value float64) bool {
	return !math.IsNaN(value) && !math.IsInf(value, 0) && math.Trunc(value) == value &&
		math.Abs(value) <= math.Min(9007199254740991, float64(int(^uint(0)>>1)))
}

// ConsumedOptionRoles is the single source of truth for "which option roles
// the resolved definition actually consumes" (#826). The release gate below
// and every seeding/materialization surface derive from THIS function so their
// verdicts can never diverge. Keys are the effective choice roles — the direct
// part role, or the legacy alias that satisfied it — and EDGE appears only
// when a resolved board part carries edges.
func ConsumedOptionRoles(module domain.Module, choices map[string]string, catalog domain.Catalog, bom domain.ResolvedBom) map[string]string {
	consumed := map[string]string{}
	for _, part := range bom.BoardParts {
		role := part.OptionRole
		if strings.TrimSpace(choices[role]) == "" {
			for _, alias := range legacyFrontAliasTargets(role) {
				if strings.TrimSpace(choices[alias]) != "" {
					role = alias
					break
				}
			}
		}
		consumed[role] = part.MaterialID
		if part.EdgeBandID != "" {
			consumed["EDGE"] = part.EdgeBandID
		}
	}
	catalogLineIDs := map[string]bool{}
	for _, line := range collectAllHardwareLines(module, catalog, choices) {
		catalogLineIDs[line.ID] = true
		if line.HardwareID == "" {
			for _, resolved := range bom.HardwareLines {
				if resolved.ID == line.ID {
					consumed[line.OptionRole] = resolved.HardwareID
				}
			}
		}
	}
	// #1046: role-based hardware placements consume their choice exactly like
	// role-based hardware lines — the layout resolver substitutes the concrete
	// chosen hardware before machining/demand, so the released choice set must
	// keep the role or the gate would silently drop it. Only a role the
	// placement actually resolves consumes; the optional-group drop and the
	// required-group failure consume nothing (the latter blocks the resolve).
	consumePlacementOptionRoles(module, catalog, choices, consumed)
	// #830: base treatment synthesizes hardware lines (ZOCLO_PERFIL/PATAS)
	// that no catalog line owns. A resolved synthesized line only exists when
	// the effective base mode asked for it AND the choice selected its
	// hardware — so it consumes exactly that role under the governing mode.
	for _, resolved := range bom.HardwareLines {
		if !catalogLineIDs[resolved.ID] {
			consumed[resolved.OptionRole] = resolved.HardwareID
		}
	}
	// #1555: the resolve CONSULTS the agregado option role (which cajón the
	// bay mounts) and the kit accessory group choices when it draws and
	// quotes the bay — the consumed set must carry them or the #826
	// intersection silently changes the next resolve's BOM (different kit,
	// missing accessory line) and the gate rejects the user's picks.
	consumeAgregadoAndAccessoryChoices(module, catalog, choices, consumed)
	return consumed
}

// Only choices consumed by the resolved definition are accepted. Reuse the
// engine's explicit front-alias table; never infer role semantics from names.
func validateReleaseUnitChoices(module domain.Module, choices map[string]string, catalog domain.Catalog, bom domain.ResolvedBom) error {
	consumed := ConsumedOptionRoles(module, choices, catalog, bom)
	for role, id := range choices {
		if role == "" || id == "" || consumed[role] != id {
			return fmt.Errorf("release unit choice %s is not consumed by the resolved definition", role)
		}
	}
	return nil
}
