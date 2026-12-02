package api

import (
	"encoding/json"
	"strings"
	"testing"
	"time"

	openapi "github.com/tiagofur/muebles-backend/internal/api/openapi/generated"
	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/storage"
)

// #1676 PS-13 — SketchUp walls vs the approved field measures of the survey.
// Golden L: wall-a 3000 mm, wall-b 2400 mm.

func planSketchUpSource(t *testing.T) *storage.PlanSceneSource {
	t.Helper()
	raw, _ := json.Marshal(fixtureRoomGeometry(t, "L"))
	src := planDraftSource()
	src.DesignRevisionID = planRevisionID
	src.RevisionPublishedAt = time.Date(2026, 11, 25, 9, 0, 0, 0, time.UTC)
	src.RevisionRoomGeometry = raw
	src.Units = []storage.PlanSceneUnit{}
	return src
}

func fieldLength(wallID string, mm float64, intent domain.MeasureIntent) storage.PlanSurveyWallLength {
	return storage.PlanSurveyWallLength{Intent: intent, SurveyWallLength: domain.SurveyWallLength{
		WallSource: "sketchup", PlanSpaceID: "space-cocina", PlanWallID: wallID, LengthMm: mm,
	}}
}

func TestPlanSceneWarnsWhenAFieldMeasureExceedsTheTolerance(t *testing.T) {
	src := planSketchUpSource(t)
	src.SurveyWallLengths = []storage.PlanSurveyWallLength{
		fieldLength("wall-a", 2985, domain.MeasureIntentApproved),    // 15 mm off → warning
		fieldLength("wall-b", 2405, domain.MeasureIntentFabrication), // exactly at tolerance → fine
		fieldLength("wall-gone", 1000, domain.MeasureIntentApproved), // wall not in this scene → nothing to compare
	}
	scene, err := ProjectPlanScene(src)
	if err != nil {
		t.Fatal(err)
	}
	if issues := PlanSceneIssues(scene); len(issues) != 0 {
		t.Fatalf("issues %v", issues)
	}
	got := warningsOf(scene, openapi.PlanSceneWarningCodeMeasureMismatch)
	if len(got) != 1 {
		t.Fatalf("mismatch warnings = %+v", got)
	}
	w := got[0]
	if *w.WallId != "wall-a" || *w.DesignMm != 3000 || *w.MeasuredMm != 2985 || *w.ToleranceMm != 5 {
		t.Fatalf("warning values = wall %v design %v measured %v tol %v", *w.WallId, *w.DesignMm, *w.MeasuredMm, *w.ToleranceMm)
	}
	for _, part := range []string{"muro 1", "«Cocina»", "3000 mm en el diseño", "2985 mm en la medición de obra aprobada", "difieren 15 mm", "±5 mm"} {
		if !strings.Contains(w.Message, part) {
			t.Fatalf("message %q lacks %q", w.Message, part)
		}
	}
	// The plan keeps drawing the design wall: the measure never moves geometry.
	if wall := scene.RoomGeometry.Spaces[0].Walls[0]; wall.End[0] != 3000 {
		t.Fatalf("design wall changed: %+v", wall)
	}
}

func TestPlanSceneIgnoresFieldMeasuresWithoutSketchUpWalls(t *testing.T) {
	// The draft draws Proyectar walls: a SketchUp measure has nothing to reconcile.
	src := planDraftSource()
	src.SurveyWallLengths = []storage.PlanSurveyWallLength{fieldLength("wall-a", 1000, domain.MeasureIntentApproved)}
	scene, err := ProjectPlanScene(src)
	if err != nil {
		t.Fatal(err)
	}
	if got := warningsOf(scene, openapi.PlanSceneWarningCodeMeasureMismatch); len(got) != 0 {
		t.Fatalf("a Proyectar scene must not reconcile SketchUp measures: %+v", got)
	}
}
