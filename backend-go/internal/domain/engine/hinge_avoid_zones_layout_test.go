package engine

// #1714 — the count-rule hinges avoid the shelves and interior drawers
// behind their door, on the FINAL layout (the same positions the plugin
// intents and the machining derive from). The purchase never changes.

import (
	"strings"
	"testing"

	"github.com/tiagofur/muebles-backend/internal/domain"
)

var avoidChoices = map[string]string{"INTERIOR": "mat-1", "FRENTES": "mat-1", domain.HingeDemandRole: "hw-standard"}

// withFixedShelf adds a fixed interior shelf (bottom face at zFormula) to the
// 2100 pattern-door catalog: door 2094 at z=2, nominal hinges
// 90 / 568.5 / 1047 / 1525.5 / 2004.
func withFixedShelf(mod domain.Module, catalog domain.Catalog, zFormula string) (domain.Module, domain.Catalog) {
	catalog.Components = append(catalog.Components, domain.Component{
		ID: "comp-shelf", Code: "ENT", Name: "Entrepaño",
		GeometryKind: "rectangular_board", ThicknessMm: 18,
		Placement: domain.PlacementInterno, OptionRoles: []string{"INTERIOR"},
		WidthFormula: "PW - 36", LengthFormula: "PD - 20", Active: true,
	})
	structures := append([]domain.Structure(nil), catalog.Structures...)
	for i := range structures {
		structures[i].Components = append(append([]domain.ComponentInstance(nil), structures[i].Components...), domain.ComponentInstance{
			ComponentID: "comp-shelf", Quantity: 1,
			Overrides: &domain.ComponentInstanceOverrides{ZFormula: zFormula},
		})
	}
	catalog.Structures = structures
	return mod, catalog
}

// withInteriorDrawer adds a drawer-family agregado (DrawerSystem) behind the
// door: a bottom at the unit's z (400) and a board 180 above, so the box
// spans 400..598 in the furniture — one obstacle (the union), not two thin
// ones. TS twin: hingeCountRule.test.ts withInteriorDrawer (same numbers).
func withInteriorDrawer(mod domain.Module, catalog domain.Catalog) (domain.Module, domain.Catalog) {
	catalog.Components = append(catalog.Components, domain.Component{
		ID: "comp-drawer-board", Code: "CAJ-INT", Name: "Fondo cajón interno",
		GeometryKind: "rectangular_board", ThicknessMm: 18,
		Placement: domain.PlacementInterno, OptionRoles: []string{"INTERIOR"},
		WidthFormula: "PW - 36", LengthFormula: "PD - 50", Active: true,
	})
	catalog.Agregados = append(append([]domain.Agregado(nil), catalog.Agregados...), domain.Agregado{
		ID: "agr-cajon-int", Code: "AGR-CAJ-INT", Name: "Cajón interno", Active: true,
		DrawerSystem: &domain.AgregadoDrawerSystem{Brand: "Blum", Line: "TANDEMBOX"},
		Components: []domain.ComponentInstance{
			{ComponentID: "comp-drawer-board", Quantity: 1, Overrides: &domain.ComponentInstanceOverrides{ZFormula: "0"}},
			{ComponentID: "comp-drawer-board", Quantity: 1, Overrides: &domain.ComponentInstanceOverrides{ZFormula: "180"}},
		},
	})
	mod.Agregados = append(append([]domain.ModuleAgregadoInstance(nil), mod.Agregados...), domain.ModuleAgregadoInstance{
		ID: "inst-cajon", AgregadoID: "agr-cajon-int", Quantity: 1,
		Dimensions: &domain.AgregadoDimensions{HeightFormula: "200"},
		Position:   &domain.AgregadoPosition{ZFormula: "400"},
	})
	for i := range catalog.Modules {
		if catalog.Modules[i].ID == mod.ID {
			catalog.Modules[i] = mod
		}
	}
	return mod, catalog
}

func resolveAvoid(t *testing.T, mod domain.Module, catalog domain.Catalog, fronts []OpeningResolvedFront) *AuthoringResolveResult {
	t.Helper()
	res, err := ResolveAuthoringLayout(AuthoringResolveInput{
		Module: mod, Catalog: catalog, OptionChoices: avoidChoices, Fronts: fronts,
		Dims: &LayoutDims{WidthMm: 600, HeightMm: 2100, DepthMm: 560},
	})
	if err != nil {
		t.Fatalf("resolve: %v", err)
	}
	return res
}

func TestHingeAvoidZones_NoObstacleKeepsTheEvenSpread_1714(t *testing.T) {
	mod, catalog := countRuleDoorCatalog(2100, domain.HingeDemandRole)
	res := resolveAvoid(t, mod, catalog, nil)
	if ys := patternHingeFaceYs(res, "hw-standard"); !ysEqual(ys, 90, 568.5, 1047, 1525.5, 2004) {
		t.Fatalf("ys = %v, want the untouched even spread", ys)
	}
	if len(res.Layout.HingeNotices) != 0 {
		t.Fatalf("unexpected notices %+v", res.Layout.HingeNotices)
	}
}

func TestHingeAvoidZones_ShelfPushesTheMiddleHinge_1714(t *testing.T) {
	base, baseCatalog := countRuleDoorCatalog(2100, domain.HingeDemandRole)
	mod, catalog := withFixedShelf(base, baseCatalog, "1040")
	res := resolveAvoid(t, mod, catalog, nil)
	// Shelf 1040..1058 → door-local 1038.5..1056.5 (#1806: the PW-3/PH-3
	// door is centered, z = 1.5), ±40 → (998.5, 1096.5): the middle hinge
	// (1047) ties between both edges and takes the lower one.
	want := []float64{90, 568.5, 998.5, 1525.5, 2004}
	if ys := patternHingeFaceYs(res, "hw-standard"); !ysEqual(ys, want...) {
		t.Fatalf("layout ys = %v, want %v", ys, want)
	}
	if ys := patternHingeIntentYs(res, "hw-standard"); !ysEqual(ys, want...) {
		t.Fatalf("plugin intent ys = %v, want %v", ys, want)
	}
	if len(res.Layout.HingeNotices) != 0 {
		t.Fatalf("unexpected notices %+v", res.Layout.HingeNotices)
	}
}

func TestHingeAvoidZones_InteriorDrawerIsOneObstacle_1714(t *testing.T) {
	base, baseCatalog := countRuleDoorCatalog(2100, domain.HingeDemandRole)
	mod, catalog := withInteriorDrawer(base, baseCatalog)
	res := resolveAvoid(t, mod, catalog, nil)
	// Drawer box 400..598 → door-local 398.5..596.5 (#1806: z = 1.5), ±40 →
	// (358.5, 636.5): the hinge at 568.5 takes the nearer edge 636.5 (the gap
	// 211..358.5 is free too, but farther).
	want := []float64{90, 636.5, 1047, 1525.5, 2004}
	if ys := patternHingeFaceYs(res, "hw-standard"); !ysEqual(ys, want...) {
		t.Fatalf("ys = %v, want %v", ys, want)
	}
}

func TestHingeAvoidZones_FactoryClearance_1714(t *testing.T) {
	base, baseCatalog := countRuleDoorCatalog(2100, domain.HingeDemandRole)
	mod, catalog := withFixedShelf(base, baseCatalog, "1040")
	zero := 0.0
	catalog.ConstructionPolicy = &domain.FactoryConstructionPolicy{DoorHingeAvoidClearanceMm: &zero}
	res := resolveAvoid(t, mod, catalog, nil)
	if ys := patternHingeFaceYs(res, "hw-standard"); !ysEqual(ys, 90, 568.5, 1038.5, 1525.5, 2004) {
		t.Fatalf("clearance 0: ys = %v, want the shelf's own edge 1038.5", ys)
	}
}

func TestHingeAvoidZones_RunsAfterTheGolaTrim_1714(t *testing.T) {
	base, baseCatalog := countRuleDoorCatalog(2100, domain.HingeDemandRole)
	mod, catalog := withFixedShelf(base, baseCatalog, "1040")
	res := resolveAvoid(t, mod, catalog, openingPassFront("top", 70))
	door := findComponentByID(res.Layout.Components, "puerta")
	if door == nil || door.LengthMm != 2030 {
		t.Fatalf("gola door = %+v, want L 2030", door)
	}
	// #1721 spread over 2030 (90/552.5/1015/1477.5/1940), then the shelf
	// zone (998.5, 1096.5) pushes 1015 down to 998.5.
	want := []float64{90, 552.5, 998.5, 1477.5, 1940}
	if ys := patternHingeFaceYs(res, "hw-standard"); !ysEqual(ys, want...) {
		t.Fatalf("ys = %v, want %v", ys, want)
	}
}

func TestHingeAvoidZones_EndHingeNeverMovesAndIsReported_1714(t *testing.T) {
	base, baseCatalog := countRuleDoorCatalog(2100, domain.HingeDemandRole)
	mod, catalog := withFixedShelf(base, baseCatalog, "80")
	res := resolveAvoid(t, mod, catalog, nil)
	if ys := patternHingeFaceYs(res, "hw-standard"); !ysEqual(ys, 90, 568.5, 1047, 1525.5, 2004) {
		t.Fatalf("ys = %v, the end offsets always win", ys)
	}
	if len(res.Layout.HingeNotices) != 1 || res.Layout.HingeNotices[0].HingeYMm != 90 ||
		!strings.Contains(res.Layout.HingeNotices[0].Message, "a 90 mm del borde inferior") ||
		!strings.Contains(res.Layout.HingeNotices[0].Message, "se conserva su posición nominal") {
		t.Fatalf("notices = %+v, want one visible notice for the 90 mm hinge", res.Layout.HingeNotices)
	}
	// The SketchUp authoring contract carries it as a NON-blocking warning
	// (the host preflight review lists warnings on a clear resolve).
	if res.ValidationStatus != AuthoringValidationClear {
		t.Fatalf("a hinge notice must not block: status %q", res.ValidationStatus)
	}
	found := false
	for _, issue := range res.ValidationIssues {
		if issue.Code == "HINGE_ON_OBSTACLE" {
			found = issue.Severity == domain.IssueSeverityWarning && issue.Message == res.Layout.HingeNotices[0].Message
		}
	}
	if !found {
		t.Fatalf("validation issues = %+v, want a HINGE_ON_OBSTACLE warning", res.ValidationIssues)
	}
}

func TestHingeAvoidZones_TwoPatternsOnOneDoorMoveTogether_1714(t *testing.T) {
	base, baseCatalog := countRuleDoorCatalog(2100, domain.HingeDemandRole)
	mod, catalog := withFixedShelf(base, baseCatalog, "1040")
	// The 2P recipe: a second pattern column (other X) on the same door.
	agregados := append([]domain.Agregado(nil), catalog.Agregados...)
	comp := agregados[0].Components[0]
	overrides := *comp.Overrides
	second := overrides.HardwarePlacements[0]
	second.RelativePosition.XFormula = "20.5"
	overrides.HardwarePlacements = append(append([]domain.HardwarePlacement(nil), overrides.HardwarePlacements...), second)
	comp.Overrides = &overrides
	agregados[0].Components = []domain.ComponentInstance{comp}
	catalog.Agregados = agregados
	res := resolveAvoid(t, mod, catalog, nil)
	ys := patternHingeFaceYs(res, "hw-standard")
	want := []float64{90, 90, 568.5, 568.5, 998.5, 998.5, 1525.5, 1525.5, 2004, 2004}
	if !ysEqual(ys, want...) {
		t.Fatalf("2P ys = %v, want both columns moved together %v", ys, want)
	}
}

func TestHingeAvoidZones_PurchaseNeverChanges_1714(t *testing.T) {
	base, baseCatalog := countRuleDoorCatalog(2100, domain.HingeDemandRole)
	mod, catalog := withInteriorDrawer(withFixedShelf(base, baseCatalog, "1040"))
	bom, err := ResolveBom(mod, avoidChoices, catalog)
	if err != nil {
		t.Fatalf("resolve bom: %v", err)
	}
	lines := countRuleLines(bom)
	if len(lines) != 1 || lines[0].Quantity != 5 {
		t.Fatalf("pattern demand = %+v, want 5 hinges (the purchase never changes)", lines)
	}
}
