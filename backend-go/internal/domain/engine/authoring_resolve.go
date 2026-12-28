package engine

import (
	"fmt"
	"math"
	"sort"
	"strings"

	"github.com/tiagofur/muebles-backend/internal/domain"
)

// Versioned rich authoring resolve (#477): the stateless boundary that turns
// a semantic furniture authoring snapshot (occurrences, relationship/joint
// intent, manual hardware placements) into the authoritative resolved result
// — #415 native layout, machining with provenance, deterministic
// fingerprint, structured preflight issues. Nothing here persists business
// state: identical inputs resolve to identical outputs, and client occurrence
// IDs stay authoring-scoped (never promoted to Project identity).
//
// Contract: granete.sketchup-authoring-resolve.v1
// Fixture:  contracts/sketchupAuthoringResolve.contract.json (Go is the
// golden author; TS/Ruby consume it for parity).

const (
	// AuthoringResolveSchemaName/Version/ID are the compound schema identity
	// every request must carry exactly (#477: unknown version fails closed).
	AuthoringResolveSchemaName    = "granete.sketchup-authoring-resolve"
	AuthoringResolveSchemaVersion = "1.0"
	AuthoringResolveSchemaID      = AuthoringResolveSchemaName + ".v1"
)

// Resolve-scoped validation of the accepted intent. This is deliberately
// NOT the #347 manufacturing preflight verdict: it never claims fabrication
// readiness, and the full preflight contract is published as the link to
// obtain the authoritative result (#347 owns that model).
const (
	AuthoringValidationScope       = "authoring-resolve-subset"
	AuthoringValidationClear       = "clear"
	AuthoringValidationBlocked     = "blocked"
	ManufacturingPreflightContract = "granete.manufacturing-preflight.v1"
)

// AuthoringOccurrenceTransform carries authoring intent for an occurrence.
// v1 supports a translation in the assembly (furniture) frame only; the
// server resolves everything else (orientation, thickness, geometry).
type AuthoringOccurrenceTransform struct {
	Frame         string     `json:"frame"`
	TranslationMm [3]float64 `json:"translationMm"`
}

// AuthoringOccurrence is one concrete component occurrence of the authoring
// snapshot (#346 identity semantics: componentInstanceId is the only valid
// anchor/host target; componentDefinitionId may be shared by many copies).
type AuthoringOccurrence struct {
	ComponentInstanceID   string                        `json:"componentInstanceId"`
	ComponentDefinitionID string                        `json:"componentDefinitionId,omitempty"`
	CatalogComponentID    string                        `json:"catalogComponentId,omitempty"`
	Role                  string                        `json:"role,omitempty"`
	Transform             *AuthoringOccurrenceTransform `json:"transform,omitempty"`
}

// AuthoringRelationshipAnchor mirrors the TS RelationshipAnchor.
type AuthoringRelationshipAnchor struct {
	ComponentInstanceID string `json:"componentInstanceId"`
	Role                string `json:"role"`
	Face                string `json:"face,omitempty"`
	Reference           string `json:"reference,omitempty"`
}

// AuthoringRelationshipFamily is one independently counted station family
// inside a single joint (#874 J2-A).
type AuthoringRelationshipFamily struct {
	FamilyID      string  `json:"familyId"`
	Count         int     `json:"count"`
	StartMarginMm float64 `json:"startMarginMm,omitempty"`
	EndMarginMm   float64 `json:"endMarginMm,omitempty"`
}

// AuthoringRelationship mirrors the TS PartRelationshipIntent: constructive
// intent, never final perforations.
type AuthoringRelationship struct {
	RelationshipID  string                        `json:"relationshipId"`
	Kind            string                        `json:"kind"`
	Source          AuthoringRelationshipAnchor   `json:"source"`
	Targets         []AuthoringRelationshipAnchor `json:"targets"`
	JoinerySystemID string                        `json:"joinerySystemId,omitempty"`
	Parameters      map[string]any                `json:"parameters,omitempty"`
	// Families declares independent operation families; mutually exclusive
	// with a stationCount parameter (validated fail-closed).
	Families []AuthoringRelationshipFamily `json:"families,omitempty"`
	// Recipes carries the versioned per-contact technical recipes a
	// fixed-shelf-side relationship consumes (#874 J2-B): the exact
	// ContactOperationRecipe contract shape, one recipe per declared contact.
	Recipes []ContactOperationRecipe `json:"recipes,omitempty"`
}

// AuthoringManualPlacement is the resolve-scoped manual placement intent.
// v1 carries the authored rotationDeg (per-axis board-frame Euler, same
// name/type as domain.HardwarePlacement.RotationDeg) but no handedness:
// fields without resolution semantics are still not accepted (#668 F6).
type AuthoringManualPlacement struct {
	HardwarePlacementID     string                      `json:"hardwarePlacementId"`
	PlacementKind           string                      `json:"placementKind,omitempty"`
	CatalogHardwareID       string                      `json:"catalogHardwareId"`
	HostComponentInstanceID string                      `json:"hostComponentInstanceId"`
	AnchorFace              string                      `json:"anchorFace"`
	OffsetMm                [2]float64                  `json:"offsetMm"`
	RotationDeg             *domain.HardwareRotationDeg `json:"rotationDeg,omitempty"`
	// DoorAffinity groups this placement under a door slot for the SketchUp
	// inspector "Apertura y Accesorios" card (#529). Nil for non-door hardware.
	DoorAffinity *domain.DoorAffinity `json:"doorAffinity,omitempty"`
}

// NormalizedAuthoringComponent is the server-normalized occurrence echo.
type NormalizedAuthoringComponent struct {
	ComponentInstanceID   string `json:"componentInstanceId"`
	ComponentDefinitionID string `json:"componentDefinitionId"`
	// CatalogComponentID is absent on a loose board part: it belongs to its
	// furniture, not to the component library.
	CatalogComponentID string                        `json:"catalogComponentId,omitempty"`
	Role               string                        `json:"role"`
	Transform          *AuthoringOccurrenceTransform `json:"transform,omitempty"`
}

// NormalizedAuthoringIntent is the stateless mutation receipt: the complete
// effective authoring state the server accepted. Clients echo it as the base
// of the next snapshot; resolved data (layout, machining) never re-enters it.
type NormalizedAuthoringIntent struct {
	Parameters         map[string]any                 `json:"parameters"`
	MaterialChoices    map[string]string              `json:"materialChoices"`
	Components         []NormalizedAuthoringComponent `json:"components"`
	Relationships      []AuthoringRelationship        `json:"relationships"`
	HardwarePlacements []AuthoringManualPlacement     `json:"hardwarePlacements"`
}

// AuthoringResolveInput is everything the stateless resolve needs. Occurrences
// nil = definition default occurrence set (GET layout parity); ManualPlacementsPresent
// distinguishes "not authoring hardware" from "authored an empty set".
type AuthoringResolveInput struct {
	Module                  domain.Module
	Catalog                 domain.Catalog
	Dims                    *LayoutDims
	OptionChoices           map[string]string
	PrecisionMm             float64
	Occurrences             []AuthoringOccurrence
	Relationships           []AuthoringRelationship
	ManualPlacements        []AuthoringManualPlacement
	ManualPlacementsPresent bool
	EvaluatedParameters     map[string]any
	// ResolvedSideRecipes carries server-resolved profile recipes (#916):
	// release-pinned profiles joined with the organization's component side
	// assignments, synthesized by the api layer. The engine injects them
	// into fixed-shelf-side relationships that declare none
	// (authored-override-wins, complete coverage required).
	ResolvedSideRecipes []ResolvedSideRecipe
	// FactoryConstructionPolicy carries the organization's factory station
	// rules (#875) decoded from its active overlay by the api layer. nil
	// means inherit everywhere: authored intent first, then the definition's
	// own defaults.
	FactoryConstructionPolicy *FactoryConstructionPolicy
	// Fronts (#1264 / V2 OPEN-FRONT): the server-resolved opening front
	// region for the design this furniture belongs to — synthesized by the
	// api layer from the design's persisted opening selection (pin-first,
	// fail-closed on blocked states BEFORE the resolve). nil = no opening:
	// the layout stays byte-identical to the pre-opening semantics.
	Fronts []OpeningResolvedFront
	// OpeningMembers (#1274): the selection's pinned member set materialized
	// as derived hardware placements when Fronts constrained this furniture.
	// nil = no members to place.
	OpeningMembers *OpeningMembers
	// OpeningBodyModifiers (#1287 / §13.3): the resolved declared body
	// effects (the side notch) materialized on the boards by the layout
	// pass. nil = nothing declared.
	OpeningBodyModifiers []ResolvedOpeningBodyModifier
}

// AuthoringResolveResult carries the accepted resolve. StructuralIssues
// non-empty means the snapshot was rejected (no resolved result is usable).
type AuthoringResolveResult struct {
	Layout           FurnitureLayout
	Normalized       NormalizedAuthoringIntent
	Machining        AuthoringMachining
	ValidationStatus string
	ValidationIssues []domain.ContractIssue
	StructuralIssues []domain.ContractIssue
	// DoorSwingAccessoriesGroups (#529) groups hinges/handles by door and swing
	// side so the SketchUp inspector can render the Apertura y Accesorios card
	// with authoritative provenance. One entry per door slot; empty slices when
	// the definition has no doorSwing parameter. Pure presentation metadata —
	// manufacturing truth remains in HardwarePlacements + Machining.
	DoorSwingAccessoriesGroups []domain.DoorAccessoryGroup
	// ResolvedAgregadoMotions (#529 Slice B) carries the authoritative motion
	// definition for each door panel so the 3D viewer can animate open/close.
	// Nil when the definition has no doorSwing parameter.
	ResolvedAgregadoMotions []ResolvedAgregadoMotion
}

// plannedCopy is one occurrence slot of a planned template.
type plannedCopy struct {
	instanceID  string
	translation *[3]float64
}

// authoringPlan maps template definition ID → ordered copies. Copy order is
// deterministic and request-order-insensitive: un-authored occurrences
// (sorted by ID) take the default pose slots first, authored ones (sorted by
// ID) follow with their own translations.
type authoringPlan struct {
	active    bool
	templates map[string][]plannedCopy
	emitted   map[string]bool
}

// authoringTemplateIndex is the definition's default expansion shape the
// snapshot is validated against (collected via a dry-run expansion).
type authoringTemplateIndex struct {
	entries map[string]*authoringTemplateInfo
}

type authoringTemplateInfo struct {
	defID                string
	catalogComponentID   string
	placement            string
	defaultCount         int
	entryCount           int
	agregado             bool
	defaultOccurrenceIDs map[string]struct{}
}

func (idx *authoringTemplateIndex) note(defID, catalogComponentID, placement string, quantity int, agregado bool) {
	if idx.entries == nil {
		idx.entries = map[string]*authoringTemplateInfo{}
	}
	info, ok := idx.entries[defID]
	if !ok {
		info = &authoringTemplateInfo{defID: defID, catalogComponentID: catalogComponentID, placement: placement, agregado: agregado}
		idx.entries[defID] = info
	}
	if quantity < 0 {
		quantity = 0
	}
	info.defaultCount += quantity
	info.entryCount++
}

// movableInternal is the single #467 direct-authoring rule: a non-agregado
// template placed `interno` and backed by exactly one definition entry. It
// governs both occurrence-count authoring (planOccurrences) and the
// authoring-capability publication on every resolved layout. Nil-safe: an
// unknown template is never authorable.
func (t *authoringTemplateInfo) movableInternal() bool {
	if t == nil {
		return false
	}
	return !t.agregado && t.placement == string(domain.PlacementInterno) && t.entryCount <= 1
}

// ResolveAuthoringLayout resolves a rich authoring snapshot against the
// authoritative module definition. Pure and deterministic: the same input
// always produces the same result; no business records are created.
func ResolveAuthoringLayout(input AuthoringResolveInput) (*AuthoringResolveResult, error) {
	structural := []domain.ContractIssue{}
	manufacturing := []domain.ContractIssue{}
	if issues := domain.ValidateModuleFurnitureParameterConsumers(input.Module, input.Catalog); len(issues) != 0 {
		return nil, &domain.FurnitureParameterDefinitionsError{Issues: issues}
	}

	if input.PrecisionMm <= 0 || math.IsNaN(input.PrecisionMm) || math.IsInf(input.PrecisionMm, 0) {
		input.PrecisionMm = 0.01
	}

	// Condition bindings own their entry and its authored dependents. Dropping
	// an entry removes only relationships/hardware anchored to that entry.
	filterDisabledConditionDependents(&input)

	// Apply declarative consumers before any authoritative expansion. Parameter
	// names never select behavior here; only the versioned binding does.
	input.Module = ApplyEvaluatedComponentBindings(input.Module, input.EvaluatedParameters)
	input.Module = ApplyEvaluatedAgregadoBindings(input.Module, input.EvaluatedParameters)

	// 1. Dry-run the default expansion to collect the template index the
	// snapshot must map onto (structure/module/agregado walk, same code path
	// as the real resolve).
	templateIndex, _, err := resolveDefaultTemplates(input)
	if err != nil {
		return nil, err
	}

	// 2. Validate + plan the occurrence snapshot.
	plan := &authoringPlan{templates: map[string][]plannedCopy{}, emitted: map[string]bool{}}
	if input.Occurrences != nil {
		plan.active = true
		planOccurrences(plan, input.Occurrences, templateIndex, &structural)
		validateBoundOccurrenceCounts(input.Module, input.EvaluatedParameters, input.Occurrences, &structural)
	}

	// 3. Resolve the layout with the plan (nil plan = default expansion).
	var opts resolveOptions
	if plan.active {
		opts.plan = plan
	}
	if input.ManualPlacementsPresent {
		opts.manualPlacements = &input.ManualPlacements
	}
	opts.fronts = input.Fronts
	opts.openingMembers = input.OpeningMembers
	opts.openingBodyModifiers = input.OpeningBodyModifiers
	layout, boards, err := resolveFurnitureLayoutOpts(input.Module, input.Catalog, input.Dims, input.OptionChoices, opts)
	if err != nil {
		return nil, err
	}

	// #1502: accesorios de kit requeridos sin elección — fail-closed visible
	// con el código del contrato cerrado (status blocked, layout presente:
	// el usuario ve la bahía y elige el accesorio).
	manufacturing = append(manufacturing, accessoryChoiceContractIssues(layout.AssemblyRejections)...)
	// #1714: una bisagra del patrón que sigue sobre un entrepaño o cajón
	// interno es un AVISO visible (no bloquea: la posición se conserva).
	manufacturing = append(manufacturing, hingeNoticeContractIssues(layout.HingeNotices)...)

	// 3b. Position range authority (#467): an authored translation must stay
	// inside the furniture envelope the layout itself resolved. Deeper
	// manufacturing constraints (clearances, interference, relationship
	// limits) stay with the machining/preflight stages — the client never
	// pre-decides any of them.
	structural = append(structural, validateOccurrenceRanges(input.Occurrences, layout.DimensionsMm)...)

	if len(structural) > 0 {
		return &AuthoringResolveResult{Layout: layout, StructuralIssues: structural}, nil
	}

	// 4. Effective manual placement set: authored placements replace the
	// definition defaults; absent placements materialize the defaults as
	// intents so the normalized snapshot is always the complete state.
	effectivePlacements, placementIssues := effectiveManualPlacements(boards, input.ManualPlacements, input.ManualPlacementsPresent, input.Catalog)
	structural = append(structural, placementIssues...)

	// 5. Authoritative relationship interpretation (#467): under the full
	// occurrence-snapshot contract the client echoes its last-accepted
	// relationship intent VERBATIM — it never filters or constructs topology.
	// The server owns dependency semantics: relationships anchored on
	// occurrences the snapshot dropped are stale-by-removal and are pruned
	// here; every other relationship survives exactly. Without a snapshot
	// (params/materials-only resolve) relationships are not part of a full
	// state echo, so orphaned anchors still reject below. Declarative
	// relationship templates then turn every bound quantity into
	// manufacturing intent (authored equivalents win by source+kind).
	if plan.active {
		input.Relationships = pruneRemovedAnchorRelationships(input.Relationships, boards)
	}
	input.Relationships = materializeBoundRelationships(input.Module.ParameterDefinitions, input.EvaluatedParameters, boards, input.Relationships, input.FactoryConstructionPolicy)
	input.Relationships = applyFactoryStationPatterns(input.Relationships, input.FactoryConstructionPolicy, boards)
	input.Relationships = injectResolvedSideRecipes(input.Relationships, boards, input.ResolvedSideRecipes)
	relationshipIssues := validateRelationships(input.Relationships, boards)
	structural = append(structural, relationshipIssues...)

	if len(structural) > 0 {
		return &AuthoringResolveResult{Layout: layout, StructuralIssues: structural}, nil
	}

	// 6. Derive machining (Go port of the #356 resolver over resolved boards).
	machiningForPlacements := make([]effectivePlacementForMachining, 0, len(effectivePlacements))
	for _, p := range effectivePlacements {
		machiningForPlacements = append(machiningForPlacements, effectivePlacementForMachining{intent: p.intent, board: p.board})
	}
	// Production passes no family profile resolver (#874 J2-A.2): without
	// verified technical profiles family-bearing relationships stay at
	// TECHNICAL_PROFILE_REQUIRED with zero operations. Test contexts inject
	// synthetic profiles explicitly.
	machining, machiningIssues := deriveAuthoringMachining(boards, input.Relationships, machiningForPlacements, input.Catalog, nil, input.FactoryConstructionPolicy, layout.Assemblies)
	manufacturing = append(manufacturing, machiningIssues...)
	machining.ManufacturingFingerprint = authoringManufacturingFingerprint(
		layout, boards, machiningForPlacements, machining.DerivedHardwarePlacements, machining.Operations, machining.JoineryStatuses)

	// 7. Normalized snapshot (stateless receipt).
	normalized := buildNormalizedIntent(input, layout, boards, effectivePlacements)

	// 8. Door Swing & Door Accessories (#529): authoritative grouping of
	// hinges/handles per door plus derived swing side. Pure presentation
	// metadata; manufacturing truth is never rebuilt from this section.
	doorGroups := computeDoorSwingAccessories(
		input.Module.ParameterDefinitions,
		input.EvaluatedParameters,
		boards,
		effectivePlacements,
		input.Catalog,
	)
	// Annotate placements with door affinity so downstream (normalized, API
	// response, hardware child view) can surface "Pertenece a Puerta 1…"
	// without re-deriving the grouping.
	stampDoorAffinity(normalized.HardwarePlacements, doorGroups)

	// Collect the door boards in the same order computeDoorSwingAccessories
	// uses (FRENTE boards, stable index) so computeDoorSwingMotions can pair
	// each motion with its board's component-instance ID.
	var doorBoardPtrs []*layoutBoard
	for i := range boards {
		if isDoorBoard(&boards[i]) {
			doorBoardPtrs = append(doorBoardPtrs, &boards[i])
		}
	}
	agregadoMotions := computeDoorSwingMotions(doorBoardPtrs, doorGroups)

	return &AuthoringResolveResult{
		Layout:                     layout,
		Normalized:                 normalized,
		Machining:                  machining,
		ValidationStatus:           validationStatusFor(manufacturing),
		ValidationIssues:           manufacturing,
		DoorSwingAccessoriesGroups: doorGroups,
		ResolvedAgregadoMotions:    agregadoMotions,
	}, nil
}

// resolveDefaultTemplates dry-runs the default expansion of a module whose
// bindings are already applied: its boards and the template index an
// occurrence snapshot must map onto.
func resolveDefaultTemplates(input AuthoringResolveInput) (*authoringTemplateIndex, []layoutBoard, error) {
	templateIndex := &authoringTemplateIndex{}
	_, defaultBoards, err := resolveFurnitureLayoutOpts(input.Module, input.Catalog, input.Dims, input.OptionChoices, resolveOptions{templateCollector: templateIndex, fronts: input.Fronts})
	if err != nil {
		return nil, nil, err
	}
	for _, board := range defaultBoards {
		template := templateIndex.entries[board.defID]
		if template == nil {
			continue
		}
		if template.defaultOccurrenceIDs == nil {
			template.defaultOccurrenceIDs = map[string]struct{}{}
		}
		template.defaultOccurrenceIDs[board.id] = struct{}{}
	}
	return templateIndex, defaultBoards, nil
}

func filterDisabledConditionDependents(input *AuthoringResolveInput) {
	disabledDefinitions := map[string]bool{}
	for _, definition := range input.Module.ParameterDefinitions {
		binding := definition.Binding
		if binding == nil || binding.Kind != domain.FurnitureParameterBindingComponentCondition {
			continue
		}
		if enabled, ok := input.EvaluatedParameters[definition.Name].(bool); ok && !enabled {
			disabledDefinitions["mod-"+binding.ComponentID] = true
		}
	}
	if len(disabledDefinitions) == 0 {
		return
	}
	removedInstances := map[string]bool{}
	if input.Occurrences != nil {
		kept := make([]AuthoringOccurrence, 0, len(input.Occurrences))
		for _, occurrence := range input.Occurrences {
			if disabledDefinitions[occurrence.ComponentDefinitionID] {
				removedInstances[occurrence.ComponentInstanceID] = true
				continue
			}
			kept = append(kept, occurrence)
		}
		input.Occurrences = kept
	}
	isDisabledInstance := func(instanceID string) bool {
		if removedInstances[instanceID] {
			return true
		}
		for definitionID := range disabledDefinitions {
			if strings.HasPrefix(instanceID, definitionID+"-copy-") {
				return true
			}
		}
		return false
	}
	relationships := make([]AuthoringRelationship, 0, len(input.Relationships))
	for _, relationship := range input.Relationships {
		dependent := isDisabledInstance(relationship.Source.ComponentInstanceID)
		for _, target := range relationship.Targets {
			dependent = dependent || isDisabledInstance(target.ComponentInstanceID)
		}
		if !dependent {
			relationships = append(relationships, relationship)
		}
	}
	input.Relationships = relationships
	placements := make([]AuthoringManualPlacement, 0, len(input.ManualPlacements))
	for _, placement := range input.ManualPlacements {
		if !isDisabledInstance(placement.HostComponentInstanceID) {
			placements = append(placements, placement)
		}
	}
	input.ManualPlacements = placements
}

func validateBoundOccurrenceCounts(module domain.Module, values map[string]any, occurrences []AuthoringOccurrence, issues *[]domain.ContractIssue) {
	counts := map[string]int{}
	for _, occurrence := range occurrences {
		counts[occurrence.ComponentDefinitionID]++
	}
	for _, definition := range module.ParameterDefinitions {
		binding := definition.Binding
		if binding == nil || (binding.Kind != domain.FurnitureParameterBindingComponentQuantity && binding.Kind != domain.FurnitureParameterBindingComponentCondition) {
			continue
		}
		if _, present := values[definition.Name]; !present {
			continue
		}
		expectedCount := 0
		for _, instance := range module.Components {
			if instance.ComponentID == binding.ComponentID {
				expectedCount += instance.Quantity
			}
		}
		definitionID := "mod-" + binding.ComponentID
		if counts[definitionID] != expectedCount {
			*issues = append(*issues, domain.ContractIssue{
				Code: "PARAMETER_BINDING_CONFLICT", Message: fmt.Sprintf("%s requires %d occurrences of %s", definition.Name, expectedCount, definitionID),
				Severity: domain.IssueSeverityError, Path: "furniture.components",
				Remediation: "Send a full occurrence snapshot consistent with the evaluated parameter value.",
				Details:     map[string]any{"parameter": definition.Name, "expectedCount": expectedCount, "receivedCount": counts[definitionID], "componentDefinitionId": definitionID},
			})
		}
	}
}

func materializeBoundRelationships(definitions []domain.FurnitureParameterDefinition, values map[string]any, boards []layoutBoard, authored []AuthoringRelationship, policy *FactoryConstructionPolicy) []AuthoringRelationship {
	result := append([]AuthoringRelationship(nil), authored...)
	has := map[string]bool{}
	for _, relationship := range result {
		has[relationship.Kind+"\x00"+relationship.Source.ComponentInstanceID] = true
	}
	// An authored fixed-shelf-side joint replaces the legacy shelf-support
	// binding for the same source panel: one panel end carries one joint
	// system, and drilling the recipe pilot and the minifix cam on the same
	// face is a physical contradiction, not a resolvable conflict (#939).
	recipeReplacedSources := map[string]bool{}
	for _, relationship := range authored {
		if relationship.Kind == "fixed-shelf-side" {
			recipeReplacedSources[relationship.Source.ComponentInstanceID] = true
		}
	}
	byComponent := map[string][]layoutBoard{}
	for _, board := range boards {
		byComponent[board.catalogComponentID] = append(byComponent[board.catalogComponentID], board)
	}
	for _, definition := range definitions {
		binding := definition.Binding
		if binding == nil || binding.Relationship == nil {
			continue
		}
		switch binding.Kind {
		case domain.FurnitureParameterBindingComponentQuantity:
			for index, source := range byComponent[binding.ComponentID] {
				if binding.Relationship.Kind == "shelf-support" && recipeReplacedSources[source.id] {
					continue
				}
				key := binding.Relationship.Kind + "\x00" + source.id
				if has[key] {
					continue
				}
				targets := make([]AuthoringRelationshipAnchor, 0, len(binding.Relationship.Targets))
				for _, target := range binding.Relationship.Targets {
					candidates := byComponent[target.ComponentID]
					if len(candidates) == 0 {
						continue
					}
					targets = append(targets, AuthoringRelationshipAnchor{ComponentInstanceID: candidates[0].id, Role: target.Role})
				}
				result = append(result, AuthoringRelationship{
					RelationshipID: fmt.Sprintf("parameter-%s-%d", definition.Name, index+1), Kind: binding.Relationship.Kind,
					Source: AuthoringRelationshipAnchor{ComponentInstanceID: source.id, Role: binding.Relationship.SourceRole}, Targets: targets,
				})
				has[key] = true
			}
		case domain.FurnitureParameterBindingStructureRelationship:
			// Factory policy first (#875): a factory-provenance rule for this
			// kind replaces the definition's DEFAULT station pattern —
			// self-service governance without editing definitions. The
			// COMPONENT exception for this binding's catalog component (#875
			// slice 3) governs before the factory-wide rule: the C3 ladder is
			// component exception → factory family rule → library default.
			// Construction-declared families are explicit authored intent and
			// stay policy-immune. Without a rule the station count is the
			// parameter's own value (defaults included); unusable values
			// materialize nothing rather than a fabricated pattern. Authored
			// equivalents win by kind+source.
			rule := policy.RuleForComponent(binding.ComponentID, binding.Relationship.Kind)
			hasFamilies := len(binding.Relationship.Families) > 0
			var parameters map[string]any
			// Authored maxSpacing (#1065) is the FIRST tier of the C3 ladder:
			// the construction declares spacing-driven counts on the real
			// contact span, scaling with the furniture's dimensions.
			if !hasFamilies && binding.Relationship.Station != nil && binding.Relationship.Station.MaxSpacingMm != nil {
				parameters = map[string]any{
					"maxSpacingMm":  *binding.Relationship.Station.MaxSpacingMm,
					"startMarginMm": binding.Relationship.Station.StartMarginMm,
					"endMarginMm":   binding.Relationship.Station.EndMarginMm,
				}
			} else if rule != nil && !hasFamilies {
				// A spacing rule owns the pattern (#1065): materialize
				// maxSpacingMm — never stationCount, which a spacing rule
				// zeroes. Injecting the zero count here used to fail every
				// policy-governed bound joint with STATION_PATTERN_INVALID.
				parameters = map[string]any{
					"startMarginMm": rule.StartMarginMm,
					"endMarginMm":   rule.EndMarginMm,
				}
				if rule.MaxSpacingMm != nil {
					parameters["maxSpacingMm"] = *rule.MaxSpacingMm
				} else {
					parameters["stationCount"] = float64(rule.StationsCount)
				}
			} else {
				count, ok := structureStationCount(definition, values)
				if !ok {
					continue
				}
				parameters = map[string]any{"stationCount": count}
				if binding.Relationship.Station != nil {
					parameters["startMarginMm"] = binding.Relationship.Station.StartMarginMm
					parameters["endMarginMm"] = binding.Relationship.Station.EndMarginMm
				}
			}
			for index, source := range byComponent[binding.ComponentID] {
				key := binding.Relationship.Kind + "\x00" + source.id
				if has[key] {
					continue
				}
				usedTargets := map[string]bool{}
				targets := make([]AuthoringRelationshipAnchor, 0, len(binding.Relationship.Targets))
				for _, target := range binding.Relationship.Targets {
					var candidate *layoutBoard
					for i := range byComponent[target.ComponentID] {
						if !usedTargets[byComponent[target.ComponentID][i].id] {
							candidate = &byComponent[target.ComponentID][i]
							break
						}
					}
					if candidate == nil {
						continue
					}
					usedTargets[candidate.id] = true
					targets = append(targets, AuthoringRelationshipAnchor{
						ComponentInstanceID: candidate.id, Role: target.Role, Face: target.Face,
					})
				}
				if len(targets) == 0 {
					continue
				}
				sourceAnchor := AuthoringRelationshipAnchor{
					ComponentInstanceID: source.id, Role: binding.Relationship.SourceRole,
					Face: binding.Relationship.SourceFace,
				}
				// Inline recipes (construction-declared technical rules) ride
				// the binding verbatim: authored intent that wins over
				// server-resolved side recipes (injectResolvedSideRecipes
				// only synthesizes when Recipes is empty).
				relationshipID := fmt.Sprintf("parameter-%s-%d", definition.Name, index+1)
				inlineRecipes := convertBindingRecipes(binding.Relationship.Recipes, relationshipID, targets)
				// Families (#874 J2-A): construction-declared independent
				// operation families replace the single parameter-driven
				// station count; each family carries its own count/margins.
				if len(binding.Relationship.Families) > 0 {
					result = append(result, AuthoringRelationship{
						RelationshipID: relationshipID,
						Kind:           binding.Relationship.Kind,
						Source:         sourceAnchor, Targets: targets,
						Families: convertBindingFamilies(binding.Relationship.Families),
						Recipes:  inlineRecipes,
					})
				} else {
					result = append(result, AuthoringRelationship{
						RelationshipID: relationshipID,
						Kind:           binding.Relationship.Kind,
						Source:         sourceAnchor, Targets: targets, Parameters: parameters,
						Recipes: inlineRecipes,
					})
				}
				has[key] = true
			}
		}
	}
	sort.SliceStable(result, func(i, j int) bool { return result[i].RelationshipID < result[j].RelationshipID })
	return result
}

// convertBindingFamilies copies construction-declared families into the
// authoring wire shape (same fields, distinct types).
func convertBindingFamilies(families []domain.FurnitureRelationshipFamily) []AuthoringRelationshipFamily {
	out := make([]AuthoringRelationshipFamily, 0, len(families))
	for _, family := range families {
		out = append(out, AuthoringRelationshipFamily{
			FamilyID: family.FamilyID, Count: family.Count,
			StartMarginMm: family.StartMarginMm, EndMarginMm: family.EndMarginMm,
		})
	}
	return out
}

// convertBindingRecipes materializes one binding's inline recipe pattern into
// per-target ContactOperationRecipes: every resolved target instance gets a
// versioned recipe keyed by `{relationshipId}:{targetInstanceId}` (the #874
// J2-B contact identity). One pattern covers every target; N patterns for N
// targets map 1:1 (mirrored joints — front/back entry faces — declare one
// pattern per side). The engine re-validates every rule fail-closed; the
// stationMode passthrough carries the single-centered-fastener pattern.
func convertBindingRecipes(patterns []domain.FurnitureParameterRecipeBinding, relationshipID string, targets []AuthoringRelationshipAnchor) []ContactOperationRecipe {
	if len(patterns) == 0 || len(targets) == 0 {
		return nil
	}
	out := make([]ContactOperationRecipe, 0, len(targets))
	for index, target := range targets {
		pattern := patterns[0]
		if len(patterns) == len(targets) {
			pattern = patterns[index]
		}
		rules := make([]ContactOperationRule, 0, len(pattern.Rules))
		for _, rule := range pattern.Rules {
			rules = append(rules, ContactOperationRule{
				RuleID: rule.RuleID, RuleRevision: rule.RuleRevision,
				ParticipantRole: rule.ParticipantRole, OperationRole: rule.OperationRole,
				EntryFace: rule.EntryFace, OffsetMm: rule.OffsetMm, Axis: rule.Axis,
				DiameterMm: rule.DiameterMm, DepthMm: rule.DepthMm, StationMode: rule.StationMode,
			})
		}
		out = append(out, ContactOperationRecipe{
			ContactID:                relationshipID + ":" + target.ComponentInstanceID,
			RecipeID:                 pattern.RecipeID,
			RecipeRevision:           pattern.RecipeRevision,
			TechnicalProfileID:       pattern.TechnicalProfileID,
			TechnicalProfileRevision: pattern.TechnicalProfileRevision,
			Rules:                    rules,
		})
	}
	return out
}

// structureStationCount reads the station count a structureRelationship
// parameter contributes: the evaluated value when present, the definition
// default otherwise. Only finite integers >= 2 are usable station counts.
func structureStationCount(definition domain.FurnitureParameterDefinition, values map[string]any) (float64, bool) {
	value, present := values[definition.Name]
	if !present {
		value = definition.DefaultValue
	}
	count, ok := value.(float64)
	if !ok || count != math.Trunc(count) || count < 2 ||
		math.IsNaN(count) || math.IsInf(count, 0) {
		return 0, false
	}
	return count, true
}

// validateOccurrenceRanges keeps position validity server-authoritative
// (#467): an authored assembly translation must stay inside the furniture
// envelope [0,width]×[0,depth]×[0,height] on axes X/Y/Z (DimensionsMm is
// [width,height,depth]). Structural rejections use the canonical
// TRANSFORM_INVALID code so clients can surface the allowed range; anything
// beyond the envelope (clearance, interference, relationship limits) belongs
// to machining/preflight, never to the client.
func validateOccurrenceRanges(occurrences []AuthoringOccurrence, dimensionsMm [3]int) []domain.ContractIssue {
	axisBounds := [3]float64{float64(dimensionsMm[0]), float64(dimensionsMm[2]), float64(dimensionsMm[1])}
	axisNames := [3]string{"width", "depth", "height"}
	issues := []domain.ContractIssue{}
	for i, occurrence := range occurrences {
		if occurrence.Transform == nil {
			continue
		}
		for axis, value := range occurrence.Transform.TranslationMm {
			if value < 0 || value > axisBounds[axis] {
				issues = append(issues, domain.ContractIssue{
					Code:     "TRANSFORM_INVALID",
					Message:  fmt.Sprintf("occurrence %s translation on %s (%g mm) is outside the furniture envelope (0–%g mm)", occurrence.ComponentInstanceID, axisNames[axis], value, axisBounds[axis]),
					Severity: domain.IssueSeverityError, EntityID: occurrence.ComponentInstanceID,
					Path:        fmt.Sprintf("furniture.components[%d].transform.translationMm", i),
					Remediation: "Author the position inside the furniture envelope; Granete owns position validity.",
				})
			}
		}
	}
	return issues
}

// pruneRemovedAnchorRelationships is the server's authoritative relationship
// cleanup (#467). Under the full occurrence-snapshot contract the client
// echoes its last-accepted relationship intent verbatim; when the snapshot
// drops an occurrence, relationships anchored on it are stale-by-removal and
// the server removes them, while every other relationship survives exactly
// (same identity, anchors and kind). Anchors on identities that never existed
// are indistinguishable from removals in a stateless resolve, so the server —
// not the client — owns the decision.
func pruneRemovedAnchorRelationships(relationships []AuthoringRelationship, boards []layoutBoard) []AuthoringRelationship {
	if len(relationships) == 0 {
		return relationships
	}
	existing := make(map[string]bool, len(boards))
	for i := range boards {
		existing[boards[i].id] = true
	}
	kept := make([]AuthoringRelationship, 0, len(relationships))
	for _, relationship := range relationships {
		if anchorMissing(relationship.Source, existing) {
			continue
		}
		stale := false
		for _, anchor := range relationship.Targets {
			if anchorMissing(anchor, existing) {
				stale = true
				break
			}
		}
		if stale {
			continue
		}
		kept = append(kept, relationship)
	}
	return kept
}

func anchorMissing(anchor AuthoringRelationshipAnchor, existing map[string]bool) bool {
	return anchor.ComponentInstanceID != "" && !existing[anchor.ComponentInstanceID]
}

// planOccurrences validates the snapshot against the template index and
// builds the deterministic copy plan.
func planOccurrences(plan *authoringPlan, occurrences []AuthoringOccurrence, index *authoringTemplateIndex, issues *[]domain.ContractIssue) {
	seen := map[string]bool{}
	grouped := map[string][]AuthoringOccurrence{}

	for i, occurrence := range occurrences {
		path := fmt.Sprintf("furniture.components[%d]", i)
		if occurrence.ComponentInstanceID == "" {
			*issues = append(*issues, domain.ContractIssue{
				Code: "REQUEST_INVALID", Message: "componentInstanceId is required",
				Severity: domain.IssueSeverityError, Path: path + ".componentInstanceId",
			})
			continue
		}
		if seen[occurrence.ComponentInstanceID] {
			*issues = append(*issues, domain.ContractIssue{
				Code:     "OCCURRENCE_DUPLICATE_ID",
				Message:  fmt.Sprintf("componentInstanceId %s appears more than once", occurrence.ComponentInstanceID),
				Severity: domain.IssueSeverityError, EntityID: occurrence.ComponentInstanceID,
				Path:        path + ".componentInstanceId",
				Remediation: "Every concrete occurrence needs its own componentInstanceId; a shared componentDefinitionId is the reusable part.",
			})
			continue
		}
		seen[occurrence.ComponentInstanceID] = true

		if occurrence.ComponentDefinitionID == "" {
			*issues = append(*issues, domain.ContractIssue{
				Code:     "REQUEST_INVALID",
				Message:  fmt.Sprintf("occurrence %s carries no componentDefinitionId; the snapshot maps occurrences onto the definition's templates by that ID", occurrence.ComponentInstanceID),
				Severity: domain.IssueSeverityError, EntityID: occurrence.ComponentInstanceID,
				Path:        path + ".componentDefinitionId",
				Remediation: "Echo the componentDefinitionId the resolve response returned for this occurrence.",
			})
			continue
		}
		template, ok := index.entries[occurrence.ComponentDefinitionID]
		if !ok {
			*issues = append(*issues, domain.ContractIssue{
				Code:     "OCCURRENCE_UNKNOWN_TEMPLATE",
				Message:  fmt.Sprintf("componentDefinitionId %s is not part of this furniture definition's composition", occurrence.ComponentDefinitionID),
				Severity: domain.IssueSeverityError, EntityID: occurrence.ComponentInstanceID,
				Path:        path + ".componentDefinitionId",
				Remediation: "Occurrences must map onto a component the definition already instantiates; new component classes are not authoring input in v1.",
			})
			continue
		}
		if occurrence.CatalogComponentID != "" && occurrence.CatalogComponentID != template.catalogComponentID {
			*issues = append(*issues, domain.ContractIssue{
				Code:     "CATALOG_REFERENCE_MISSING",
				Message:  fmt.Sprintf("catalogComponentId %s does not match the catalog component behind %s", occurrence.CatalogComponentID, template.defID),
				Severity: domain.IssueSeverityError, EntityID: occurrence.ComponentInstanceID,
				Path: path + ".catalogComponentId",
			})
			continue
		}
		if occurrence.Transform != nil {
			if occurrence.Transform.Frame != "assembly" {
				*issues = append(*issues, domain.ContractIssue{
					Code: "TRANSFORM_INVALID", Message: "occurrence transform frame must be assembly",
					Severity: domain.IssueSeverityError, EntityID: occurrence.ComponentInstanceID,
					Path: path + ".transform.frame",
				})
				continue
			}
			t := occurrence.Transform.TranslationMm
			if math.IsNaN(t[0]) || math.IsInf(t[0], 0) || math.IsNaN(t[1]) || math.IsInf(t[1], 0) || math.IsNaN(t[2]) || math.IsInf(t[2], 0) {
				*issues = append(*issues, domain.ContractIssue{
					Code: "TRANSFORM_INVALID", Message: "translationMm must be three finite millimeters",
					Severity: domain.IssueSeverityError, EntityID: occurrence.ComponentInstanceID,
					Path: path + ".transform.translationMm",
				})
				continue
			}
		}
		grouped[occurrence.ComponentDefinitionID] = append(grouped[occurrence.ComponentDefinitionID], occurrence)
	}

	// Full-snapshot completeness: every structural template of the default
	// expansion must keep at least one occurrence. Movable internals (interno
	// placement, single definition entry) may reach zero — removing every
	// movable internal occurrence is valid authoring, and the normalized
	// echo makes an accidental drop immediately visible. When #384 persisted
	// working copies exist, the stricter #346 tombstone policy takes over.
	for defID, template := range index.entries {
		count := len(grouped[defID])
		if count == 0 {
			if template.movableInternal() {
				continue
			}
			*issues = append(*issues, domain.ContractIssue{
				Code:     "SNAPSHOT_INCOMPLETE",
				Message:  fmt.Sprintf("the snapshot omits every occurrence of %s; a full snapshot must keep at least one or remove them through the template's occurrence count", defID),
				Severity: domain.IssueSeverityError, Path: "furniture.components",
				Remediation: "Echo the full occurrence set of the last resolve and express deletions by dropping that occurrence.",
			})
			continue
		}
		if template.entryCount > 1 {
			// Multiple definition entries may carry different formulas and
			// overrides per copy. Their exact default echo is nevertheless a
			// valid read-only preflight input: leave that template out of the
			// authoring plan so the authoritative default expansion preserves
			// each entry's own semantics. Any changed identity, count or
			// transform still fails closed because v1 cannot map that authored
			// change back onto one specific definition entry.
			if !exactDefaultMultiEntryEcho(grouped[defID], template) {
				*issues = append(*issues, domain.ContractIssue{
					Code:     "OCCURRENCE_COUNT_UNSUPPORTED",
					Message:  fmt.Sprintf("template %s is instantiated by multiple definition entries; only its exact unchanged occurrence snapshot can be preflighted", defID),
					Severity: domain.IssueSeverityError, Path: "furniture.components",
					Remediation: "Echo the exact unchanged occurrences from the last resolve; authoring changes require a template backed by one definition entry.",
				})
			}
			continue
		}
		if count != template.defaultCount && !template.movableInternal() {
			*issues = append(*issues, domain.ContractIssue{
				Code:     "OCCURRENCE_COUNT_UNSUPPORTED",
				Message:  fmt.Sprintf("template %s authors %d occurrences, the definition instantiates %d", defID, count, template.defaultCount),
				Severity: domain.IssueSeverityError, Path: "furniture.components",
				Remediation: "v1 lets authoring change the occurrence count of movable internals (interno placement) backed by a single definition entry; agregados and structural templates keep the definition count.",
			})
			continue
		}
	}

	// Deterministic, order-insensitive copy order per template: un-authored
	// occurrences (by ID) take default pose slots, authored ones (by ID)
	// follow with their own translations.
	for defID, group := range grouped {
		if template := index.entries[defID]; template != nil && template.entryCount > 1 {
			continue
		}
		unauthored := make([]AuthoringOccurrence, 0, len(group))
		authored := make([]AuthoringOccurrence, 0, len(group))
		for _, occurrence := range group {
			if occurrence.Transform != nil {
				authored = append(authored, occurrence)
			} else {
				unauthored = append(unauthored, occurrence)
			}
		}
		sortByID := func(list []AuthoringOccurrence) {
			sort.Slice(list, func(i, j int) bool { return list[i].ComponentInstanceID < list[j].ComponentInstanceID })
		}
		sortByID(unauthored)
		sortByID(authored)

		copies := make([]plannedCopy, 0, len(unauthored)+len(authored))
		for _, occurrence := range unauthored {
			copies = append(copies, plannedCopy{instanceID: occurrence.ComponentInstanceID})
		}
		for _, occurrence := range authored {
			t := occurrence.Transform.TranslationMm
			copies = append(copies, plannedCopy{instanceID: occurrence.ComponentInstanceID, translation: &t})
		}
		plan.templates[defID] = copies
	}
}

func exactDefaultMultiEntryEcho(group []AuthoringOccurrence, template *authoringTemplateInfo) bool {
	if template == nil || len(group) != template.defaultCount || len(template.defaultOccurrenceIDs) != template.defaultCount {
		return false
	}
	seen := make(map[string]struct{}, len(group))
	for _, occurrence := range group {
		if occurrence.Transform != nil {
			return false
		}
		if _, ok := template.defaultOccurrenceIDs[occurrence.ComponentInstanceID]; !ok {
			return false
		}
		seen[occurrence.ComponentInstanceID] = struct{}{}
	}
	return len(seen) == template.defaultCount
}

// effectiveManualPlacement pairs an intent with its resolved host board.
type effectiveManualPlacement struct {
	intent AuthoringManualPlacement
	board  *layoutBoard
}

// isHardwareCompatibleWithHost evaluates data-driven hardware compatibility (#350).
// Compatibility is derived exclusively from explicit structural/capability data:
//   - Hardware.CompatibleRoles matched against the host's canonical optionRole only.
//   - Component.CompatibleHardwareCategories matched against Hardware.Category.
//
// No inference is made from display names, component definition IDs, placement
// strings, hardware IDs, hardware codes, or any other opaque identifier.
func isHardwareCompatibleWithHost(hw domain.Hardware, board *layoutBoard, catalog domain.Catalog) bool {
	// 1. If hardware explicitly declares CompatibleRoles, verify the host's
	// canonical optionRole is among them. Exact normalized equality only — no
	// substring or name matching.
	if len(hw.CompatibleRoles) > 0 {
		matched := false
		for _, role := range hw.CompatibleRoles {
			r := strings.TrimSpace(role)
			if r == "" {
				continue
			}
			if strings.EqualFold(r, board.optionRole) {
				matched = true
				break
			}
		}
		if !matched {
			return false
		}
	}

	// 2. Resolve hardware category from Category or PreviewShape
	hwCategory := strings.ToLower(strings.TrimSpace(hw.Category))
	if hwCategory == "" && hw.PreviewShape != nil {
		shape := strings.ToLower(strings.TrimSpace(*hw.PreviewShape))
		switch shape {
		case "hinge":
			hwCategory = "hinge"
		case "bar-pull", "handle", "knob":
			hwCategory = "handle"
		case "slide":
			hwCategory = "slide"
		default:
			hwCategory = shape
		}
	}

	// 3. If the host component in catalog declares compatible categories and the
	// hardware has a known category, enforce category membership. Hardware without
	// a declared category (hwCategory == "") cannot be evaluated by category alone;
	// if it already satisfied CompatibleRoles (block 1), it passes through here.
	if hwCategory != "" && (board.catalogComponentID != "" || board.defID != "") {
		comp, ok := findComponent(catalog, board.catalogComponentID)
		if !ok {
			comp, ok = findComponent(catalog, board.defID)
		}
		if ok && len(comp.CompatibleHardwareCategories) > 0 {
			for _, cat := range comp.CompatibleHardwareCategories {
				if strings.EqualFold(cat, hwCategory) {
					return true
				}
			}
			return false
		}
	}

	return true
}

func effectiveManualPlacements(boards []layoutBoard, authored []AuthoringManualPlacement, present bool, catalog domain.Catalog) ([]effectiveManualPlacement, []domain.ContractIssue) {
	issues := []domain.ContractIssue{}
	boardIndex := make(map[string]*layoutBoard, len(boards))
	for i := range boards {
		boardIndex[boards[i].id] = &boards[i]
	}

	if !present {
		out := make([]effectiveManualPlacement, 0)
		for i := range boards {
			board := &boards[i]
			for hi, hp := range board.hardware {
				intent := AuthoringManualPlacement{
					HardwarePlacementID:     fmt.Sprintf("%s-hw-%d", board.id, hi),
					CatalogHardwareID:       hp.HardwareID,
					HostComponentInstanceID: board.id,
					AnchorFace:              hp.AnchorFace,
					OffsetMm:                resolveFacePlaneOffsets(board, hp),
				}
				out = append(out, effectiveManualPlacement{intent: intent, board: board})
			}
		}
		return out, issues
	}

	out := make([]effectiveManualPlacement, 0, len(authored))
	seen := map[string]bool{}
	for _, intent := range authored {
		path := fmt.Sprintf("furniture.hardwarePlacements[hardwarePlacementId=%s]", intent.HardwarePlacementID)
		if intent.HardwarePlacementID == "" {
			issues = append(issues, domain.ContractIssue{
				Code: "REQUEST_INVALID", Message: "hardwarePlacementId is required",
				Severity: domain.IssueSeverityError, Path: "furniture.hardwarePlacements",
			})
			continue
		}
		if seen[intent.HardwarePlacementID] {
			issues = append(issues, domain.ContractIssue{
				Code:     "REQUEST_INVALID",
				Message:  fmt.Sprintf("hardwarePlacementId %s appears more than once", intent.HardwarePlacementID),
				Severity: domain.IssueSeverityError, EntityID: intent.HardwarePlacementID, Path: path,
			})
			continue
		}
		seen[intent.HardwarePlacementID] = true

		if intent.PlacementKind == "derived" {
			issues = append(issues, domain.ContractIssue{
				Code:        "HARDWARE_DERIVED_EDIT",
				Message:     fmt.Sprintf("placement %s is derived by engineering rules and does not support manual editing", intent.HardwarePlacementID),
				Severity:    domain.IssueSeverityError,
				EntityID:    intent.HardwarePlacementID,
				Path:        path,
				Remediation: "Only manual hardware placements can be edited directly.",
			})
			continue
		}

		hw, ok := findHardware(catalog, intent.CatalogHardwareID)
		if !ok || !hw.Active {
			issues = append(issues, domain.ContractIssue{
				Code:     "HARDWARE_REFERENCE_INVALID",
				Message:  fmt.Sprintf("catalog hardware %s does not exist or is inactive", intent.CatalogHardwareID),
				Severity: domain.IssueSeverityError, EntityID: intent.HardwarePlacementID, Path: path + ".catalogHardwareId",
				Remediation: "Choose an active hardware definition from the catalog.",
			})
			continue
		}
		board := boardIndex[intent.HostComponentInstanceID]
		if board == nil {
			issues = append(issues, domain.ContractIssue{
				Code:     "HARDWARE_HOST_INVALID",
				Message:  fmt.Sprintf("placement %s hosts on %s which is not part of this snapshot", intent.HardwarePlacementID, intent.HostComponentInstanceID),
				Severity: domain.IssueSeverityError, EntityID: intent.HardwarePlacementID, Path: path + ".hostComponentInstanceId",
				Remediation: "Host the placement on a component instance present in the snapshot.",
			})
			continue
		}

		if !isHardwareCompatibleWithHost(hw, board, catalog) {
			issues = append(issues, domain.ContractIssue{
				Code:        "HARDWARE_INCOMPATIBLE",
				Message:     fmt.Sprintf("hardware definition %s is incompatible with this placement", intent.CatalogHardwareID),
				Severity:    domain.IssueSeverityError,
				EntityID:    intent.HardwarePlacementID,
				Path:        path + ".catalogHardwareId",
				Remediation: "Choose a compatible hardware definition.",
			})
			continue
		}

		if !validHardwareAnchorFace(intent.AnchorFace) {
			issues = append(issues, domain.ContractIssue{
				Code:     "HARDWARE_PLACEMENT_INVALID",
				Message:  fmt.Sprintf("placement %s has unknown anchorFace %s", intent.HardwarePlacementID, intent.AnchorFace),
				Severity: domain.IssueSeverityError, EntityID: intent.HardwarePlacementID, Path: path + ".anchorFace",
			})
			continue
		}
		if intent.OffsetMm[0] < 0 || intent.OffsetMm[0] > board.widthMm ||
			intent.OffsetMm[1] < 0 || intent.OffsetMm[1] > board.lengthMm {
			issues = append(issues, domain.ContractIssue{
				Code:        "HARDWARE_PLACEMENT_INVALID",
				Message:     fmt.Sprintf("placement %s offset [%.1f, %.1f] is outside host board boundaries [%.1f, %.1f]", intent.HardwarePlacementID, intent.OffsetMm[0], intent.OffsetMm[1], board.widthMm, board.lengthMm),
				Severity:    domain.IssueSeverityError,
				EntityID:    intent.HardwarePlacementID,
				Path:        path + ".offsetMm",
				Remediation: "Position the hardware within the dimensions of the host board.",
			})
			continue
		}
		out = append(out, effectiveManualPlacement{intent: intent, board: board})
	}
	return out, issues
}

// validateRelationshipFamilies enforces the closed shape and the single
// exclusivity rule of declared operation families (#874 J2-A): stationCount
// and families are mutually exclusive, familyIds unique, counts >= 2 and
// margins finite nonnegative.
func validateRelationshipFamilies(relationship AuthoringRelationship) []domain.ContractIssue {
	if len(relationship.Families) == 0 {
		return nil
	}
	path := fmt.Sprintf("furniture.relationships[relationshipId=%s].families", relationship.RelationshipID)
	issues := []domain.ContractIssue{}
	add := func(message string) {
		issues = append(issues, domain.ContractIssue{
			Code: "RELATIONSHIP_INVALID", Message: message,
			Severity: domain.IssueSeverityError, EntityID: relationship.RelationshipID, Path: path,
			Remediation: "Declare either a stationCount parameter or families with unique ids and counts >= 2.",
		})
	}
	if _, hasCount := relationship.Parameters["stationCount"]; hasCount {
		add("stationCount and families are mutually exclusive: declare one station pattern per relationship")
	}
	seen := map[string]bool{}
	for _, family := range relationship.Families {
		if strings.TrimSpace(family.FamilyID) == "" {
			add("familyId is required")
		}
		if seen[family.FamilyID] {
			add(fmt.Sprintf("familyId %s appears more than once", family.FamilyID))
		}
		seen[family.FamilyID] = true
		if family.Count < 2 {
			add(fmt.Sprintf("family %s count must be an integer >= 2", family.FamilyID))
		}
		if math.IsNaN(family.StartMarginMm) || math.IsInf(family.StartMarginMm, 0) || family.StartMarginMm < 0 ||
			math.IsNaN(family.EndMarginMm) || math.IsInf(family.EndMarginMm, 0) || family.EndMarginMm < 0 {
			add(fmt.Sprintf("family %s margins must be finite and nonnegative", family.FamilyID))
		}
	}
	return issues
}

// validateRelationships checks anchors against the effective occurrence set
// (structural: orphaned anchors reject the request — #477 scenario 7).
func validateRelationships(relationships []AuthoringRelationship, boards []layoutBoard) []domain.ContractIssue {
	issues := []domain.ContractIssue{}
	ids := make(map[string]bool, len(boards))
	for i := range boards {
		ids[boards[i].id] = true
	}
	seen := map[string]bool{}
	for _, relationship := range relationships {
		path := fmt.Sprintf("furniture.relationships[relationshipId=%s]", relationship.RelationshipID)
		if relationship.RelationshipID == "" {
			issues = append(issues, domain.ContractIssue{
				Code: "REQUEST_INVALID", Message: "relationshipId is required",
				Severity: domain.IssueSeverityError, Path: "furniture.relationships",
			})
			continue
		}
		if seen[relationship.RelationshipID] {
			issues = append(issues, domain.ContractIssue{
				Code:     "REQUEST_INVALID",
				Message:  fmt.Sprintf("relationshipId %s appears more than once", relationship.RelationshipID),
				Severity: domain.IssueSeverityError, EntityID: relationship.RelationshipID, Path: path,
			})
			continue
		}
		seen[relationship.RelationshipID] = true

		if relationship.Kind == "" {
			issues = append(issues, domain.ContractIssue{
				Code: "RELATIONSHIP_INVALID", Message: fmt.Sprintf("relationship %s has no kind", relationship.RelationshipID),
				Severity: domain.IssueSeverityError, EntityID: relationship.RelationshipID, Path: path + ".kind",
			})
			continue
		}
		issues = append(issues, validateRelationshipFamilies(relationship)...)
		issues = append(issues, validateRelationshipRecipes(relationship)...)
		if !ids[relationship.Source.ComponentInstanceID] {
			issues = append(issues, domain.ContractIssue{
				Code:     "RELATIONSHIP_ORPHANED",
				Message:  fmt.Sprintf("anchor references componentInstanceId %s that is not part of this snapshot", relationship.Source.ComponentInstanceID),
				Severity: domain.IssueSeverityError, EntityID: relationship.RelationshipID, Path: path,
				Remediation: "Anchor the relationship to a component instance present in the snapshot.",
			})
			continue
		}
		if len(relationship.Targets) == 0 {
			issues = append(issues, domain.ContractIssue{
				Code:     "RELATIONSHIP_INVALID",
				Message:  fmt.Sprintf("relationship %s has no target anchors", relationship.RelationshipID),
				Severity: domain.IssueSeverityError, EntityID: relationship.RelationshipID, Path: path + ".targets",
			})
			continue
		}
		parameterKeys := make([]string, 0, len(relationship.Parameters))
		for key := range relationship.Parameters {
			parameterKeys = append(parameterKeys, key)
		}
		sort.Strings(parameterKeys)
		for _, key := range parameterKeys {
			value := relationship.Parameters[key]
			valid := false
			switch typed := value.(type) {
			case string, bool:
				valid = true
			case float64:
				valid = !math.IsNaN(typed) && !math.IsInf(typed, 0)
			}
			if !valid {
				issues = append(issues, domain.ContractIssue{
					Code: "RELATIONSHIP_INVALID", Message: fmt.Sprintf("relationship parameter %s must be a finite scalar", key),
					Severity: domain.IssueSeverityError, EntityID: relationship.RelationshipID, Path: path + ".parameters." + key,
				})
			}
		}
		for _, anchor := range relationship.Targets {
			// Every target must resolve: accepting a relationship because at
			// least one target exists would silently drop the invalid rest.
			if !ids[anchor.ComponentInstanceID] {
				issues = append(issues, domain.ContractIssue{
					Code:     "RELATIONSHIP_ORPHANED",
					Message:  fmt.Sprintf("anchor references componentInstanceId %s that is not part of this snapshot", anchor.ComponentInstanceID),
					Severity: domain.IssueSeverityError, EntityID: relationship.RelationshipID, Path: path,
					Remediation: "Anchor the relationship to component instances present in the snapshot.",
				})
			}
		}
	}
	return issues
}

func validHardwareAnchorFace(face string) bool {
	switch face {
	case "front", "back", "left", "right", "top", "bottom":
		return true
	}
	return false
}

// resolveFacePlaneOffsets resolves a definition placement's face-plane
// offsets (mm or formula) against its board environment — the numeric echo
// the normalized snapshot carries.
//
// #1453 F2 (review P2): this is the RAW authored intent echo (formula
// evaluated, no panel-ref base, no hwAnchor shift) — deliberately different
// from LayoutHardware.OffsetMm, which carries the EFFECTIVE mount point the
// drilling origin consumes. Same field name, two documented meanings: the
// echo round-trips what the author wrote; the layout row is what the host
// and CNC act on.
func resolveFacePlaneOffsets(board *layoutBoard, hp domain.HardwarePlacement) [2]float64 {
	boardEnv := formulaDims{
		W: int(math.Round(board.widthMm)), H: int(math.Round(board.lengthMm)), D: int(math.Round(board.lengthMm)),
		PW: int(math.Round(board.widthMm)), PH: int(math.Round(board.lengthMm)), PD: int(math.Round(board.lengthMm)),
		T: int(math.Round(board.thicknessMm)), HW: int(math.Round(defaultHardwareSizeMm)),
	}
	xMm := hp.RelativePosition.XMm
	if hp.RelativePosition.XFormula != "" {
		if v, err := evaluatePartFormula(hp.RelativePosition.XFormula, boardEnv); err == nil {
			xMm = float64(v)
		}
	}
	yMm := hp.RelativePosition.YMm
	if hp.RelativePosition.YFormula != "" {
		if v, err := evaluatePartFormula(hp.RelativePosition.YFormula, boardEnv); err == nil {
			yMm = float64(v)
		}
	}
	return [2]float64{xMm, yMm}
}

// buildNormalizedIntent echoes the complete effective authoring state with
// server-filled identity fields and transport-rounded millimeters.
func buildNormalizedIntent(input AuthoringResolveInput, layout FurnitureLayout, boards []layoutBoard, placements []effectiveManualPlacement) NormalizedAuthoringIntent {
	parameters := make(map[string]any, len(input.EvaluatedParameters))
	for name, value := range input.EvaluatedParameters {
		parameters[name] = value
	}
	for index, name := range []string{"widthMm", "heightMm", "depthMm"} {
		if _, declared := parameters[name]; declared {
			parameters[name] = layout.DimensionsMm[index]
		}
	}
	choices := map[string]string{}
	for role, material := range input.OptionChoices {
		choices[role] = material
	}

	components := make([]NormalizedAuthoringComponent, 0, len(boards))
	authoredByID := map[string]*[3]float64{}
	if plan := input.Occurrences; plan != nil {
		for _, occurrence := range plan {
			if occurrence.Transform != nil {
				t := occurrence.Transform.TranslationMm
				authoredByID[occurrence.ComponentInstanceID] = &t
			}
		}
	}
	for i := range boards {
		board := &boards[i]
		component := NormalizedAuthoringComponent{
			ComponentInstanceID:   board.id,
			ComponentDefinitionID: board.defID,
			CatalogComponentID:    board.catalogComponentID,
			Role:                  board.optionRole,
		}
		if t, ok := authoredByID[board.id]; ok {
			rounded := &AuthoringOccurrenceTransform{Frame: "assembly"}
			rounded.TranslationMm = [3]float64{
				roundToPrecision(t[0], input.PrecisionMm),
				roundToPrecision(t[1], input.PrecisionMm),
				roundToPrecision(t[2], input.PrecisionMm),
			}
			component.Transform = rounded
		}
		components = append(components, component)
	}

	relationships := make([]AuthoringRelationship, 0, len(input.Relationships))
	relationships = append(relationships, input.Relationships...)

	hardware := make([]AuthoringManualPlacement, 0, len(placements))
	for _, p := range placements {
		intent := p.intent
		intent.OffsetMm = [2]float64{
			roundToPrecision(intent.OffsetMm[0], input.PrecisionMm),
			roundToPrecision(intent.OffsetMm[1], input.PrecisionMm),
		}
		hardware = append(hardware, intent)
	}

	return NormalizedAuthoringIntent{
		Parameters:         parameters,
		MaterialChoices:    choices,
		Components:         components,
		Relationships:      relationships,
		HardwarePlacements: hardware,
	}
}

func roundToPrecision(value, precisionMm float64) float64 {
	if precisionMm <= 0 || math.IsNaN(precisionMm) {
		return value
	}
	// precisionMm is a STEP, not a number of decimal places. This handles
	// non-decimal steps such as 0.25 correctly. The final normalization only
	// removes binary floating-point residue from JSON-visible values.
	snapped := math.Round(value/precisionMm) * precisionMm
	return math.Round(snapped*1e9) / 1e9
}

func validationStatusFor(issues []domain.ContractIssue) string {
	for _, issue := range issues {
		if issue.Severity == domain.IssueSeverityError {
			return AuthoringValidationBlocked
		}
	}
	return AuthoringValidationClear
}
