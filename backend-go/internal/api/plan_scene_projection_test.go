package api

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	openapi "github.com/tiagofur/muebles-backend/internal/api/openapi/generated"
	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/domain/engine"
	"github.com/tiagofur/muebles-backend/internal/storage"
)

// #1665 PS-2 — the plan scene projection (pure) and its endpoint (stub
// store). The PostgreSQL proofs (RLS, real revision pinning) live in
// internal/storage/plan_scene_test.go.

const (
	planProjectID  = "6a000000-0000-4000-8000-000000000001"
	planRevisionID = "6b000000-0000-4000-8000-000000000001"
	planLineA      = "6c000000-0000-4000-8000-00000000000a"
	planLineB      = "6c000000-0000-4000-8000-00000000000b"
)

func planFI(n string) string { return "6d000000-0000-4000-8000-00000000000" + n }

// An L kitchen: wall A along +X (3000), wall B chained along +Y (2400) with a
// door; line A has three units (two on A, one free island) and line B one
// wall cabinet; a fifth unit is not placed.
const planLLayout = `{
  "spaces": [{
    "id": "space-cocina", "name": "Cocina",
    "walls": [
      {"id": "wall-a", "lengthMm": 3000, "angleDeg": 0},
      {"id": "wall-b", "lengthMm": 2400, "angleDeg": 90, "openings": [{"id": "door-1", "kind": "door", "offsetMm": 1500, "widthMm": 800}]}
    ],
    "placements": [
      {"itemId": "` + planLineA + `", "instanceIndex": 0, "wallId": "wall-a", "offsetMm": 0, "elevation": "floor"},
      {"itemId": "` + planLineA + `", "instanceIndex": 1, "wallId": "wall-b", "offsetMm": 600, "elevation": "floor", "baseClearanceMm": 120},
      {"itemId": "` + planLineA + `", "instanceIndex": 2, "wallId": "", "offsetMm": 0, "elevation": "floor", "mode": "free", "freeXMm": 900, "freeYMm": 1400, "freeYawDeg": 92},
      {"itemId": "` + planLineB + `", "instanceIndex": 0, "wallId": "wall-a", "offsetMm": 0, "elevation": "wall"},
      {"itemId": "6c000000-0000-4000-8000-0000000000ff", "instanceIndex": 0, "wallId": "wall-a", "offsetMm": 0, "elevation": "floor"}
    ]
  }],
  "activeSpaceId": "space-cocina",
  "baseClearanceMm": 100,
  "wallCabinetZMm": 1450
}`

func planDraftSource() *storage.PlanSceneSource {
	unit := func(fi, line string, index int, typ string, w, h, d int) storage.PlanSceneUnit {
		return storage.PlanSceneUnit{FurnitureInstanceID: planFI(fi), QuoteLineID: line, InstanceIndex: index,
			CommercialCode: "BAJ-600", Label: "Bajo " + fi, FurnitureType: typ, WidthMm: w, HeightMm: h, DepthMm: d}
	}
	return &storage.PlanSceneSource{
		ProjectID:       planProjectID,
		KitchenLayout:   json.RawMessage(planLLayout),
		LayoutUpdatedAt: time.Date(2026, 11, 20, 15, 0, 0, 0, time.UTC),
		Units: []storage.PlanSceneUnit{
			unit("1", planLineA, 0, "inferior", 600, 720, 560),
			unit("2", planLineA, 1, "inferior", 800, 720, 560),
			unit("3", planLineA, 2, "inferior", 1800, 900, 900),
			unit("4", planLineB, 0, "superior", 600, 700, 350),
			unit("5", planLineB, 1, "inferior", 600, 720, 560),
		},
	}
}

func footprintOf(t *testing.T, scene openapi.PlanScene, fi string) openapi.PlanFurnitureFootprint {
	t.Helper()
	for _, footprint := range scene.Furniture {
		if footprint.FurnitureInstanceId == planFI(fi) {
			return footprint
		}
	}
	t.Fatalf("footprint %s missing: %+v", fi, scene.Furniture)
	return openapi.PlanFurnitureFootprint{}
}

func TestProjectPlanSceneDraftFromProyectar(t *testing.T) {
	scene, err := ProjectPlanScene(planDraftSource())
	if err != nil {
		t.Fatal(err)
	}
	if issues := PlanSceneIssues(scene); len(issues) != 0 {
		t.Fatalf("draft scene must pass the integrity guard, got %v", issues)
	}
	if !scene.IsDraft || scene.DesignRevisionId != nil || scene.RoomGeometry.Provenance.Source != openapi.RoomGeometrySourceProyectar ||
		scene.RoomGeometry.Provenance.MeasureIntent != openapi.RoomMeasureIntentPreliminary ||
		scene.RoomGeometry.Provenance.CapturedAt != "2026-11-20T15:00:00Z" {
		t.Fatalf("draft provenance drifted: %+v", scene.RoomGeometry.Provenance)
	}
	space := scene.RoomGeometry.Spaces[0]
	if len(space.Walls) != 2 || space.Walls[1].Start[0] != 3000 || space.Walls[1].Start[1] != 0 ||
		space.Walls[1].End[0] != 3000 || space.Walls[1].End[1] != 2400 || space.Walls[1].FaceSide != openapi.RoomWallFaceSideLeft {
		t.Fatalf("walls must chain like resolveWallFrames: %+v", space.Walls)
	}
	if door := space.Openings[0]; door.WallId != "wall-b" || door.HeightMm != 2100 || door.SillMm != 0 {
		t.Fatalf("the door takes the kind defaults: %+v", door)
	}

	a := footprintOf(t, scene, "1")
	if a.Placement != openapi.PlanFootprintPlacementWall || *a.WallId != "wall-a" || a.Transform.YawDeg != 0 ||
		a.Transform.TranslationMm[0] != 0 || a.Transform.TranslationMm[2] != 100 || *a.PlinthMm != 100 {
		t.Fatalf("unit on wall A drifted: %+v", a)
	}
	b := footprintOf(t, scene, "2")
	if b.Transform.YawDeg != 90 || b.Transform.TranslationMm[0] != 3000 || b.Transform.TranslationMm[1] != 600 ||
		b.Transform.TranslationMm[2] != 120 || *b.PlinthMm != 120 {
		t.Fatalf("unit on wall B (own plinth) drifted: %+v", b)
	}
	island := footprintOf(t, scene, "3")
	if island.Placement != openapi.PlanFootprintPlacementFree || island.WallId != nil || island.Transform.YawDeg != 90 ||
		island.Transform.TranslationMm[0] != 900 || island.FootprintMm.WidthMm != 1800 {
		t.Fatalf("free island drifted: %+v", island)
	}
	wallCabinet := footprintOf(t, scene, "4")
	if wallCabinet.Elevation != openapi.PlanFootprintElevationWall || wallCabinet.Transform.TranslationMm[2] != 1450 || wallCabinet.PlinthMm != nil {
		t.Fatalf("wall cabinet drifted: %+v", wallCabinet)
	}
	if len(scene.Furniture) != 4 {
		t.Fatalf("a placement without a physical unit is never drawn: %+v", scene.Furniture)
	}
	if len(scene.Warnings) != 1 || scene.Warnings[0].Code != openapi.PlanSceneWarningCodeFurnitureUnplaced ||
		*scene.Warnings[0].FurnitureInstanceId != planFI("5") {
		t.Fatalf("the unplaced unit must be reported: %+v", scene.Warnings)
	}
}

func TestProjectPlanSceneLegacyLayoutIsOneKitchen(t *testing.T) {
	src := planDraftSource()
	src.KitchenLayout = json.RawMessage(`{"walls": [{"id": "w1", "lengthMm": 2400, "angleDeg": 0}], "placements": []}`)
	scene, err := ProjectPlanScene(src)
	if err != nil {
		t.Fatal(err)
	}
	if len(scene.RoomGeometry.Spaces) != 1 || scene.RoomGeometry.Spaces[0].SpaceId != "space-main" || scene.RoomGeometry.Spaces[0].Name != "Cocina" {
		t.Fatalf("legacy plan must become the default space: %+v", scene.RoomGeometry.Spaces)
	}
}

func TestProjectPlanScenePinnedRevision(t *testing.T) {
	src := planDraftSource()
	src.DesignRevisionID = planRevisionID
	src.RevisionPublishedAt = time.Date(2026, 11, 25, 9, 0, 0, 0, time.UTC)
	src.Units = []storage.PlanSceneUnit{
		{FurnitureInstanceID: planFI("1"), CommercialCode: "BAJ-600", Label: "Bajo", FurnitureType: "inferior", WidthMm: 600, HeightMm: 720, DepthMm: 560,
			Transform: &domain.Transform3D{TranslationMm: [3]float64{0, 0, 0}}, RoomID: "space-cocina"},
		{FurnitureInstanceID: planFI("2"), CommercialCode: "ALA-600", Label: "Alacena", FurnitureType: "superior", WidthMm: 600, HeightMm: 700, DepthMm: 350,
			Transform: &domain.Transform3D{TranslationMm: [3]float64{3000, 600, 1450}, RotationDeg: [3]float64{0, 0, 90}}},
		{FurnitureInstanceID: planFI("3"), Label: "Sin posición", WidthMm: 600, HeightMm: 720, DepthMm: 560},
	}
	scene, err := ProjectPlanScene(src)
	if err != nil {
		t.Fatal(err)
	}
	if issues := PlanSceneIssues(scene); len(issues) != 0 {
		t.Fatalf("pinned scene must pass the integrity guard, got %v", issues)
	}
	if scene.IsDraft || scene.DesignRevisionId == nil || *scene.DesignRevisionId != planRevisionID ||
		scene.RoomGeometry.Provenance.CapturedAt != "2026-11-25T09:00:00Z" {
		t.Fatalf("pinned scene drifted: draft=%v rev=%v prov=%+v", scene.IsDraft, scene.DesignRevisionId, scene.RoomGeometry.Provenance)
	}
	wallCabinet := footprintOf(t, scene, "2")
	if wallCabinet.Placement != openapi.PlanFootprintPlacementFree || wallCabinet.WallId != nil || wallCabinet.Elevation != openapi.PlanFootprintElevationWall ||
		wallCabinet.Transform.YawDeg != 90 || wallCabinet.SpaceId != "space-cocina" {
		t.Fatalf("revision unit drifted (never a guessed wall): %+v", wallCabinet)
	}
	if len(scene.Furniture) != 2 || len(scene.Warnings) != 1 || *scene.Warnings[0].FurnitureInstanceId != planFI("3") {
		t.Fatalf("a revision unit without position is reported, not drawn: furniture=%+v warnings=%+v", scene.Furniture, scene.Warnings)
	}
}

// #1671 PS-8: the projection copies the server-resolved fronts and reports a
// unit whose fronts did not resolve — never a guessed door or drawer.
func TestProjectPlanSceneAttachesServerFronts(t *testing.T) {
	src := planDraftSource()
	src.Units[0].Fronts = []engine.PlanFront{{FrontID: "door-1", Kind: engine.PlanFrontDoorLeft, FromMm: 2, ToMm: 598, BottomMm: 2, TopMm: 718}}
	src.Units[1].Fronts = []engine.PlanFront{
		{FrontID: "drawer-1", Kind: engine.PlanFrontDrawer, FromMm: 2, ToMm: 798, BottomMm: 362, TopMm: 718},
		{FrontID: "drawer-2", Kind: engine.PlanFrontDrawer, FromMm: 2, ToMm: 798, BottomMm: 2, TopMm: 358},
	}
	src.Units[3].FrontsUnresolved = "parámetros inválidos"
	scene, err := ProjectPlanScene(src)
	if err != nil {
		t.Fatal(err)
	}
	if issues := PlanSceneIssues(scene); len(issues) != 0 {
		t.Fatalf("scene with fronts must pass the integrity guard, got %v", issues)
	}
	door := footprintOf(t, scene, "1")
	if len(door.Fronts) != 1 || door.Fronts[0].Kind != openapi.PlanFrontKindDoorLeft || door.Fronts[0].FrontId != "door-1" || door.Fronts[0].ToMm != 598 {
		t.Fatalf("door front drifted: %+v", door.Fronts)
	}
	if drawers := footprintOf(t, scene, "2").Fronts; len(drawers) != 2 || drawers[1].Kind != openapi.PlanFrontKindDrawer {
		t.Fatalf("drawer stack drifted: %+v", drawers)
	}
	if island := footprintOf(t, scene, "3"); island.Fronts != nil {
		t.Fatalf("a unit without resolved leaves draws none: %+v", island.Fronts)
	}
	wallCabinet := footprintOf(t, scene, "4")
	if wallCabinet.Fronts != nil {
		t.Fatalf("unresolved fronts are never drawn: %+v", wallCabinet.Fronts)
	}
	found := false
	for _, w := range scene.Warnings {
		if w.Code == openapi.PlanSceneWarningCodeFrontsUnresolved && *w.FurnitureInstanceId == planFI("4") {
			found = true
		}
	}
	if !found {
		t.Fatalf("unresolved fronts must be reported: %+v", scene.Warnings)
	}
}

func planSceneRequest(path string) *http.Request {
	req := httptest.NewRequest(http.MethodGet, path, nil)
	req.SetPathValue("projectId", strings.Split(strings.TrimPrefix(path, "/api/projects/"), "/")[0])
	return withClaims(req, "user-plan", string(domain.RoleAdmin))
}

func TestHandleProjectPlanScene(t *testing.T) {
	t.Run("draft", func(t *testing.T) {
		store := &stubStore{planSceneSource: planDraftSource()}
		rr := httptest.NewRecorder()
		(&Server{Store: store}).HandleProjectPlanScene(rr, planSceneRequest("/api/projects/"+planProjectID+"/plan-scene"))
		if rr.Code != http.StatusOK {
			t.Fatalf("status = %d (%s)", rr.Code, rr.Body.String())
		}
		var scene openapi.PlanScene
		if err := json.Unmarshal(rr.Body.Bytes(), &scene); err != nil || !scene.IsDraft || store.planSceneArgs != [2]string{planProjectID, ""} {
			t.Fatalf("draft answer drifted: err=%v args=%v", err, store.planSceneArgs)
		}
	})
	t.Run("pinned revision passes the exact id", func(t *testing.T) {
		src := planDraftSource()
		src.DesignRevisionID, src.Units = planRevisionID, nil
		store := &stubStore{planSceneSource: src}
		rr := httptest.NewRecorder()
		(&Server{Store: store}).HandleProjectPlanScene(rr, planSceneRequest("/api/projects/"+planProjectID+"/plan-scene?designRevisionId="+planRevisionID))
		if rr.Code != http.StatusOK || store.planSceneArgs[1] != planRevisionID {
			t.Fatalf("status = %d args=%v (%s)", rr.Code, store.planSceneArgs, rr.Body.String())
		}
	})
	for name, tc := range map[string]struct {
		path string
		err  error
		want int
	}{
		"project not visible (cross tenant)": {"/api/projects/" + planProjectID + "/plan-scene", storage.ErrPlanSceneProjectNotFound, http.StatusNotFound},
		"unknown or foreign revision":        {"/api/projects/" + planProjectID + "/plan-scene?designRevisionId=" + planRevisionID, domain.ErrDesignRevisionNotFound, http.StatusNotFound},
		"malformed revision id":              {"/api/projects/" + planProjectID + "/plan-scene?designRevisionId=latest", nil, http.StatusBadRequest},
		"empty revision id is not the draft": {"/api/projects/" + planProjectID + "/plan-scene?designRevisionId=", nil, http.StatusBadRequest},
	} {
		t.Run(name, func(t *testing.T) {
			store := &stubStore{planSceneErr: tc.err, planSceneSource: planDraftSource()}
			rr := httptest.NewRecorder()
			(&Server{Store: store}).HandleProjectPlanScene(rr, planSceneRequest(tc.path))
			if rr.Code != tc.want {
				t.Fatalf("status = %d, want %d (%s)", rr.Code, tc.want, rr.Body.String())
			}
		})
	}
	t.Run("an inconsistent stored plan is reported, not rendered", func(t *testing.T) {
		src := planDraftSource()
		src.KitchenLayout = json.RawMessage(`{"spaces":[{"id":"s","name":"C","walls":[{"id":"w","lengthMm":2000,"angleDeg":0},{"id":"w","lengthMm":2000,"angleDeg":90}],"placements":[]}]}`)
		rr := httptest.NewRecorder()
		(&Server{Store: &stubStore{planSceneSource: src}}).HandleProjectPlanScene(rr, planSceneRequest("/api/projects/"+planProjectID+"/plan-scene"))
		if rr.Code != http.StatusConflict || !strings.Contains(rr.Body.String(), "DUPLICATE_ID") {
			t.Fatalf("status = %d (%s)", rr.Code, rr.Body.String())
		}
		var envelope openapi.ApiError
		if err := json.Unmarshal(rr.Body.Bytes(), &envelope); err != nil {
			t.Fatal(err)
		}
		issues, _ := envelope.Details["planSceneIssues"].([]any)
		if len(issues) != 1 || issues[0] != "DUPLICATE_ID" {
			t.Fatalf("the 409 must carry the issue codes in details.planSceneIssues: %+v", envelope.Details)
		}
	})
}
