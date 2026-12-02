package api

// #1675 PS-12 (ADR-0011) — the site survey's utility points on the plan.
// A utility names its wall explicitly (Proyectar or SketchUp wall, space and
// wall ids): it is drawn only on a scene whose walls come from that source
// and still contain that wall — otherwise the plan says why, never a guess.
// The server also warns when a utility falls behind or inside a cabinet,
// from the footprints and heights it resolved itself. Site data only.

import (
	"fmt"
	"math"

	openapi "github.com/tiagofur/muebles-backend/internal/api/openapi/generated"
	"github.com/tiagofur/muebles-backend/internal/domain"
)

const (
	// planUtilityClashDepthMm: a utility this far behind a cabinet's back
	// (the wall face gap) still counts as hidden by it.
	planUtilityClashDepthMm = 50.0
	planUtilityOffsetTolMm  = 0.5
)

var planUtilitySourceCopy = map[string]string{"proyectar": "Proyectar", "sketchup": "SketchUp"}

var planUtilityKindCopy = map[string]string{
	"water_cold": "agua fría", "water_hot": "agua caliente", "drain": "desagüe",
	"power": "luz", "gas": "gas", "data": "datos",
}

func planAttachSurveyUtilities(scene *openapi.PlanScene, utilities []domain.SurveyElement) {
	if len(utilities) == 0 {
		return
	}
	source := "proyectar"
	if scene.RoomGeometry.Provenance.Source == openapi.RoomGeometrySourceSketchup {
		source = "sketchup"
	}
	unplaced := func(el domain.SurveyElement, reason string) {
		id := el.ID
		scene.Warnings = append(scene.Warnings, openapi.PlanSceneWarning{
			Code: openapi.PlanSceneWarningCodeUtilityUnplaced, UtilityId: &id,
			Message: fmt.Sprintf("El servicio «%s» no se puede ubicar en este plano: %s.", el.Label, reason),
		})
	}
	for _, el := range utilities {
		p := el.Placement
		if p.WallSource != source {
			unplaced(el, fmt.Sprintf("está en un muro de %s y este plano usa los muros de %s",
				planUtilitySourceCopy[p.WallSource], planUtilitySourceCopy[source]))
			continue
		}
		spaceIdx, wall := planFindWall(scene, p.PlanSpaceID, p.PlanWallID)
		if wall == nil {
			unplaced(el, "su muro ya no existe")
			continue
		}
		length := math.Hypot(wall.End[0]-wall.Start[0], wall.End[1]-wall.Start[1])
		if p.OffsetMm > length+planUtilityOffsetTolMm {
			unplaced(el, "su distancia queda fuera del muro")
			continue
		}
		wallID := wall.WallId
		offset := p.OffsetMm
		scene.RoomGeometry.Spaces[spaceIdx].Utilities = append(scene.RoomGeometry.Spaces[spaceIdx].Utilities, openapi.RoomUtility{
			UtilityId: el.ID, Kind: openapi.RoomUtilityKind(p.UtilityKind), WallId: &wallID, OffsetMm: &offset,
			HeightMm: p.MountHeightMm, Label: el.Label,
		})
		point := [2]float64{
			wall.Start[0] + (wall.End[0]-wall.Start[0])/length*offset,
			wall.Start[1] + (wall.End[1]-wall.Start[1])/length*offset,
		}
		planWarnUtilityClashes(scene, el, scene.RoomGeometry.Spaces[spaceIdx].SpaceId, point)
	}
}

func planFindWall(scene *openapi.PlanScene, spaceID, wallID string) (int, *openapi.RoomWall) {
	for i := range scene.RoomGeometry.Spaces {
		if scene.RoomGeometry.Spaces[i].SpaceId != spaceID {
			continue
		}
		for j := range scene.RoomGeometry.Spaces[i].Walls {
			if scene.RoomGeometry.Spaces[i].Walls[j].WallId == wallID {
				return i, &scene.RoomGeometry.Spaces[i].Walls[j]
			}
		}
	}
	return -1, nil
}

// planWarnUtilityClashes: the utility point (plan mm, at its mount height)
// lies within a cabinet's footprint — between its back (minus the wall gap)
// and its front, across its width and between its bottom and top.
func planWarnUtilityClashes(scene *openapi.PlanScene, el domain.SurveyElement, spaceID string, point [2]float64) {
	height := el.Placement.MountHeightMm
	for _, f := range scene.Furniture {
		if f.SpaceId != spaceID || len(f.Transform.TranslationMm) != 3 {
			continue
		}
		t := f.Transform.TranslationMm
		rad := f.Transform.YawDeg * math.Pi / 180
		dx, dy := point[0]-t[0], point[1]-t[1]
		localX := dx*math.Cos(rad) + dy*math.Sin(rad)
		localY := -dx*math.Sin(rad) + dy*math.Cos(rad)
		size := f.FootprintMm
		inside := localX >= -planUtilityOffsetTolMm && localX <= size.WidthMm+planUtilityOffsetTolMm &&
			localY >= -planUtilityClashDepthMm && localY <= size.DepthMm &&
			height >= t[2] && height <= t[2]+size.HeightMm
		if !inside {
			continue
		}
		utilityID, furnitureID := el.ID, f.FurnitureInstanceId
		scene.Warnings = append(scene.Warnings, openapi.PlanSceneWarning{
			Code: openapi.PlanSceneWarningCodeUtilityClash, UtilityId: &utilityID, FurnitureInstanceId: &furnitureID,
			Message: fmt.Sprintf("El servicio «%s» (%s, a %.0f mm del piso) queda detrás de «%s»: revisá el paso o el recorte.",
				el.Label, planUtilityKindCopy[el.Placement.UtilityKind], height, f.Label),
		})
	}
}
