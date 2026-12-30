package engine

import (
	"strings"

	"github.com/tiagofur/muebles-backend/internal/domain"
)

// Design-level BOM context helpers (#1263). The #1133 contract keeps the run
// length as an INPUT from the body context — these helpers are how the
// DESIGN-level surfaces (design opening endpoint, commercial quote) derive
// that input from the catalog they already own. Nothing here guesses: an
// underivable context reports the truthful absence and the BOM stays out.

// BOM absence reasons for a gola selection (truthful states, never invented
// lines). Mirrored verbatim by the surfaces that render them.
const (
	// OpeningReasonBOMBodyContextMissing: the body context (cabinet interior
	// width) cannot be derived for this design's furniture — no BOM lines.
	OpeningReasonBOMBodyContextMissing = "OPENING_BOM_BODY_CONTEXT_MISSING"
)

// OpeningBOMDefaultEnds is the v1 declared end condition of a profile run:
// both ends exposed. Real end-condition authoring (adjacent cabinets, walls)
// is explicit follow-up scope; until then the quote over-counts end caps
// rather than inventing closed ends — and the resolution payload carries
// these ends visibly (BOMEnds), never silently.
var OpeningBOMDefaultEnds = OpeningBOMEndConditions{
	LeftEnd:  OpeningEndExposed,
	RightEnd: OpeningEndExposed,
}

// StructureSidePanelThicknessMm resolves the thickness of a composed module's
// LATERAL panels from its structure definition — the body fact the interior
// width derives from (interior = width − 2×thickness). The sides are the
// components that declare the lateral role; when none does, those placed as a
// side without declaring another role (#1964). False when the structure has no
// sides or they have different thicknesses: the caller then reports the missing
// body context instead of guessing.
func StructureSidePanelThicknessMm(structure domain.Structure, catalog domain.Catalog) (int, bool) {
	declared, placed := []int{}, []int{}
	for _, instance := range structure.Components {
		var component *domain.Component
		for i := range catalog.Components {
			if catalog.Components[i].ID == instance.ComponentID {
				component = &catalog.Components[i]
				break
			}
		}
		if component == nil || component.ThicknessMm <= 0 {
			continue
		}
		role := ""
		if component.Construction != nil {
			role = strings.TrimSpace(string(component.Construction.ConstructiveRole))
		}
		placement := component.Placement
		if instance.PlacementOverride != nil && *instance.PlacementOverride != "" {
			placement = *instance.PlacementOverride
		}
		switch {
		case role == "lateral":
			declared = append(declared, component.ThicknessMm)
		case role == "" && (placement == domain.PlacementLateralIzquierdo || placement == domain.PlacementLateralDerecho):
			placed = append(placed, component.ThicknessMm)
		}
	}
	sides := declared
	if len(sides) == 0 {
		sides = placed
	}
	if len(sides) == 0 {
		return 0, false
	}
	for _, thickness := range sides {
		if thickness != sides[0] {
			return 0, false
		}
	}
	return sides[0], true
}
