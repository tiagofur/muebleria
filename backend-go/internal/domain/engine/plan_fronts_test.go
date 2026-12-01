package engine

import (
	"testing"

	"github.com/tiagofur/muebles-backend/internal/domain"
)

// #1671 PS-8 — the plan fronts come from the governed resolve: the door's
// hinge side is the motion's pivot side (doorSwing), a drawer is the
// frente_cajon slot board, and the box sits on the unit's front face.

func planFrontsModule(withSwing bool) (domain.Module, domain.Catalog) {
	module, catalog := oneDoorCabinetCatalog()
	if withSwing {
		module.ParameterDefinitions = []domain.FurnitureParameterDefinition{doorSwingDef()}
	}
	return module, catalog
}

func TestResolvePlanFrontsDoorSideFollowsDoorSwing(t *testing.T) {
	dims := LayoutDims{WidthMm: 600, HeightMm: 720, DepthMm: 560}
	for _, tc := range []struct {
		swing any
		want  string
	}{
		{nil, PlanFrontDoorLeft}, // the definition default ("left")
		{"left", PlanFrontDoorLeft},
		{"right", PlanFrontDoorRight},
	} {
		module, catalog := planFrontsModule(true)
		params := map[string]any{}
		if tc.swing != nil {
			params["doorSwing"] = tc.swing
		}
		fronts, err := ResolvePlanFronts(module, catalog, dims, nil, params)
		if err != nil {
			t.Fatalf("swing %v: %v", tc.swing, err)
		}
		if len(fronts) != 1 || fronts[0].Kind != tc.want {
			t.Fatalf("swing %v: fronts = %+v, want one %s", tc.swing, fronts, tc.want)
		}
		f := fronts[0]
		if f.FromMm < 0 || f.ToMm > 600 || f.ToMm-f.FromMm < 500 || f.TopMm-f.BottomMm < 600 {
			t.Fatalf("door box off the unit's front: %+v", f)
		}
		if f.FrontID == "" {
			t.Fatal("front without its component instance id")
		}
	}
}

func TestResolvePlanFrontsDoorWithoutDeclaredSwing(t *testing.T) {
	module, catalog := planFrontsModule(false)
	fronts, err := ResolvePlanFronts(module, catalog, LayoutDims{WidthMm: 600, HeightMm: 720, DepthMm: 560}, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	// No doorSwing parameter: a hinged leaf, side never guessed.
	if len(fronts) != 1 || fronts[0].Kind != PlanFrontDoor {
		t.Fatalf("fronts = %+v, want one undeclared door", fronts)
	}
}

func TestResolvePlanFrontsDrawerAndOpenUnit(t *testing.T) {
	module, catalog := planFrontsModule(false)
	drawerFront := domain.Component{
		ID: "comp-dfront", Code: "FRENTE-CAJ", Name: "Frente Cajón", Placement: domain.PlacementFrenteCajon,
		GeometryKind: "rectangular_board", ThicknessMm: 18, OptionRoles: []string{"FRENTE"},
		LengthFormula: "PH - 4", WidthFormula: "PW - 4", Active: true,
	}
	catalog.Components = append(catalog.Components, drawerFront)
	module.Components = []domain.ComponentInstance{{ComponentID: "comp-dfront", Quantity: 1}}
	fronts, err := ResolvePlanFronts(module, catalog, LayoutDims{WidthMm: 600, HeightMm: 720, DepthMm: 560}, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	if len(fronts) != 1 || fronts[0].Kind != PlanFrontDrawer {
		t.Fatalf("fronts = %+v, want one drawer", fronts)
	}

	module.Components = nil
	fronts, err = ResolvePlanFronts(module, catalog, LayoutDims{WidthMm: 600, HeightMm: 720, DepthMm: 560}, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	if len(fronts) != 0 {
		t.Fatalf("open unit fronts = %+v, want none", fronts)
	}
}

func TestResolvePlanFrontsRejectsInvalidParameters(t *testing.T) {
	module, catalog := planFrontsModule(true)
	if _, err := ResolvePlanFronts(module, catalog, LayoutDims{WidthMm: 600, HeightMm: 720, DepthMm: 560}, nil, map[string]any{"doorSwing": "up"}); err == nil {
		t.Fatal("an invalid doorSwing must not resolve to a guessed side")
	}
}
