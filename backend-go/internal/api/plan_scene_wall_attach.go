package api

// #1665 PS-2 (ADR-0011 amendment, owner 2026-12-02) — a released unit's wall.
// A pinned revision says where each unit is (its transform) but not which
// wall it stands against. With the walls SketchUp froze with that revision,
// the server attaches a unit to a wall only by this explicit, auditable rule
// (never a nearest-wall guess):
//   - its yaw runs along the wall's direction (±0.5°, same sense: the wall's
//     room face is on its left, so the unit's back is on the wall);
//   - its back-left corner lies on the wall's room-face line (±5 mm);
//   - its width fits within the wall (±5 mm at either end).
// Exactly one wall must match; none or several leave the unit free.

import (
	"math"

	openapi "github.com/tiagofur/muebles-backend/internal/api/openapi/generated"
)

const (
	planAttachAngleTolDeg = 0.5
	planAttachDistTolMm   = 5.0
)

func planAttachRevisionFootprintsToWalls(footprints []openapi.PlanFurnitureFootprint, geometry openapi.RoomGeometry) {
	for i := range footprints {
		f := &footprints[i]
		if len(f.Transform.TranslationMm) != 3 {
			continue
		}
		var match *openapi.RoomWall
		matches := 0
		for _, space := range geometry.Spaces {
			if space.SpaceId != f.SpaceId {
				continue
			}
			for j := range space.Walls {
				if planUnitStandsAgainst(*f, space.Walls[j]) {
					match = &space.Walls[j]
					matches++
				}
			}
		}
		if matches != 1 {
			continue
		}
		wallID := match.WallId
		f.WallId = &wallID
		f.Placement = openapi.PlanFootprintPlacementWall
	}
}

func planUnitStandsAgainst(f openapi.PlanFurnitureFootprint, wall openapi.RoomWall) bool {
	if len(wall.Start) != 2 || len(wall.End) != 2 || wall.FaceSide != openapi.RoomWallFaceSideLeft {
		return false
	}
	dx, dy := wall.End[0]-wall.Start[0], wall.End[1]-wall.Start[1]
	length := math.Hypot(dx, dy)
	if length <= 0 {
		return false
	}
	wallYaw := math.Atan2(dy, dx) * 180 / math.Pi
	delta := math.Mod(math.Abs(f.Transform.YawDeg-wallYaw), 360)
	if delta > 180 {
		delta = 360 - delta
	}
	if delta > planAttachAngleTolDeg {
		return false
	}
	ux, uy := dx/length, dy/length
	px, py := f.Transform.TranslationMm[0]-wall.Start[0], f.Transform.TranslationMm[1]-wall.Start[1]
	along := px*ux + py*uy
	across := -px*uy + py*ux
	if math.Abs(across) > planAttachDistTolMm {
		return false
	}
	return along >= -planAttachDistTolMm && along+f.FootprintMm.WidthMm <= length+planAttachDistTolMm
}
