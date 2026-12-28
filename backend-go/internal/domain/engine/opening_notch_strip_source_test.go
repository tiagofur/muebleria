package engine

import (
	"math"
	"testing"

	"github.com/tiagofur/muebles-backend/internal/domain"
)

// #1530 / §14.6 (owner #1524): the italian gola the catalog suggests declares
// its side notch as 70 × strip thickness plus 1 mm. The profile saved from
// that suggestion must resolve, and the notch follows the fronts' material.
func TestItalianSuggestionCutsTheNotchFromTheStripThickness(t *testing.T) {
	depth := 15.0
	var italian domain.GolaProfileSuggestion
	for _, s := range domain.GolaProfileSuggestions(&depth) {
		if s.Key == "italiana" {
			italian = s
		}
	}
	const stripID = "comp-strip"
	members := map[string]domain.OpeningBOMMember{}
	for role, member := range italian.BOMMembers {
		member.ComponentID = stripID
		members[role] = member
	}
	frozen := &domain.FrozenGripProfile{
		ProfileID: "profile.gola-it", ProfileHeightMm: floatPtr60(70), ProfileDepthMm: &depth,
		FrontDiscountTopMm: italian.FrontDiscountTopMm, FrontDiscountBetweenMm: italian.FrontDiscountBetweenMm,
		CompatiblePlacements: []string{"top", "between"},
		BOMMembers:           members, BodyModifiers: italian.BodyModifiers,
	}
	recipe := &domain.GripSnapshotRecipe{Mode: domain.GripModeGola, TopProfile: frozen, BetweenProfile: frozen}

	module, catalog := drawerColumnCatalog()
	catalog.Components = append(catalog.Components, domain.Component{
		ID: stripID, Name: "Tira", Placement: domain.PlacementSuperior, ThicknessMm: 18, Active: true,
	})
	catalog.Materials = append(catalog.Materials, domain.MaterialBoard{ID: "mel-16", Code: "MEL-16", ThicknessMm: 16, Active: true})

	fronts, frontsErr := ProjectGripFronts(recipe)
	if frontsErr != nil {
		t.Fatalf("fronts: %s", frontsErr.Message)
	}
	modifiers, modErr := ResolveProjectGripModifiers(recipe)
	if modErr != nil {
		t.Fatalf("the suggested italian profile must resolve, got %s (%s)", modErr.Code, modErr.Message)
	}
	opts := func(m *OpeningMembers) resolveOptions {
		return resolveOptions{fronts: fronts, openingMembers: m, openingBodyModifiers: modifiers}
	}
	resolvedMembers := ProjectGripMembers(recipe.TopProfile)
	resolvedMembers.BetweenComponentMembers = ProjectGripBetweenStrips(recipe.BetweenProfile)
	dims := &LayoutDims{WidthMm: 600, HeightMm: 720, DepthMm: 560}

	for name, tc := range map[string]struct {
		choices map[string]string
		depth   float64
	}{
		"component thickness":   {nil, 19},
		"16 mm fronts material": {map[string]string{"FRENTE": "mel-16"}, 17},
	} {
		t.Run(name, func(t *testing.T) {
			_, boards, err := resolveFurnitureLayoutOpts(module, catalog, dims, tc.choices, opts(resolvedMembers))
			if err != nil {
				t.Fatalf("resolve: %v", err)
			}
			byBoundary := map[string]int{}
			for _, board := range boards {
				for _, notch := range board.notches {
					byBoundary[notch.Boundary]++
					has := func(want float64) bool {
						for _, size := range notch.SizeMm {
							if math.Abs(size-want) < 1e-9 {
								return true
							}
						}
						return false
					}
					if !has(71) || !has(tc.depth) {
						t.Fatalf("notch %v, want 71 × %g", notch.SizeMm, tc.depth)
					}
				}
			}
			if byBoundary["top"] == 0 || byBoundary["top"] != byBoundary["between"] {
				t.Fatalf("every side takes one notch per grip, got %v", byBoundary)
			}
		})
	}

	// Without a strip there is no thickness to follow: never an invented one.
	if _, _, err := resolveFurnitureLayoutOpts(module, catalog, dims, nil, opts(nil)); err == nil {
		t.Fatal("a strip-driven notch without a strip must fail closed")
	}
}
