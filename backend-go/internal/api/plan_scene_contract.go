package api

import (
	"math"
	"sort"

	openapi "github.com/tiagofur/muebles-backend/internal/api/openapi/generated"
)

// #1664 PS-1 (ADR-0011) — the integrity rules of a PlanScene beyond its
// JSON schema. One rule set for both sides: the TS twin is
// packages/storage/src/planSceneContract.ts and the shared fixture
// contracts/fixtures/planScene.contract.json pins the codes. The plan-scene
// projection (PS-2) runs this guard before serving a scene: a broken
// reference or an unpinned revision is never rendered silently.

const (
	PlanSceneIssueDuplicateID         = "DUPLICATE_ID"
	PlanSceneIssuePointInvalid        = "POINT_INVALID"
	PlanSceneIssueWallDegenerate      = "WALL_DEGENERATE"
	PlanSceneIssueUnknownWall         = "UNKNOWN_WALL"
	PlanSceneIssueUnknownSpace        = "UNKNOWN_SPACE"
	PlanSceneIssueOpeningOutOfWall    = "OPENING_OUT_OF_WALL"
	PlanSceneIssueAnchorAmbiguous     = "ANCHOR_AMBIGUOUS"
	PlanSceneIssueFootprintInvalid    = "FOOTPRINT_INVALID"
	PlanSceneIssueRevisionPinMismatch = "REVISION_PIN_MISMATCH"
	PlanSceneIssueFrontInvalid        = "FRONT_INVALID"
	planSceneLengthToleranceMm        = 0.5
	planSceneSourceSketchUp           = "sketchup"
	planScenePlacementWall            = "wall"
	planScenePlacementFree            = "free"
	// planSceneUnmeasurable marks a wall whose length cannot be derived.
	planSceneUnmeasurable = -1.0
)

// PlanSceneIssues returns the sorted, de-duplicated issue codes of a scene
// (empty = valid).
func PlanSceneIssues(scene openapi.PlanScene) []string {
	issues := map[string]bool{}
	add := func(code string) { issues[code] = true }

	// Revision pinning (ADR-0011 §5): a draft has no revision and a pinned
	// scene has one; a SketchUp geometry belongs to the pinned revision.
	if scene.IsDraft != (scene.DesignRevisionId == nil) {
		add(PlanSceneIssueRevisionPinMismatch)
	}
	provenance := scene.RoomGeometry.Provenance
	if string(provenance.Source) == planSceneSourceSketchUp {
		if provenance.RevisionRef == nil || scene.DesignRevisionId == nil || *provenance.RevisionRef != *scene.DesignRevisionId {
			add(PlanSceneIssueRevisionPinMismatch)
		}
	}

	ids := map[string]bool{}
	unique := func(id string) {
		if ids[id] {
			add(PlanSceneIssueDuplicateID)
		}
		ids[id] = true
	}
	spaces := map[string]map[string]float64{} // spaceId → wallId → length
	for _, space := range scene.RoomGeometry.Spaces {
		unique("space:" + space.SpaceId)
		walls := map[string]float64{}
		heights := map[string]float64{}
		for _, wall := range space.Walls {
			duplicate := ids["wall:"+wall.WallId]
			unique("wall:" + wall.WallId)
			if duplicate {
				// The first wall with this id stays the referenced one: a
				// duplicate reports DUPLICATE_ID once, never a cascade.
				continue
			}
			// A wall that cannot be measured still exists for its references
			// (no UNKNOWN_WALL cascade); range checks against it are skipped.
			walls[wall.WallId] = planSceneUnmeasurable
			if len(wall.Start) != 2 || len(wall.End) != 2 {
				add(PlanSceneIssuePointInvalid)
				continue
			}
			length := math.Hypot(wall.End[0]-wall.Start[0], wall.End[1]-wall.Start[1])
			if length <= 0 || wall.ThicknessMm <= 0 || wall.HeightMm <= 0 {
				add(PlanSceneIssueWallDegenerate)
				continue
			}
			walls[wall.WallId] = length
			heights[wall.WallId] = wall.HeightMm
		}
		spaces[space.SpaceId] = walls
		for _, opening := range space.Openings {
			unique("opening:" + opening.OpeningId)
			length, ok := walls[opening.WallId]
			if !ok {
				add(PlanSceneIssueUnknownWall)
				continue
			}
			if opening.OffsetMm < 0 || opening.WidthMm <= 0 || opening.HeightMm <= 0 || opening.SillMm < 0 ||
				(length != planSceneUnmeasurable && (opening.OffsetMm+opening.WidthMm > length+planSceneLengthToleranceMm ||
					opening.SillMm+opening.HeightMm > heights[opening.WallId]+planSceneLengthToleranceMm)) {
				add(PlanSceneIssueOpeningOutOfWall)
			}
		}
		for _, utility := range space.Utilities {
			unique("utility:" + utility.UtilityId)
			checkPlanSceneAnchor(walls, utility.WallId, utility.OffsetMm, utility.PositionMm, add)
		}
		for _, obstacle := range space.Obstacles {
			unique("obstacle:" + obstacle.ObstacleId)
			checkPlanSceneAnchor(walls, obstacle.WallId, obstacle.OffsetMm, obstacle.PositionMm, add)
		}
	}

	for _, furniture := range scene.Furniture {
		unique("furniture:" + furniture.FurnitureInstanceId)
		walls, ok := spaces[furniture.SpaceId]
		if !ok {
			add(PlanSceneIssueUnknownSpace)
		}
		if len(furniture.Transform.TranslationMm) != 3 {
			add(PlanSceneIssuePointInvalid)
		}
		size := furniture.FootprintMm
		if size.WidthMm <= 0 || size.DepthMm <= 0 || size.HeightMm <= 0 {
			add(PlanSceneIssueFootprintInvalid)
		}
		switch string(furniture.Placement) {
		case planScenePlacementWall:
			if furniture.WallId == nil {
				add(PlanSceneIssueFootprintInvalid)
			} else if _, known := walls[*furniture.WallId]; ok && !known {
				add(PlanSceneIssueUnknownWall)
			}
		case planScenePlacementFree:
			if furniture.WallId != nil {
				add(PlanSceneIssueFootprintInvalid)
			}
		}
		// #1671 PS-8: every front leaf lies on the unit's front face.
		for _, front := range furniture.Fronts {
			unique("front:" + furniture.FurnitureInstanceId + ":" + front.FrontId)
			if front.FromMm < -planSceneLengthToleranceMm || front.ToMm > size.WidthMm+planSceneLengthToleranceMm || front.FromMm >= front.ToMm ||
				front.BottomMm < -planSceneLengthToleranceMm || front.TopMm > size.HeightMm+planSceneLengthToleranceMm || front.BottomMm >= front.TopMm {
				add(PlanSceneIssueFrontInvalid)
			}
		}
	}

	out := make([]string, 0, len(issues))
	for code := range issues {
		out = append(out, code)
	}
	sort.Strings(out)
	return out
}

// checkPlanSceneAnchor: a utility or obstacle is either on a wall of its
// space (wallId + offsetMm) or free in plan (positionMm [x, y]) — exactly one.
func checkPlanSceneAnchor(walls map[string]float64, wallID *string, offsetMm *float64, positionMm []float64, add func(string)) {
	onWall := wallID != nil
	free := positionMm != nil
	if onWall == free || (onWall && offsetMm == nil) || (!onWall && offsetMm != nil) {
		add(PlanSceneIssueAnchorAmbiguous)
		return
	}
	if free {
		if len(positionMm) != 2 {
			add(PlanSceneIssuePointInvalid)
		}
		return
	}
	length, ok := walls[*wallID]
	if !ok {
		add(PlanSceneIssueUnknownWall)
		return
	}
	if *offsetMm < 0 || (length != planSceneUnmeasurable && *offsetMm > length+planSceneLengthToleranceMm) {
		add(PlanSceneIssueOpeningOutOfWall)
	}
}
