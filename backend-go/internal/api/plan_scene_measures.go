package api

// #1676 PS-13 (ADR-0011 §6) — field measure vs design. When the scene's walls
// come from SketchUp, each wall the site survey measured with approved or
// fabrication intent is compared with its drawn length; a difference above
// the tolerance is a visible MEASURE_MISMATCH warning with both values and
// the tolerance. Never a silent mix: the plan keeps drawing the design wall,
// and the warning never blocks a release (no lifecycle rule reads it).

import (
	"fmt"
	"math"
	"strings"

	openapi "github.com/tiagofur/muebles-backend/internal/api/openapi/generated"
	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/storage"
)

// planMeasureToleranceMm: owner decision (2026-12-02) — more than 5 mm already
// changes fillers and countertops in a fitted kitchen.
const planMeasureToleranceMm = 5.0

var planMeasureIntentCopy = map[domain.MeasureIntent]string{
	domain.MeasureIntentApproved:    "aprobada",
	domain.MeasureIntentFabrication: "congelada para fabricación",
}

func planWarnMeasureMismatches(scene *openapi.PlanScene, lengths []storage.PlanSurveyWallLength) {
	if len(lengths) == 0 || scene.RoomGeometry.Provenance.Source != openapi.RoomGeometrySourceSketchup {
		return
	}
	for _, wl := range lengths {
		if wl.WallSource != "sketchup" {
			continue
		}
		spaceIdx, wall := planFindWall(scene, wl.PlanSpaceID, wl.PlanWallID)
		if wall == nil {
			// A measure of a wall this scene no longer has: nothing to compare.
			continue
		}
		design := math.Round(math.Hypot(wall.End[0]-wall.Start[0], wall.End[1]-wall.Start[1])*10) / 10
		measured := wl.LengthMm
		diff := math.Abs(design - measured)
		if diff <= planMeasureToleranceMm {
			continue
		}
		space := scene.RoomGeometry.Spaces[spaceIdx]
		wallID, tol := wall.WallId, planMeasureToleranceMm
		scene.Warnings = append(scene.Warnings, openapi.PlanSceneWarning{
			Code: openapi.PlanSceneWarningCodeMeasureMismatch, WallId: &wallID,
			DesignMm: &design, MeasuredMm: &measured, ToleranceMm: &tol,
			Message: fmt.Sprintf("El %s de «%s» mide %s mm en el diseño y %s mm en la medición de obra %s: difieren %s mm (tolerancia ±%s mm).",
				planWallLabel(space, wallID), space.Name, planMm(design), planMm(measured),
				planMeasureIntentCopy[wl.Intent], planMm(diff), planMm(tol)),
		})
	}
}

// planWallLabel: «muro N», the wall's position in its space — the same label
// the survey uses to pick SketchUp walls (they carry no name).
func planWallLabel(space openapi.RoomSpace, wallID string) string {
	for i, w := range space.Walls {
		if w.WallId == wallID {
			return fmt.Sprintf("muro %d", i+1)
		}
	}
	return "muro"
}

// planMm prints mm with at most one decimal, es-MX style («2985», «12,5»).
func planMm(v float64) string {
	s := fmt.Sprintf("%.1f", math.Round(v*10)/10)
	s = strings.TrimSuffix(s, ".0")
	return strings.Replace(s, ".", ",", 1)
}
