package api

import (
	"testing"

	openapi "github.com/tiagofur/muebles-backend/internal/api/openapi/generated"
)

// #1665 PS-2 — the explicit rule that attaches a released unit to the frozen
// SketchUp wall it stands against; anything else stays free (never a guess).

func attachWall(id string, start, end []float64) openapi.RoomWall {
	return openapi.RoomWall{WallId: id, Start: start, End: end, ThicknessMm: 150, HeightMm: 2600, FaceSide: openapi.RoomWallFaceSideLeft}
}

func attachUnit(x, y, yaw, width float64) openapi.PlanFurnitureFootprint {
	return openapi.PlanFurnitureFootprint{
		FurnitureInstanceId: "u", SpaceId: "s", Placement: openapi.PlanFootprintPlacementFree,
		FootprintMm: openapi.PlanFootprintSize{WidthMm: width, DepthMm: 560, HeightMm: 720},
		Transform:   openapi.PlanFootprintTransform{TranslationMm: []float64{x, y, 100}, YawDeg: yaw},
	}
}

func attachedWall(walls []openapi.RoomWall, unit openapi.PlanFurnitureFootprint) string {
	units := []openapi.PlanFurnitureFootprint{unit}
	planAttachRevisionFootprintsToWalls(units, openapi.RoomGeometry{Spaces: []openapi.RoomSpace{{SpaceId: "s", Walls: walls}}})
	if units[0].Placement != openapi.PlanFootprintPlacementWall || units[0].WallId == nil {
		return ""
	}
	return *units[0].WallId
}

func TestReleasedUnitsAttachOnlyByTheExplicitRule(t *testing.T) {
	a := attachWall("wall-a", []float64{0, 0}, []float64{3000, 0})
	b := attachWall("wall-b", []float64{3000, 0}, []float64{3000, 2400})
	diag := attachWall("wall-d", []float64{0, 0}, []float64{2000, 2000}) // 45°: any angle in plan
	for name, tc := range map[string]struct {
		walls []openapi.RoomWall
		unit  openapi.PlanFurnitureFootprint
		want  string
	}{
		"on wall A":                     {[]openapi.RoomWall{a, b}, attachUnit(600, 0, 0, 600), "wall-a"},
		"4 mm off the face still on A":  {[]openapi.RoomWall{a, b}, attachUnit(600, 4, 0, 600), "wall-a"},
		"on wall B (90°)":               {[]openapi.RoomWall{a, b}, attachUnit(3000, 560, 90, 800), "wall-b"},
		"on a 45° wall":                 {[]openapi.RoomWall{diag}, attachUnit(707.107, 707.107, 45, 600), "wall-d"},
		"6 mm off the face":             {[]openapi.RoomWall{a}, attachUnit(600, 6, 0, 600), ""},
		"turned around (back to room)":  {[]openapi.RoomWall{a}, attachUnit(1200, 0, 180, 600), ""},
		"1° off the wall direction":     {[]openapi.RoomWall{a}, attachUnit(600, 0, 1, 600), ""},
		"runs past the wall end":        {[]openapi.RoomWall{a}, attachUnit(2600, 0, 0, 600), ""},
		"island in the middle":          {[]openapi.RoomWall{a, b}, attachUnit(800, 1500, 0, 1800), ""},
		"two collinear walls ambiguous": {[]openapi.RoomWall{a, attachWall("wall-a2", []float64{0, 0}, []float64{3000, 0})}, attachUnit(600, 0, 0, 600), ""},
	} {
		if got := attachedWall(tc.walls, tc.unit); got != tc.want {
			t.Errorf("%s: wall = %q, want %q", name, got, tc.want)
		}
	}
}
