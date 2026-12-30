package engine

import (
	"testing"

	"github.com/tiagofur/muebles-backend/internal/domain"
)

// #1964: most catalog sides carry their position but no constructive role.
func TestStructureSidePanelThicknessMm(t *testing.T) {
	left, right, inner := domain.PlacementLateralIzquierdo, domain.PlacementLateralDerecho, domain.ComponentPlacement("interno")
	type part struct {
		placement domain.ComponentPlacement
		override  *domain.ComponentPlacement
		role      string
		thickness int
	}
	for _, tc := range []struct {
		name  string
		parts []part
		want  int
		ok    bool
	}{
		{"declared role", []part{{left, nil, "lateral", 18}, {right, nil, "lateral", 18}}, 18, true},
		{"position without role", []part{{left, nil, "", 15}, {right, nil, "", 15}}, 15, true},
		{"position given by the structure", []part{{left, nil, "", 15}, {inner, &right, "", 15}}, 15, true},
		{"moved out of the side", []part{{left, &inner, "", 15}}, 0, false},
		{"another role wins over position", []part{{left, nil, "horizontal", 15}}, 0, false},
		{"declared sides win over a placed cover", []part{{left, nil, "lateral", 18}, {right, nil, "lateral", 18}, {left, nil, "", 15}}, 18, true},
		{"different thicknesses", []part{{left, nil, "", 15}, {right, nil, "", 18}}, 0, false},
		{"no sides", []part{{inner, nil, "", 15}}, 0, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var structure domain.Structure
			var catalog domain.Catalog
			for i, p := range tc.parts {
				id := string(rune('a' + i))
				component := domain.Component{ID: id, Placement: p.placement, ThicknessMm: p.thickness}
				if p.role != "" {
					component.Construction = &domain.ComponentConstruction{ConstructiveRole: p.role}
				}
				catalog.Components = append(catalog.Components, component)
				structure.Components = append(structure.Components, domain.ComponentInstance{ComponentID: id, Quantity: 1, PlacementOverride: p.override})
			}
			if got, ok := StructureSidePanelThicknessMm(structure, catalog); got != tc.want || ok != tc.ok {
				t.Fatalf("thickness = %d, %v; want %d, %v", got, ok, tc.want, tc.ok)
			}
		})
	}
}
