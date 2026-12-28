package engine

import (
	"strings"
	"testing"

	"github.com/tiagofur/muebles-backend/internal/domain"
)

// The wall cabinet's gola (§17): a profile fitted to the front edge of the
// floor, between the sides. The floor is trimmed, the profile is exactly as
// long as the floor and the door keeps its full height.

func wallGolaRecipe() *domain.GripSnapshotRecipe {
	height, depth, reduction := 38.0, 22.0, 20
	return &domain.GripSnapshotRecipe{
		Mode: domain.GripModeGola,
		BottomProfile: &domain.FrozenGripProfile{
			ProfileID: "p-alacena", Code: "ALACENA", BOMVersion: 1,
			Positions:       []string{domain.GolaPositionBottom},
			ProfileHeightMm: &height, ProfileDepthMm: &depth,
			CompatiblePlacements: []string{"bottom"},
			BodyModifiers: []domain.OpeningBodyModifier{
				{Role: "horizontal", Effect: "depth_reduction", DepthReductionMm: &reduction},
			},
			BOMMembers: map[string]domain.OpeningBOMMember{
				"profile": {HardwareID: "hw-alacena", Rule: "interior_width", Unit: "meter"},
			},
		},
	}
}

// wallCabinetCatalog is a 600 × 720 × 320 wall cabinet: 18 mm sides, a floor
// between them and one door with a handle.
func wallCabinetCatalog(floorWidthFormula, floorRole string) (domain.Module, domain.Catalog) {
	board := func(id, name string, placement domain.ComponentPlacement, length, width, role string) domain.Component {
		comp := domain.Component{
			ID: id, Code: id, Name: name, Placement: placement,
			GeometryKind: "rectangular_board", ThicknessMm: 18,
			OptionRoles: []string{"INTERIOR"}, LengthFormula: length, WidthFormula: width, Active: true,
		}
		if role != "" {
			comp.Construction = &domain.ComponentConstruction{ConstructiveRole: role}
		}
		return comp
	}
	door := board("door", "Puerta", domain.PlacementPuerta, "PH - 3", "PW - 3", "")
	door.OptionRoles = []string{"FRENTE"}
	catalog := domain.Catalog{
		Components: []domain.Component{
			board("left", "Lateral", domain.PlacementLateralIzquierdo, "PH", "PD", "lateral"),
			board("right", "Lateral Derecho", domain.PlacementLateralDerecho, "PH", "PD", "lateral"),
			board("floor", "Piso", domain.PlacementBase, "PW - 2*T", floorWidthFormula, floorRole),
			board("top", "Techo", domain.PlacementSuperior, "PW - 2*T", "PD", "horizontal"),
			door,
		},
		Structures: []domain.Structure{{
			ID: "st-wall", Code: "WALL", Name: "Alacena", Active: true,
			Components: []domain.ComponentInstance{
				{ComponentID: "left", Quantity: 1}, {ComponentID: "right", Quantity: 1},
				{ComponentID: "floor", Quantity: 1}, {ComponentID: "top", Quantity: 1},
				{ComponentID: "door", Quantity: 1},
			},
		}},
		Hardware: []domain.Hardware{{ID: "hw-alacena", Code: "ALACENA", Name: "Perfil alacena", Active: true}},
	}
	return domain.Module{
		ID: "wall", Code: "ALA-600", Name: "Alacena 600", FurnitureType: "superior",
		WidthMm: 600, HeightMm: 720, DepthMm: 320, StructureID: "st-wall",
	}, catalog
}

func resolveWallGola(t *testing.T, floorWidthFormula, floorRole string) (FurnitureLayout, error) {
	t.Helper()
	module, catalog := wallCabinetCatalog(floorWidthFormula, floorRole)
	recipe := wallGolaRecipe()
	fronts, resErr := ProjectGripFronts(recipe)
	if resErr != nil || len(fronts) == 0 {
		t.Fatalf("fronts = %+v %v", fronts, resErr)
	}
	modifiers, resErr := ResolveProjectGripModifiers(recipe)
	if resErr != nil {
		t.Fatalf("modifiers: %v", resErr)
	}
	layout, _, err := resolveFurnitureLayoutOpts(module, catalog,
		&LayoutDims{WidthMm: 600, HeightMm: 720, DepthMm: 320}, nil, resolveOptions{
			fronts: fronts, openingMembers: ProjectGripRecipeMembers(recipe), openingBodyModifiers: modifiers,
		})
	return layout, err
}

func TestWallGolaTrimsTheFloorAndKeepsTheDoorWhole(t *testing.T) {
	for _, role := range []string{"horizontal", ""} {
		layout, err := resolveWallGola(t, "PD", role)
		if err != nil {
			t.Fatalf("floor role %q: %v", role, err)
		}
		floor, door, top := componentByName(layout, "Piso"), componentByName(layout, "Puerta"), componentByName(layout, "Techo")
		if floor.DimensionsMm[1] != 300 || floor.Transform.TranslationMm[1] != 0 {
			t.Fatalf("floor must measure 320 − 20 = 300 from the back, got %+v", floor)
		}
		if door.LengthMm != 717 {
			t.Fatalf("the door covers the profile: want its catalog 717, got %v", door.LengthMm)
		}
		if top.DimensionsMm[1] != 320 {
			t.Fatalf("the top is not touched, got %v", top.DimensionsMm)
		}
		if len(layout.Hardware) != 1 {
			t.Fatalf("one profile, got %+v", layout.Hardware)
		}
		profile := layout.Hardware[0]
		if profile.DimensionsMm != [3]float64{564, 22, 38} || profile.Transform.TranslationMm != [3]float64{18, 298, 0} {
			t.Fatalf("the profile runs between the sides at the floor's front, got %v at %v",
				profile.DimensionsMm, profile.Transform.TranslationMm)
		}
		for _, component := range layout.Components {
			if len(component.Notches) > 0 {
				t.Fatalf("%s must not be notched", component.Name)
			}
		}
	}
}

func TestWallGolaNeedsAFloorThatReachesTheFront(t *testing.T) {
	_, err := resolveWallGola(t, "PD - 18", "horizontal")
	if err == nil || !strings.Contains(err.Error(), "un piso que llegue al frente") {
		t.Fatalf("err = %v", err)
	}
}

func TestWallGolaCutListAndPurchase(t *testing.T) {
	module, catalog := wallCabinetCatalog("PD", "horizontal")
	catalog.Modules = append(catalog.Modules, module)
	catalog.Materials = append(catalog.Materials, domain.MaterialBoard{
		ID: "mat", Code: "MAT", Name: "Tablero", WidthMm: 2750, LengthMm: 1850, ThicknessMm: 18, Active: true,
	})
	recipe := wallGolaRecipe()
	fronts, _ := ProjectGripFronts(recipe)
	modifiers, _ := ResolveProjectGripModifiers(recipe)
	bom, err := ResolveBomForReleaseWithOpening(module, map[string]string{"INTERIOR": "mat", "FRENTE": "mat"}, catalog,
		&domain.ItemCustomDims{WidthMm: 600, HeightMm: 720, DepthMm: 320}, nil, fronts, modifiers, ProjectGripRecipeMembers(recipe))
	if err != nil {
		t.Fatalf("release BOM: %v", err)
	}
	for _, part := range bom.BoardParts {
		if part.Description == "Piso" && part.WidthMm != 300 || part.Description == "Puerta" && part.LengthMm != 717 {
			t.Fatalf("cut list drifted from the layout: %+v", part)
		}
	}

	lines, resErr := ResolveProjectGripBOM(ProjectGripBOMInput{
		CabinetInteriorWidthMm: 564, Ends: OpeningBOMDefaultEnds,
		Bottom: &ProjectGripBOMProfile{ProfileID: "p-alacena", Version: 1, BOMMembers: map[string]OpeningContractBOMMember{
			"profile": {HardwareID: "hw-alacena", Rule: "interior_width", Unit: "meter"},
		}},
		// Two stacked doors: the profile is still one run, on the floor.
		Placement: OpeningGripPlacementFor(2),
	})
	if resErr != nil || len(lines) != 1 || lines[0].Boundary != "bottom" || lines[0].CutLengthMm != 564 {
		t.Fatalf("lines = %+v %v", lines, resErr)
	}
}
