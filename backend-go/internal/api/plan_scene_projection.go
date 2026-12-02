package api

// #1665 PS-2 (ADR-0011) — projects a project's plan inputs onto the generated
// PlanScene. Server authority: footprints come from the server-resolved
// boxes and the plan/revision placement, never host bounding boxes. The wall
// and placement rules mirror packages/domain/src/kitchenLayout.ts
// (resolveWallFrames, wallDirectionYawDeg, placementOriginsOnWall,
// resolveBaseClearanceMm, resolveWallCabinetZMm).

import (
	"encoding/json"
	"fmt"
	"math"
	"sort"
	"time"

	openapi "github.com/tiagofur/muebles-backend/internal/api/openapi/generated"
	"github.com/tiagofur/muebles-backend/internal/storage"
)

const (
	// The Proyectar plan models walls as segments without thickness or
	// height: the draft draws them with these presentation defaults (the
	// height mirrors ROOM_WALL_HEIGHT_MM of the web plan).
	planDraftWallThicknessMm = 100.0
	planDraftWallHeightMm    = 2400.0
	// kitchenLayout.ts DEFAULT_KITCHEN_SPACE_ID / _NAME for legacy plans.
	planDefaultSpaceID       = "space-main"
	planDefaultSpaceName     = "Cocina"
	planDefaultBaseClearance = 100
	planDefaultWallCabinetZ  = 1400
	// Opening defaults when the plan omits them (WALL_OPENING_DEFAULTS_MM).
)

var planOpeningDefaults = map[string][2]float64{ // kind → {heightMm, sillMm}
	"window": {1200, 900},
	"door":   {2100, 0},
	"pass":   {900, 1050},
}

type planLayoutOpening struct {
	ID       string   `json:"id"`
	Kind     string   `json:"kind"`
	OffsetMm float64  `json:"offsetMm"`
	WidthMm  float64  `json:"widthMm"`
	HeightMm *float64 `json:"heightMm"`
	SillMm   *float64 `json:"sillMm"`
}

type planLayoutWall struct {
	ID        string              `json:"id"`
	LengthMm  float64             `json:"lengthMm"`
	AngleDeg  float64             `json:"angleDeg"`
	OriginXMm *float64            `json:"originXMm"`
	OriginYMm *float64            `json:"originYMm"`
	Openings  []planLayoutOpening `json:"openings"`
}

type planLayoutPlacement struct {
	ItemID          string   `json:"itemId"`
	InstanceIndex   int      `json:"instanceIndex"`
	WallID          string   `json:"wallId"`
	OffsetMm        float64  `json:"offsetMm"`
	Elevation       string   `json:"elevation"`
	BaseClearanceMm *float64 `json:"baseClearanceMm"`
	Mode            string   `json:"mode"`
	FreeXMm         *float64 `json:"freeXMm"`
	FreeYMm         *float64 `json:"freeYMm"`
	FreeYawDeg      *float64 `json:"freeYawDeg"`
}

type planLayoutSpace struct {
	ID         string                `json:"id"`
	Name       string                `json:"name"`
	Walls      []planLayoutWall      `json:"walls"`
	Placements []planLayoutPlacement `json:"placements"`
}

type planLayout struct {
	Spaces          []planLayoutSpace     `json:"spaces"`
	Walls           []planLayoutWall      `json:"walls"`
	Placements      []planLayoutPlacement `json:"placements"`
	BaseClearanceMm *float64              `json:"baseClearanceMm"`
	WallCabinetZMm  *float64              `json:"wallCabinetZMm"`
}

type planWallFrame struct {
	id         string
	lengthMm   float64
	angleDeg   float64
	start, end [2]float64
}

// ProjectPlanScene builds the scene. A draft (no pinned revision) places the
// physical units with the Proyectar plan; a pinned revision places the
// revision items with their own transforms and keeps the Proyectar walls as
// its declared room source until SketchUp publishes room geometry (PS-6).
func ProjectPlanScene(src *storage.PlanSceneSource) (openapi.PlanScene, error) {
	scene, err := projectPlanSceneRoomAndFurniture(src)
	if err != nil {
		return scene, err
	}
	// #1675 PS-12: the survey's utilities on the walls of THIS scene.
	planAttachSurveyUtilities(&scene, src.SurveyUtilities)
	// #1676 PS-13: SketchUp walls vs the approved field measures.
	planWarnMeasureMismatches(&scene, src.SurveyWallLengths)
	return scene, nil
}

func projectPlanSceneRoomAndFurniture(src *storage.PlanSceneSource) (openapi.PlanScene, error) {
	layout := planLayout{}
	if len(src.KitchenLayout) > 0 && string(src.KitchenLayout) != "null" {
		if err := json.Unmarshal(src.KitchenLayout, &layout); err != nil {
			return openapi.PlanScene{}, fmt.Errorf("el plano de Proyectar no se puede leer: %w", err)
		}
	}
	spaces := layout.Spaces
	if len(spaces) == 0 && (len(layout.Walls) > 0 || len(layout.Placements) > 0) {
		spaces = []planLayoutSpace{{ID: planDefaultSpaceID, Name: planDefaultSpaceName, Walls: layout.Walls, Placements: layout.Placements}}
	}

	draft := src.DesignRevisionID == ""
	capturedAt := src.LayoutUpdatedAt
	if !draft {
		capturedAt = src.RevisionPublishedAt
	}
	scene := openapi.PlanScene{
		ProjectId: src.ProjectID,
		IsDraft:   draft,
		RoomGeometry: openapi.RoomGeometry{
			Spaces: []openapi.RoomSpace{},
			Provenance: openapi.RoomGeometryProvenance{
				Source:        openapi.RoomGeometrySourceProyectar,
				MeasureIntent: openapi.RoomMeasureIntentPreliminary,
				CapturedAt:    capturedAt.UTC().Format(time.RFC3339),
			},
		},
		Furniture: []openapi.PlanFurnitureFootprint{},
		Warnings:  []openapi.PlanSceneWarning{},
	}
	if !draft {
		revision := src.DesignRevisionID
		scene.DesignRevisionId = &revision
	}

	// #1669 PS-6: the walls SketchUp froze with this exact revision win over
	// the Proyectar plan (ADR-0011: the published revision wins). They share
	// the frame of the revision's own item transforms; the revision ref is
	// stamped here from the row they were frozen with, so it cannot diverge.
	if !draft && len(src.RevisionRoomGeometry) > 0 {
		var geometry openapi.RoomGeometry
		if err := json.Unmarshal(src.RevisionRoomGeometry, &geometry); err != nil {
			return openapi.PlanScene{}, fmt.Errorf("los muros de la revisión no se pueden leer: %w", err)
		}
		revision := src.DesignRevisionID
		geometry.Provenance.RevisionRef = &revision
		geometry.Provenance.Source = openapi.RoomGeometrySourceSketchup
		scene.RoomGeometry = geometry
		spaceIDs := make([]string, 0, len(geometry.Spaces))
		for _, space := range geometry.Spaces {
			spaceIDs = append(spaceIDs, space.SpaceId)
		}
		footprints, unplaced := planRevisionFootprints(src, spaceIDs)
		// #1665: the units standing against a frozen SketchUp wall (§ADR-0011
		// amendment 2026-12-02, explicit rule in plan_scene_wall_attach.go).
		planAttachRevisionFootprintsToWalls(footprints, geometry)
		scene.Furniture = append(scene.Furniture, footprints...)
		scene.Warnings = append(scene.Warnings, unplaced...)
		sort.SliceStable(scene.Furniture, func(i, j int) bool {
			return scene.Furniture[i].FurnitureInstanceId < scene.Furniture[j].FurnitureInstanceId
		})
		scene.Warnings = append(scene.Warnings, planAttachFronts(scene.Furniture, src.Units)...)
		return scene, nil
	}

	unitsByKey := map[string]storage.PlanSceneUnit{}
	for _, unit := range src.Units {
		unitsByKey[fmt.Sprintf("%s#%d", unit.QuoteLineID, unit.InstanceIndex)] = unit
	}
	framesBySpace := map[string]map[string]planWallFrame{}
	for _, space := range spaces {
		frames := planWallFrames(space.Walls)
		byID := map[string]planWallFrame{}
		roomSpace := openapi.RoomSpace{
			SpaceId: space.ID, Name: space.Name, Walls: []openapi.RoomWall{},
			Openings: []openapi.RoomWallOpening{}, Utilities: []openapi.RoomUtility{}, Obstacles: []openapi.RoomObstacle{},
		}
		for i, frame := range frames {
			byID[frame.id] = frame
			roomSpace.Walls = append(roomSpace.Walls, openapi.RoomWall{
				WallId: frame.id, Start: []float64{frame.start[0], frame.start[1]}, End: []float64{frame.end[0], frame.end[1]},
				ThicknessMm: planDraftWallThicknessMm, HeightMm: planDraftWallHeightMm,
				// The plan's depth points into the room on the left of each
				// wall's direction (placementAabb), so the room face is left.
				FaceSide: openapi.RoomWallFaceSideLeft,
			})
			for _, opening := range space.Walls[i].Openings {
				defaults := planOpeningDefaults[opening.Kind]
				height, sill := defaults[0], defaults[1]
				if opening.HeightMm != nil {
					height = *opening.HeightMm
				}
				if opening.SillMm != nil {
					sill = *opening.SillMm
				}
				roomSpace.Openings = append(roomSpace.Openings, openapi.RoomWallOpening{
					OpeningId: opening.ID, WallId: frame.id, Kind: openapi.RoomOpeningKind(opening.Kind),
					OffsetMm: opening.OffsetMm, WidthMm: opening.WidthMm, HeightMm: height, SillMm: sill,
				})
			}
		}
		framesBySpace[space.ID] = byID
		scene.RoomGeometry.Spaces = append(scene.RoomGeometry.Spaces, roomSpace)

		if !draft {
			continue
		}
		for _, placement := range space.Placements {
			unit, ok := unitsByKey[fmt.Sprintf("%s#%d", placement.ItemID, placement.InstanceIndex)]
			if !ok || unit.WidthMm <= 0 {
				// A placement whose line has no physical unit yet (or no
				// resolvable box) is never drawn with an invented identity.
				continue
			}
			footprint, ok := planDraftFootprint(layout, space.ID, byID, placement, unit)
			if ok {
				scene.Furniture = append(scene.Furniture, footprint)
			}
		}
	}

	placed := map[string]bool{}
	for _, footprint := range scene.Furniture {
		placed[footprint.FurnitureInstanceId] = true
	}
	if draft {
		for _, unit := range src.Units {
			if !placed[unit.FurnitureInstanceID] {
				id := unit.FurnitureInstanceID
				scene.Warnings = append(scene.Warnings, openapi.PlanSceneWarning{
					Code:                openapi.PlanSceneWarningCodeFurnitureUnplaced,
					Message:             fmt.Sprintf("«%s» todavía no está colocado en el plano de Proyectar.", unit.Label),
					FurnitureInstanceId: &id,
				})
			}
		}
	} else {
		spaceIDs := make([]string, 0, len(spaces))
		for _, space := range spaces {
			spaceIDs = append(spaceIDs, space.ID)
		}
		footprints, unplaced := planRevisionFootprints(src, spaceIDs)
		scene.Furniture = append(scene.Furniture, footprints...)
		scene.Warnings = append(scene.Warnings, unplaced...)
	}
	sort.SliceStable(scene.Furniture, func(i, j int) bool {
		return scene.Furniture[i].FurnitureInstanceId < scene.Furniture[j].FurnitureInstanceId
	})
	scene.Warnings = append(scene.Warnings, planAttachFronts(scene.Furniture, src.Units)...)
	return scene, nil
}

// planAttachFronts copies each drawn unit's server-resolved fronts (#1671
// PS-8) onto its footprint. A unit whose fronts did not resolve keeps no
// fronts and the plan says so — never a guessed door or drawer.
func planAttachFronts(furniture []openapi.PlanFurnitureFootprint, units []storage.PlanSceneUnit) []openapi.PlanSceneWarning {
	byID := make(map[string]storage.PlanSceneUnit, len(units))
	for _, unit := range units {
		byID[unit.FurnitureInstanceID] = unit
	}
	warnings := []openapi.PlanSceneWarning{}
	for i := range furniture {
		unit, ok := byID[furniture[i].FurnitureInstanceId]
		if !ok {
			continue
		}
		if unit.FrontsUnresolved != "" {
			id := unit.FurnitureInstanceID
			warnings = append(warnings, openapi.PlanSceneWarning{
				Code:                openapi.PlanSceneWarningCodeFrontsUnresolved,
				FurnitureInstanceId: &id,
				Message:             fmt.Sprintf("Los frentes de «%s» no se pudieron resolver; el plano no dibuja sus puertas ni cajones.", unit.Label),
			})
			continue
		}
		if unit.Fronts == nil {
			continue
		}
		fronts := make([]openapi.PlanFootprintFront, 0, len(unit.Fronts))
		for _, f := range unit.Fronts {
			fronts = append(fronts, openapi.PlanFootprintFront{
				FrontId: f.FrontID, Kind: openapi.PlanFrontKind(f.Kind),
				FromMm: f.FromMm, ToMm: f.ToMm, BottomMm: f.BottomMm, TopMm: f.TopMm,
			})
		}
		furniture[i].Fronts = fronts
	}
	return warnings
}

// planWallFrames mirrors resolveWallFrames: each wall starts where the
// previous one ends unless it declares its own origin.
func planWallFrames(walls []planLayoutWall) []planWallFrame {
	frames := make([]planWallFrame, 0, len(walls))
	cursor := [2]float64{0, 0}
	for _, wall := range walls {
		length := math.Max(1, math.Round(wall.LengthMm))
		rad := wall.AngleDeg * math.Pi / 180
		start := cursor
		if wall.OriginXMm != nil {
			start[0] = *wall.OriginXMm
		}
		if wall.OriginYMm != nil {
			start[1] = *wall.OriginYMm
		}
		end := [2]float64{planRound(start[0] + math.Cos(rad)*length), planRound(start[1] + math.Sin(rad)*length)}
		frames = append(frames, planWallFrame{id: wall.ID, lengthMm: length, angleDeg: wall.AngleDeg, start: start, end: end})
		cursor = end
	}
	return frames
}

// planRound removes trigonometric noise below a micrometre.
func planRound(value float64) float64 { return math.Round(value*1000) / 1000 }

// planCardinalYaw mirrors wallDirectionYawDeg.
func planCardinalYaw(angleDeg float64) float64 {
	a := math.Mod(math.Mod(angleDeg, 360)+360, 360)
	switch {
	case a > 45 && a < 135:
		return 90
	case a >= 135 && a <= 225:
		return 180
	case a > 225 && a < 315:
		return 270
	}
	return 0
}

func planDraftFootprint(layout planLayout, spaceID string, walls map[string]planWallFrame, placement planLayoutPlacement, unit storage.PlanSceneUnit) (openapi.PlanFurnitureFootprint, bool) {
	elevation := openapi.PlanFootprintElevationFloor
	z := float64(planDefaultBaseClearance)
	if layout.BaseClearanceMm != nil {
		z = math.Max(0, math.Round(*layout.BaseClearanceMm))
	}
	if placement.BaseClearanceMm != nil {
		z = math.Max(0, math.Round(*placement.BaseClearanceMm))
	}
	plinth := z
	if placement.Elevation == "wall" {
		elevation = openapi.PlanFootprintElevationWall
		z = planDefaultWallCabinetZ
		if layout.WallCabinetZMm != nil {
			z = math.Max(0, math.Round(*layout.WallCabinetZMm))
		}
	} else if unit.FurnitureType == "columna" {
		elevation = openapi.PlanFootprintElevationTall
	}

	footprint := openapi.PlanFurnitureFootprint{
		FurnitureInstanceId: unit.FurnitureInstanceID, CommercialCode: unit.CommercialCode, Label: unit.Label,
		SpaceId:     spaceID,
		FootprintMm: openapi.PlanFootprintSize{WidthMm: float64(unit.WidthMm), DepthMm: float64(unit.DepthMm), HeightMm: float64(unit.HeightMm)},
		Elevation:   elevation,
	}
	if elevation != openapi.PlanFootprintElevationWall {
		footprint.PlinthMm = &plinth
	}
	if placement.Mode == "free" {
		x, y, yaw := 0.0, 0.0, 0.0
		if placement.FreeXMm != nil {
			x = *placement.FreeXMm
		}
		if placement.FreeYMm != nil {
			y = *placement.FreeYMm
		}
		if placement.FreeYawDeg != nil {
			yaw = *placement.FreeYawDeg
		}
		footprint.Placement = openapi.PlanFootprintPlacementFree
		footprint.Transform = openapi.PlanFootprintTransform{TranslationMm: []float64{x, y, z}, YawDeg: planCardinalYaw(yaw)}
		return footprint, true
	}
	wall, ok := walls[placement.WallID]
	if !ok {
		return footprint, false
	}
	x, y := planOriginOnWall(wall, placement.OffsetMm)
	wallID := wall.id
	footprint.Placement = openapi.PlanFootprintPlacementWall
	footprint.WallId = &wallID
	footprint.Transform = openapi.PlanFootprintTransform{TranslationMm: []float64{x, y, z}, YawDeg: planCardinalYaw(wall.angleDeg)}
	return footprint, true
}

// planOriginOnWall mirrors placementOriginsOnWall (axis-aligned v1).
func planOriginOnWall(wall planWallFrame, offsetMm float64) (float64, float64) {
	switch planCardinalYaw(wall.angleDeg) {
	case 90:
		return wall.start[0], wall.start[1] + offsetMm
	case 270:
		return wall.start[0], wall.start[1] - offsetMm
	case 180:
		return wall.start[0] - offsetMm, wall.start[1]
	}
	return wall.start[0] + offsetMm, wall.start[1]
}

// planRevisionFootprints places the pinned revision's items with their own
// design transforms, free in plan. With SketchUp walls, the explicit rule of
// planAttachRevisionFootprintsToWalls then attaches the units that stand
// against one; never a nearest-wall guess.
func planRevisionFootprints(src *storage.PlanSceneSource, spaces []string) ([]openapi.PlanFurnitureFootprint, []openapi.PlanSceneWarning) {
	spaceIDs := map[string]bool{}
	for _, space := range spaces {
		spaceIDs[space] = true
	}
	out := []openapi.PlanFurnitureFootprint{}
	warnings := []openapi.PlanSceneWarning{}
	unplaced := func(unit storage.PlanSceneUnit, reason string) {
		id := unit.FurnitureInstanceID
		warnings = append(warnings, openapi.PlanSceneWarning{
			Code: openapi.PlanSceneWarningCodeFurnitureUnplaced, FurnitureInstanceId: &id,
			Message: fmt.Sprintf("«%s» no se puede dibujar en el plano: %s.", unit.Label, reason),
		})
	}
	for _, unit := range src.Units {
		if unit.Transform == nil {
			unplaced(unit, "la revisión no trae su posición")
			continue
		}
		if unit.WidthMm <= 0 || unit.DepthMm <= 0 || unit.HeightMm <= 0 {
			unplaced(unit, "no tiene medidas resueltas")
			continue
		}
		spaceID := unit.RoomID
		if !spaceIDs[spaceID] {
			if len(spaces) != 1 {
				unplaced(unit, "su ambiente no existe en el plano")
				continue
			}
			spaceID = spaces[0]
		}
		elevation := openapi.PlanFootprintElevationFloor
		switch unit.FurnitureType {
		case "superior":
			elevation = openapi.PlanFootprintElevationWall
		case "columna":
			elevation = openapi.PlanFootprintElevationTall
		}
		t := unit.Transform.TranslationMm
		footprint := openapi.PlanFurnitureFootprint{
			FurnitureInstanceId: unit.FurnitureInstanceID, CommercialCode: unit.CommercialCode, Label: unit.Label,
			SpaceId: spaceID, Placement: openapi.PlanFootprintPlacementFree,
			FootprintMm: openapi.PlanFootprintSize{WidthMm: float64(unit.WidthMm), DepthMm: float64(unit.DepthMm), HeightMm: float64(unit.HeightMm)},
			Transform:   openapi.PlanFootprintTransform{TranslationMm: []float64{t[0], t[1], t[2]}, YawDeg: unit.Transform.RotationDeg[2]},
			Elevation:   elevation,
		}
		// #1665: a floor or tall unit's plinth is the height its box stands
		// at in the revision (the same rule the draft uses for clearance).
		if elevation != openapi.PlanFootprintElevationWall && t[2] >= 0 {
			plinth := math.Round(t[2]*10) / 10
			footprint.PlinthMm = &plinth
		}
		out = append(out, footprint)
	}
	return out, warnings
}
