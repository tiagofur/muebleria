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

// #1675 PS-12 — the survey's utilities on the plan: drawn on the walls of
// their own source, explained when they cannot be placed, and a server-side
// warning when one falls behind a cabinet.

func surveyUtility(id, label, kind, source, spaceID, wallID string, offset, height float64) domain.SurveyElement {
	return domain.SurveyElement{ID: id, Kind: domain.SurveyElementUtility, Label: label, Placement: &domain.SurveyUtilityPlacement{
		UtilityKind: kind, WallSource: source, PlanSpaceID: spaceID, PlanWallID: wallID, OffsetMm: offset, MountHeightMm: height,
	}}
}

func warningsOf(scene openapi.PlanScene, code openapi.PlanSceneWarningCode) []openapi.PlanSceneWarning {
	out := []openapi.PlanSceneWarning{}
	for _, w := range scene.Warnings {
		if w.Code == code {
			out = append(out, w)
		}
	}
	return out
}

func TestPlanSceneDrawsSurveyUtilitiesAndWarnsWhenACabinetHidesThem(t *testing.T) {
	src := planDraftSource()
	src.SurveyUtilities = []domain.SurveyElement{
		// Behind the base unit on wall A (offset 0..600, 100..820 mm high).
		surveyUtility("u-agua", "Agua fría tarja", "water_cold", "proyectar", "space-cocina", "wall-a", 300, 450),
		// Between the base top (820) and the wall cabinet bottom (1450): free.
		surveyUtility("u-luz", "Contacto encimera", "power", "proyectar", "space-cocina", "wall-a", 300, 1200),
	}
	scene, err := ProjectPlanScene(src)
	if err != nil {
		t.Fatal(err)
	}
	if issues := PlanSceneIssues(scene); len(issues) != 0 {
		t.Fatalf("a scene with survey utilities must pass the guard, got %v", issues)
	}
	utilities := scene.RoomGeometry.Spaces[0].Utilities
	if len(utilities) != 2 || utilities[0].UtilityId != "u-agua" || *utilities[0].WallId != "wall-a" || *utilities[0].OffsetMm != 300 ||
		utilities[0].HeightMm != 450 || utilities[0].Kind != openapi.RoomUtilityKindWaterCold || utilities[0].Label != "Agua fría tarja" {
		t.Fatalf("utilities = %+v", utilities)
	}
	clashes := warningsOf(scene, openapi.PlanSceneWarningCodeUtilityClash)
	if len(clashes) != 1 || *clashes[0].UtilityId != "u-agua" || *clashes[0].FurnitureInstanceId != planFI("1") ||
		!strings.Contains(clashes[0].Message, "queda detrás de") || !strings.Contains(clashes[0].Message, "450 mm") {
		t.Fatalf("clash warnings = %+v", clashes)
	}
}

func TestPlanSceneExplainsUtilitiesItCannotPlace(t *testing.T) {
	src := planDraftSource()
	src.SurveyUtilities = []domain.SurveyElement{
		surveyUtility("u-su", "Gas", "gas", "sketchup", "space-cocina", "wall-a", 300, 450),
		surveyUtility("u-gone", "Desagüe", "drain", "proyectar", "space-cocina", "wall-z", 300, 350),
		surveyUtility("u-far", "Datos", "data", "proyectar", "space-cocina", "wall-a", 3500, 300),
	}
	scene, err := ProjectPlanScene(src)
	if err != nil {
		t.Fatal(err)
	}
	if n := len(scene.RoomGeometry.Spaces[0].Utilities); n != 0 {
		t.Fatalf("nothing is placed by guessing, got %d utilities", n)
	}
	unplaced := warningsOf(scene, openapi.PlanSceneWarningCodeUtilityUnplaced)
	if len(unplaced) != 3 {
		t.Fatalf("unplaced = %+v", unplaced)
	}
	for i, want := range []string{"muro de SketchUp y este plano usa los muros de Proyectar", "su muro ya no existe", "fuera del muro"} {
		if !strings.Contains(unplaced[i].Message, want) {
			t.Fatalf("warning %d = %q, want %q", i, unplaced[i].Message, want)
		}
	}
}

func TestPlanScenePlacesSketchUpUtilitiesOnTheRevisionWalls(t *testing.T) {
	raw, _ := json.Marshal(fixtureRoomGeometry(t, "L"))
	src := planDraftSource()
	src.DesignRevisionID = planRevisionID
	src.RevisionPublishedAt = time.Date(2026, 11, 25, 9, 0, 0, 0, time.UTC)
	src.RevisionRoomGeometry = raw
	src.Units = []storage.PlanSceneUnit{}
	src.SurveyUtilities = []domain.SurveyElement{
		surveyUtility("u-b", "Agua caliente", "water_hot", "sketchup", "space-cocina", "wall-b", 1200, 450),
		surveyUtility("u-pr", "Luz", "power", "proyectar", "space-cocina", "wall-a", 300, 1200),
	}
	scene, err := ProjectPlanScene(src)
	if err != nil {
		t.Fatal(err)
	}
	if issues := PlanSceneIssues(scene); len(issues) != 0 {
		t.Fatalf("issues %v", issues)
	}
	// The frozen SketchUp geometry keeps its own utility (util-a1); the survey's joins it.
	utilities := scene.RoomGeometry.Spaces[0].Utilities
	if len(utilities) != 2 || utilities[0].UtilityId != "util-a1" || utilities[1].UtilityId != "u-b" || *utilities[1].WallId != "wall-b" {
		t.Fatalf("utilities = %+v", utilities)
	}
	unplaced := warningsOf(scene, openapi.PlanSceneWarningCodeUtilityUnplaced)
	if len(unplaced) != 1 || *unplaced[0].UtilityId != "u-pr" || !strings.Contains(unplaced[0].Message, "muros de SketchUp") {
		t.Fatalf("unplaced = %+v", unplaced)
	}
}
