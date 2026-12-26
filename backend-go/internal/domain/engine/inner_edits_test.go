package engine

import (
	"encoding/json"
	"errors"
	"math"
	"os"
	"reflect"
	"sort"
	"strings"
	"testing"

	"github.com/tiagofur/muebles-backend/internal/domain"
)

// #1863 — the edits made inside a furniture reach its cut list, its hardware
// and its machining; an impossible edit is refused by name.

func at(x, y, z *float64) *[3]*float64 { return &[3]*float64{x, y, z} }

func mm(value float64) *float64 { return &value }

func shelfEdits(occurrences ...domain.DesignInnerOccurrence) *domain.DesignInnerEdits {
	if occurrences == nil {
		occurrences = []domain.DesignInnerOccurrence{}
	}
	return &domain.DesignInnerEdits{Components: map[string][]domain.DesignInnerOccurrence{"mod-comp-shelf": occurrences}}
}

const (
	defaultShelf = "mod-comp-shelf-copy-0"
	doorHinge    = "mod-comp-door-copy-0-hw-0"
)

// editedCabinet is the authoring cabinet as a releasable, priceable unit:
// supports bought per shelf (#1394) and a handle placed on the shelf itself.
func editedCabinet(t *testing.T) (domain.DesignRevisionItem, domain.Catalog) {
	t.Helper()
	module, catalog := cabinetWithShelfCountBinding(t)
	module.BaseMode = "none"
	// shelf-support is an authoring-only relationship: it never releases.
	module.ParameterDefinitions[0].Binding.Relationship = nil
	module.Components[0].Overrides = &domain.ComponentInstanceOverrides{HardwarePlacements: []domain.HardwarePlacement{
		{HardwareID: "hw-handle", AnchorFace: "front", RelativePosition: domain.HardwareRelPosition{XMm: 50, YMm: 60}},
	}}
	module.HardwareLines = []domain.HardwareLine{{ID: "pins", HardwareID: "hw-dowel", Quantity: 4, ComponentID: "comp-shelf"}}
	catalog.Modules = []domain.Module{module}
	catalog.Materials = []domain.MaterialBoard{
		{ID: "mat", Code: "MAT", Name: "Tablero", WidthMm: 1830, LengthMm: 2440, ThicknessMm: 18, CostPerM2: 100, BoardPrice: 100, Active: true},
		{ID: "mat-back", Code: "MAT-15", Name: "Fondo", WidthMm: 1830, LengthMm: 2440, ThicknessMm: 15, CostPerM2: 100, BoardPrice: 100, Active: true},
	}
	for i := range catalog.Hardware {
		catalog.Hardware[i].CostPerUnit = 10
	}
	for _, role := range []string{"LATERAL", "INTERIOR", "FONDO", "FRENTE"} {
		catalog.OptionGroups = append(catalog.OptionGroups, domain.OptionGroup{ID: role, Code: role, Name: role, Kind: "board", Required: true, OptionIDs: []string{"mat", "mat-back"}})
	}
	return domain.DesignRevisionItem{
		FurnitureInstanceID: "unit-1", FurnitureDefinitionID: module.ID,
		Parameters:      map[string]any{"widthMm": 600.0, "heightMm": 720.0, "depthMm": 560.0, "shelfCount": 1.0},
		MaterialChoices: map[string]string{"LATERAL": "mat", "INTERIOR": "mat", "FONDO": "mat-back", "FRENTE": "mat"},
	}, catalog
}

func releaseEdited(t *testing.T, item domain.DesignRevisionItem, catalog domain.Catalog) (*ResolvedReleaseUnit, *ReleaseRoutingProgram) {
	t.Helper()
	return releaseEditedWith(t, item, catalog, nil)
}

func releaseEditedWith(t *testing.T, item domain.DesignRevisionItem, catalog domain.Catalog, server *ReleaseServerInputs) (*ResolvedReleaseUnit, *ReleaseRoutingProgram) {
	t.Helper()
	unit, err := resolveReleaseUnit(item, catalog, nil, nil, nil)
	if err != nil {
		t.Fatalf("resolve release unit: %v", err)
	}
	program, _, err := DeriveReleaseRoutingProgram([]domain.DesignRevisionItem{item}, []ResolvedReleaseUnit{*unit}, catalog, server, nil)
	if err != nil {
		t.Fatalf("derive routing: %v", err)
	}
	if err := ValidateReleaseRoutingProgram(program, []ResolvedReleaseUnit{*unit}); err != nil {
		t.Fatalf("routing does not cover the cut list: %v", err)
	}
	return unit, program
}

// shelfScrews is the org's recipe that drills both sides at each fixed shelf.
func shelfScrews() *ReleaseServerInputs {
	recipe := func(component, side string, authored ContactOperationRecipe) ResolvedSideRecipe {
		return ResolvedSideRecipe{CatalogComponentID: component, Side: side, RecipeID: authored.RecipeID, RecipeRevision: authored.RecipeRevision,
			TechnicalProfileID: authored.TechnicalProfileID, TechnicalProfileRevision: authored.TechnicalProfileRevision, Rules: authored.Rules}
	}
	recipes := j2ShelfRelationship().Recipes
	return &ReleaseServerInputs{SideRecipes: []ResolvedSideRecipe{recipe("comp-side", "front", recipes[1]), recipe("comp-side-r", "back", recipes[0])}}
}

func shelvesCut(unit *ResolvedReleaseUnit) []string {
	ids := []string{}
	for _, part := range unit.BOM.BoardParts {
		if strings.HasPrefix(part.ID, "mod-comp-shelf-") || strings.HasPrefix(part.ID, "ci-") {
			ids = append(ids, part.ID)
		}
	}
	return ids
}

func hardwareDemand(unit *ResolvedReleaseUnit) map[string]float64 {
	demand := map[string]float64{}
	for _, line := range unit.BOM.HardwareLines {
		demand[line.HardwareID] += line.Quantity
	}
	return demand
}

func drilling(program *ReleaseRoutingProgram) map[string][]ReleaseRoutingOperation {
	operations := map[string][]ReleaseRoutingOperation{}
	for _, part := range program.Units[0].Parts {
		operations[part.PartID] = part.Operations
	}
	return operations
}

func TestInnerEdits_MovedShelfIsDrilledWhereItWasMoved(t *testing.T) {
	item, catalog := editedCabinet(t)
	joints := fixedShelfBindingDefinition()
	joints.Binding.Relationship.Targets[0].Face, joints.Binding.Relationship.Targets[1].Face = "front", "back"
	catalog.Modules[0].ParameterDefinitions = []domain.FurnitureParameterDefinition{joints}
	delete(item.Parameters, "shelfCount")
	item.Parameters["fixedShelfJoints"] = 3.0
	plain, plainProgram := releaseEditedWith(t, item, catalog, shelfScrews())
	item.InnerEdits = shelfEdits(domain.DesignInnerOccurrence{ComponentInstanceID: defaultShelf, PositionMm: at(nil, nil, mm(520))})
	moved, movedProgram := releaseEditedWith(t, item, catalog, shelfScrews())

	if !reflect.DeepEqual(plain.BOM, moved.BOM) {
		t.Fatalf("moving never changes what is cut or bought:\n%+v\n%+v", plain.BOM, moved.BOM)
	}
	before, after := drilling(plainProgram), drilling(movedProgram)
	if len(before["st-comp-side-copy-0"]) == 0 || reflect.DeepEqual(before["st-comp-side-copy-0"], after["st-comp-side-copy-0"]) {
		t.Fatalf("the side must be drilled at the edited height: %+v", after["st-comp-side-copy-0"])
	}
	for i, operation := range before["st-comp-side-copy-0"] {
		for j, hole := range operation.Holes {
			edited := after["st-comp-side-copy-0"][i].Holes[j]
			if math.Abs(math.Abs(edited.XMm-hole.XMm)+math.Abs(edited.YMm-hole.YMm)-370) > 0.01 {
				t.Fatalf("150 → 520 moves every hole 370 mm: %+v → %+v", hole, edited)
			}
		}
	}
	if !reflect.DeepEqual(before["mod-comp-door-copy-0"], after["mod-comp-door-copy-0"]) {
		t.Fatal("the untouched door keeps its drilling")
	}
	if plainProgram.Units[0].MachiningFingerprint == movedProgram.Units[0].MachiningFingerprint {
		t.Fatal("another drilling is another machining fingerprint")
	}
}

func TestInnerEdits_AddedAndRemovedShelvesReachCutListAndHardware(t *testing.T) {
	item, catalog := editedCabinet(t)
	plain, _ := releaseEdited(t, item, catalog)
	base := hardwareDemand(plain)

	item.Parameters["shelfCount"] = 2.0
	item.InnerEdits = shelfEdits(
		domain.DesignInnerOccurrence{ComponentInstanceID: defaultShelf, PositionMm: at(nil, nil, mm(200))},
		domain.DesignInnerOccurrence{ComponentInstanceID: "ci-new", PositionMm: at(nil, nil, mm(460))})
	two, program := releaseEdited(t, item, catalog)
	if got := shelvesCut(two); !reflect.DeepEqual(got, []string{defaultShelf, "ci-new"}) {
		t.Fatalf("both shelves are cut: %v", got)
	}
	if _, routed := drilling(program)["ci-new"]; !routed {
		t.Fatal("the added shelf has its own routing record")
	}
	demand := hardwareDemand(two)
	if demand["hw-dowel"] != 2*base["hw-dowel"] || demand["hw-handle"] != base["hw-handle"]+1 || demand["hw-hinge"] != base["hw-hinge"] {
		t.Fatalf("hardware of the added shelf: base=%v got=%v", base, demand)
	}

	item.Parameters["shelfCount"] = 0.0
	item.InnerEdits = shelfEdits()
	none, _ := releaseEdited(t, item, catalog)
	if len(shelvesCut(none)) != 0 || hardwareDemand(none)["hw-dowel"] != 0 {
		t.Fatalf("no shelf, no pins: %+v", hardwareDemand(none))
	}
}

// Without a quantity parameter the edited set IS the count, and removing the
// only part of a material never turns its choice into a surplus one.
func TestInnerEdits_CountWithoutAParameterIsTheEditedSet(t *testing.T) {
	item, catalog := editedCabinet(t)
	catalog.Modules[0].ParameterDefinitions = nil
	delete(item.Parameters, "shelfCount")
	for i := range catalog.Components {
		if catalog.Components[i].ID == "comp-shelf" {
			catalog.Components[i].OptionRoles = []string{"REPISA"}
		}
	}
	catalog.OptionGroups = append(catalog.OptionGroups, domain.OptionGroup{ID: "REPISA", Code: "REPISA", Name: "Repisa", Kind: "board", Required: true, OptionIDs: []string{"mat"}})
	item.MaterialChoices["REPISA"] = "mat"
	plain, _ := releaseEdited(t, item, catalog)
	base := hardwareDemand(plain)

	item.InnerEdits = shelfEdits()
	none, _ := releaseEdited(t, item, catalog)
	if len(shelvesCut(none)) != 0 || hardwareDemand(none)["hw-dowel"] != 0 || hardwareDemand(none)["hw-handle"] != base["hw-handle"]-1 {
		t.Fatalf("removed shelf still demanded: %v", hardwareDemand(none))
	}

	item.InnerEdits = shelfEdits(domain.DesignInnerOccurrence{ComponentInstanceID: defaultShelf},
		domain.DesignInnerOccurrence{ComponentInstanceID: "ci-1", PositionMm: at(nil, nil, mm(400))},
		domain.DesignInnerOccurrence{ComponentInstanceID: "ci-2", PositionMm: at(nil, nil, mm(560))})
	three, _ := releaseEdited(t, item, catalog)
	if len(shelvesCut(three)) != 3 || hardwareDemand(three)["hw-dowel"] != 3*base["hw-dowel"] || hardwareDemand(three)["hw-handle"] != base["hw-handle"]+2 {
		t.Fatalf("added shelves not demanded: %v %v", shelvesCut(three), hardwareDemand(three))
	}
}

func TestInnerEdits_SwappedHardwareIsBoughtInsteadOfTheDefault(t *testing.T) {
	item, catalog := editedCabinet(t)
	plain, plainProgram := releaseEdited(t, item, catalog)
	item.InnerEdits = &domain.DesignInnerEdits{Hardware: map[string]domain.DesignInnerHardwareChange{
		doorHinge: {CatalogHardwareID: "hw-hinge-b", OffsetMm: &[2]float64{298, 140}},
	}}
	swapped, program := releaseEdited(t, item, catalog)
	before, after := hardwareDemand(plain), hardwareDemand(swapped)
	if before["hw-hinge"] != 1 || after["hw-hinge"] != 0 || after["hw-hinge-b"] != 1 {
		t.Fatalf("before=%v after=%v", before, after)
	}
	if reflect.DeepEqual(drilling(plainProgram)["mod-comp-door-copy-0"], drilling(program)["mod-comp-door-copy-0"]) {
		t.Fatal("the door keeps the drilling of the replaced hinge")
	}
}

func TestInnerEdits_ImpossibleEditsAreRefusedByName(t *testing.T) {
	cases := []struct {
		name, code string
		edits      *domain.DesignInnerEdits
		mutate     func(*domain.Catalog)
	}{
		{"component gone", "OCCURRENCE_UNKNOWN_TEMPLATE",
			&domain.DesignInnerEdits{Components: map[string][]domain.DesignInnerOccurrence{"mod-gone": {}}}, nil},
		{"hardware gone from a present piece", "HARDWARE_PLACEMENT_INVALID",
			&domain.DesignInnerEdits{Hardware: map[string]domain.DesignInnerHardwareChange{"mod-comp-door-copy-0-hw-9": {CatalogHardwareID: "hw-handle"}}}, nil},
		{"retired hardware", "HARDWARE_REFERENCE_INVALID",
			&domain.DesignInnerEdits{Hardware: map[string]domain.DesignInnerHardwareChange{doorHinge: {CatalogHardwareID: "hw-hinge-b"}}},
			func(catalog *domain.Catalog) { catalog.Hardware[2].Active = false }},
		{"outside the furniture", "TRANSFORM_INVALID",
			shelfEdits(domain.DesignInnerOccurrence{ComponentInstanceID: defaultShelf, PositionMm: at(nil, nil, mm(5000))}), nil},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			item, catalog := editedCabinet(t)
			if tc.mutate != nil {
				tc.mutate(&catalog)
			}
			item.InnerEdits = tc.edits
			unit, err := resolveReleaseUnit(item, catalog, nil, nil, nil)
			if err == nil {
				_, _, err = DeriveReleaseRoutingProgram([]domain.DesignRevisionItem{item}, []ResolvedReleaseUnit{*unit}, catalog, nil, nil)
			}
			var refused *InnerEditError
			if !errors.As(err, &refused) || refused.Code != tc.code || refused.Message == "" {
				t.Fatalf("want %s, got %v", tc.code, err)
			}
		})
	}
}

func TestInnerEdits_PriceFollowsPartsAndHardwareNotPosition(t *testing.T) {
	item, catalog := editedCabinet(t)
	price := func(shelves float64, edits *domain.DesignInnerEdits) float64 {
		t.Helper()
		total, err := CalcProjectBreakdown(domain.Project{MarginFactor: 1, Items: []domain.ProjectItem{{
			ID: "line", ModuleID: item.FurnitureDefinitionID, Quantity: 1, OptionChoices: item.MaterialChoices,
			CustomDims: &domain.ItemCustomDims{WidthMm: 600, HeightMm: 720, DepthMm: 560}, DimsAuthoritative: true, InnerEdits: edits,
			Parameters: map[string]any{"shelfCount": shelves},
		}}}, catalog)
		if err != nil {
			t.Fatal(err)
		}
		return total.SalePrice
	}
	plain := price(1, nil)
	moved := price(1, shelfEdits(domain.DesignInnerOccurrence{ComponentInstanceID: defaultShelf, PositionMm: at(nil, nil, mm(520))}))
	if moved != plain {
		t.Fatalf("moving is free: plain=%v moved=%v", plain, moved)
	}
	// The added shelf comes with its quantity and is charged once (#1884).
	added := price(2, shelfEdits(domain.DesignInnerOccurrence{ComponentInstanceID: defaultShelf},
		domain.DesignInnerOccurrence{ComponentInstanceID: "ci-1", PositionMm: at(nil, nil, mm(400))}))
	// One 564 × 542 shelf, four pins and one handle at 10 each.
	if want := plain + 0.564*0.542*100 + 50; math.Abs(added-want) > 0.02 {
		t.Fatalf("added shelf: plain=%v added=%v want=%v", plain, added, want)
	}
}

func TestInnerEditsEffect_OnlyCountsWhatIsSold(t *testing.T) {
	item, catalog := editedCabinet(t)
	catalog.Modules[0].ParameterDefinitions = nil
	delete(item.Parameters, "shelfCount")
	item.InnerEdits = shelfEdits(domain.DesignInnerOccurrence{ComponentInstanceID: defaultShelf, PositionMm: at(nil, nil, mm(520))})
	effect, err := InnerEditsEffect(item, catalog)
	if err != nil || len(effect.Parts) != 0 || len(effect.Hardware) != 0 {
		t.Fatalf("a move sells nothing: %+v %v", effect, err)
	}
	item.InnerEdits = shelfEdits()
	item.InnerEdits.Hardware = map[string]domain.DesignInnerHardwareChange{
		doorHinge: {CatalogHardwareID: "hw-hinge-b"}, "mod-comp-door-copy-0-hw-1": {CatalogHardwareID: "hw-handle"},
	}
	effect, err = InnerEditsEffect(item, catalog)
	if err != nil || !reflect.DeepEqual(effect.Parts, map[string]int{"mod-comp-shelf": -1}) ||
		!reflect.DeepEqual(effect.Hardware, map[string]string{doorHinge: "hw-hinge-b"}) {
		t.Fatalf("effect=%+v err=%v", effect, err)
	}
}

// The plugin shows the furniture and the backend manufactures it: both compose
// the same edits into the same pieces. Regenerate with UPDATE_INNER_EDITS_GOLDEN=1.
func TestInnerEdits_ComposeParityFixture(t *testing.T) {
	type board struct {
		ID, Definition string
		TranslationMm  [3]float64
	}
	type piece struct {
		ID, Definition string
		TranslationMm  *[3]float64
	}
	type hardware struct {
		ID, Host, Hardware string
		OffsetMm           [2]float64
	}
	type scenario struct {
		Name          string
		QuantityBound bool
		Boards        []board
		Hardware      []hardware
		Edits         *domain.DesignInnerEdits
		Pieces        []piece
		Placed        []hardware
	}
	cases := []struct {
		name  string
		count float64 // 0 = no quantity parameter
		edits *domain.DesignInnerEdits
	}{
		{"moved", 1, shelfEdits(domain.DesignInnerOccurrence{ComponentInstanceID: defaultShelf, PositionMm: at(nil, nil, mm(520))})},
		{"added", 0, shelfEdits(domain.DesignInnerOccurrence{ComponentInstanceID: defaultShelf, PositionMm: at(nil, nil, mm(150))},
			domain.DesignInnerOccurrence{ComponentInstanceID: "ci-new", PositionMm: at(nil, mm(30), mm(460))})},
		{"removed", 0, shelfEdits()},
		{"parameter grew", 3, shelfEdits(domain.DesignInnerOccurrence{ComponentInstanceID: "ci-new", PositionMm: at(nil, nil, mm(460))})},
		{"parameter shrank", 1, shelfEdits(domain.DesignInnerOccurrence{ComponentInstanceID: "ci-a", PositionMm: at(nil, nil, mm(300))},
			domain.DesignInnerOccurrence{ComponentInstanceID: "ci-b"}, domain.DesignInnerOccurrence{ComponentInstanceID: "ci-c", PositionMm: at(nil, nil, mm(500))})},
		{"hardware edited", 1, &domain.DesignInnerEdits{Hardware: map[string]domain.DesignInnerHardwareChange{
			doorHinge: {CatalogHardwareID: "hw-hinge-b", OffsetMm: &[2]float64{298, 140}}}}},
	}
	place := func(intents []AuthoringManualPlacement) []hardware {
		out := make([]hardware, 0, len(intents))
		for _, intent := range intents {
			out = append(out, hardware{intent.HardwarePlacementID, intent.HostComponentInstanceID, intent.CatalogHardwareID, intent.OffsetMm})
		}
		sort.Slice(out, func(i, j int) bool { return out[i].ID < out[j].ID })
		return out
	}
	scenarios := []scenario{}
	for _, tc := range cases {
		_, catalog := editedCabinet(t)
		if tc.count == 0 {
			catalog.Modules[0].ParameterDefinitions = nil
		}
		input := AuthoringResolveInput{Module: catalog.Modules[0], Catalog: catalog, EvaluatedParameters: map[string]any{"shelfCount": tc.count}}
		composed, err := composeInnerEdits(input, tc.edits)
		if err != nil {
			t.Fatalf("%s: %v", tc.name, err)
		}
		input.Module = ApplyEvaluatedComponentBindings(input.Module, input.EvaluatedParameters)
		_, boards, err := resolveDefaultTemplates(input)
		if err != nil {
			t.Fatal(err)
		}
		out := scenario{Name: tc.name, QuantityBound: tc.count > 0, Edits: tc.edits, Placed: place(composed.placements)}
		for _, b := range boards {
			out.Boards = append(out.Boards, board{b.id, b.defID, [3]float64{b.x, b.y, b.z}})
		}
		defaults, _ := effectiveManualPlacements(boards, nil, false, catalog)
		intents := []AuthoringManualPlacement{}
		for _, placement := range defaults {
			intents = append(intents, placement.intent)
		}
		out.Hardware = place(intents)
		for _, occurrence := range composed.occurrences {
			entry := piece{ID: occurrence.ComponentInstanceID, Definition: occurrence.ComponentDefinitionID}
			if occurrence.Transform != nil {
				entry.TranslationMm = &occurrence.Transform.TranslationMm
			}
			out.Pieces = append(out.Pieces, entry)
		}
		sort.Slice(out.Pieces, func(i, j int) bool { return out.Pieces[i].ID < out.Pieces[j].ID })
		scenarios = append(scenarios, out)
	}
	got, err := json.MarshalIndent(map[string]any{
		"comment":   "#1863: ediciones internas de un mueble. Generado por Go (inner_edits_test.go); lo verifica el plugin (furniture_authoring_test.rb).",
		"scenarios": scenarios,
	}, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	const path = "../../../../contracts/designInnerEdits.contract.json"
	if os.Getenv("UPDATE_INNER_EDITS_GOLDEN") == "1" {
		if err := os.WriteFile(path, append(got, '\n'), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	want, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if string(want) != string(got)+"\n" {
		t.Fatalf("%s is stale; regenerate it with UPDATE_INNER_EDITS_GOLDEN=1 and run the plugin suite", path)
	}
}
