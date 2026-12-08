package engine

import (
	"testing"

	"github.com/tiagofur/muebles-backend/internal/domain"
)

// #1723: the grip belongs to furniture with a door or a drawer front. The
// answer comes from the component's placement / material role, never from
// codes or names.
func TestOpeningGripApplies(t *testing.T) {
	board := func(id string, placement domain.ComponentPlacement, role string) domain.Component {
		return domain.Component{
			ID: id, Code: "PUE-" + id, Name: "Puerta " + id, Placement: placement,
			GeometryKind: "rectangular_board", ThicknessMm: 18, OptionRoles: []string{role},
			LengthFormula: "PH - 4", WidthFormula: "PW - 4", Active: true,
		}
	}
	catalog := domain.Catalog{
		Components: []domain.Component{
			// Misleading codes/names on purpose: a side named "Puerta".
			board("side", domain.PlacementLateralIzquierdo, "FRENTES"),
			board("door", domain.PlacementPuerta, "FRENTES"),
			board("drawer", domain.PlacementFrenteCajon, "FRENTES"),
			board("role-front", domain.PlacementCustom, "FRENTE"),
		},
		Structures: []domain.Structure{{
			ID: "st", Code: "ST", Name: "Cuerpo", Active: true,
			Components: []domain.ComponentInstance{{ComponentID: "side", Quantity: 1}},
		}},
	}
	dims := LayoutDims{WidthMm: 600, HeightMm: 720, DepthMm: 560}

	cases := []struct {
		name      string
		component string
		want      bool
	}{
		{"nicho sin frentes (FRENTES es sólo el color)", "", false},
		{"puerta", "door", true},
		{"frente de cajón", "drawer", true},
		{"rol de material FRENTE", "role-front", true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			module := domain.Module{ID: "m", Code: "M", Name: "Mueble", StructureID: "st"}
			if tc.component != "" {
				module.Components = []domain.ComponentInstance{{ComponentID: tc.component, Quantity: 1}}
			}
			got, err := OpeningGripApplies(module, catalog, dims, nil, nil)
			if err != nil {
				t.Fatalf("OpeningGripApplies: %v", err)
			}
			if got != tc.want {
				t.Fatalf("applies = %v, want %v", got, tc.want)
			}
		})
	}
}
