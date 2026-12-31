package engine

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"github.com/tiagofur/muebles-backend/internal/domain"
)

// #1983 — a door is the piece placed as `puerta`, whatever its material role.
// The cases are shared with TS (agregadoHardwareDemand.contract.test.ts).

func hingesBought(bom domain.ResolvedBom, hardwareID string) float64 {
	total := 0.0
	for _, line := range bom.HardwareLines {
		if line.HardwareID == hardwareID {
			total += line.Quantity
		}
	}
	return total
}

func TestDoorRuleSharedContract(t *testing.T) {
	raw, err := os.ReadFile(filepath.Join("..", "..", "..", "..", "contracts", "agregadoHardwareDemand.contract.json"))
	if err != nil {
		t.Fatal(err)
	}
	var fixture struct {
		Catalog  domain.Catalog `json:"catalog"`
		DoorRule struct {
			Cases []struct {
				Placement         domain.ComponentPlacement  `json:"placement"`
				PlacementOverride *domain.ComponentPlacement `json:"placementOverride"`
				Role              string                     `json:"role"`
				Hinges            float64                    `json:"hinges"`
			} `json:"cases"`
		} `json:"doorRule"`
	}
	if err := json.Unmarshal(raw, &fixture); err != nil {
		t.Fatal(err)
	}
	if len(fixture.DoorRule.Cases) == 0 {
		t.Fatal("the contract has no door rule cases")
	}
	for _, tc := range fixture.DoorRule.Cases {
		name := string(tc.Placement) + "/" + tc.Role
		if tc.PlacementOverride != nil {
			name += "/override=" + string(*tc.PlacementOverride)
		}
		t.Run(name, func(t *testing.T) {
			catalog := fixture.Catalog
			catalog.Components = append([]domain.Component(nil), catalog.Components...)
			for i := range catalog.Components {
				if catalog.Components[i].ID == "door" {
					catalog.Components[i].Placement = tc.Placement
					catalog.Components[i].OptionRoles = []string{tc.Role}
				}
			}
			module := domain.Module{
				ID: "mod", Code: "MOD", Name: "Mueble", StructureID: "st-base",
				WidthMm: 800, HeightMm: 720, DepthMm: 560,
				Components: []domain.ComponentInstance{{ComponentID: "door", Quantity: 1, PlacementOverride: tc.PlacementOverride}},
			}
			choices := map[string]string{tc.Role: "mat-18", "BISAGRA": "hw-hinge"}
			quoted, err := ResolveBom(module, choices, catalog)
			if err != nil {
				t.Fatal(err)
			}
			if got := hingesBought(quoted, "hw-hinge"); got != tc.Hinges {
				t.Errorf("the quote buys %v hinges, want %v", got, tc.Hinges)
			}

			module.ParameterDefinitions = []domain.FurnitureParameterDefinition{doorSwingDef()}
			resolved, err := ResolveAuthoringLayout(AuthoringResolveInput{
				Module: module, Catalog: catalog, OptionChoices: choices,
				Dims:                &LayoutDims{WidthMm: 800, HeightMm: 720, DepthMm: 560},
				EvaluatedParameters: map[string]any{"doorSwing": "left"},
			})
			if err != nil {
				t.Fatal(err)
			}
			wantSwings := 0
			if tc.Hinges > 0 {
				wantSwings = 1
			}
			if got := len(resolved.ResolvedAgregadoMotions); got != wantSwings {
				t.Errorf("%d swings, want %d", got, wantSwings)
			}
		})
	}
}

// The release resolves through the pinned entry point: same doors, same count.
func TestDoorRuleQuoteAndReleaseBuyTheSame(t *testing.T) {
	mod := bandTestModule(0, nil, 0)
	catalog := bandTestCatalog(mod, nil, 0)
	catalog.Components[0].OptionRoles = []string{"FRENTES"}
	choices := map[string]string{"FRENTES": "mat-1", "BISAGRA": "hw-bisagra"}
	quoted, err := ResolveBom(mod, choices, catalog)
	if err != nil {
		t.Fatal(err)
	}
	released, err := ResolveBomForRelease(mod, choices, catalog, &domain.ItemCustomDims{WidthMm: 600, HeightMm: 720, DepthMm: 560}, nil)
	if err != nil {
		t.Fatal(err)
	}
	if q, r := hingesBought(quoted, "hw-bisagra"), hingesBought(released, "hw-bisagra"); q != 2 || r != q {
		t.Fatalf("quote buys %v hinges and release %v, want 2 and 2", q, r)
	}
}

// Old flat parts declare no placement: the FRENTE role is all they say, so
// they keep buying and swinging as they always did.
func TestDoorRuleFlatPartsKeepTheRoleCriterion(t *testing.T) {
	edges := []domain.EdgeAssignment{{Side: "L1"}, {Side: "L2"}, {Side: "W1"}, {Side: "W2"}}
	flat := domain.Module{
		ID: "flat", Code: "FLAT", Name: "Plano",
		BoardParts: []domain.BoardPart{
			{ID: "p-door", Description: "Puerta", Quantity: 1, LengthMm: 717, WidthMm: 296, OptionRole: "FRENTE", Edges: edges},
			{ID: "p-side", Description: "Costado", Quantity: 1, LengthMm: 720, WidthMm: 560, OptionRole: "INTERIOR", Edges: edges},
		},
		HardwareLines: []domain.HardwareLine{{ID: "bulk", Quantity: 4, OptionRole: "BISAGRA"}},
	}
	choices := map[string]string{"FRENTE": "mat-1", "INTERIOR": "mat-1", "BISAGRA": "hw-bisagra"}
	bom, err := ResolveBom(flat, choices, bandTestCatalog(flat, nil, 0))
	if err != nil {
		t.Fatal(err)
	}
	if got := hingesBought(bom, "hw-bisagra"); got != 2 {
		t.Fatalf("flat door buys %v hinges, want 2", got)
	}

	boards, err := legacyBoardStack(flat, choices, bandTestCatalog(flat, nil, 0).Materials, resolveOptions{})
	if err != nil {
		t.Fatal(err)
	}
	groups := computeDoorSwingAccessories([]domain.FurnitureParameterDefinition{doorSwingDef()},
		map[string]any{"doorSwing": "left"}, boards, nil, minimalCatalog())
	if len(groups) != 1 {
		t.Fatalf("flat door gives %d swing groups, want 1", len(groups))
	}
}

func TestDoorRulePlanDrawsTheHingeSideOfAFrentesDoor(t *testing.T) {
	module, catalog := planFrontsModule(true)
	for i := range catalog.Components {
		if catalog.Components[i].Placement == domain.PlacementPuerta {
			catalog.Components[i].OptionRoles = []string{"FRENTES"}
		}
	}
	fronts, err := ResolvePlanFronts(module, catalog, LayoutDims{WidthMm: 600, HeightMm: 720, DepthMm: 560}, nil, map[string]any{"doorSwing": "right"})
	if err != nil {
		t.Fatal(err)
	}
	if len(fronts) != 1 || fronts[0].Kind != PlanFrontDoorRight {
		t.Fatalf("fronts = %+v, want one %s", fronts, PlanFrontDoorRight)
	}
}
