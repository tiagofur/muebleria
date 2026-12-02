package api

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"reflect"
	"strings"
	"testing"
	"time"

	openapi "github.com/tiagofur/muebles-backend/internal/api/openapi/generated"
	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/storage"
)

// #1669 PS-6 — the walls SketchUp publishes beside the manifest: checked with
// the plan's integrity rules before staging, and preferred by the plan scene
// of the exact revision they were frozen with.

func fixtureRoomGeometry(t *testing.T, scene string) openapi.RoomGeometry {
	t.Helper()
	raw, err := os.ReadFile("../../../contracts/fixtures/planScene.contract.json")
	if err != nil {
		t.Fatal(err)
	}
	var fixture struct {
		Valid []struct {
			Name  string
			Scene openapi.PlanScene
		} `json:"valid"`
		Invalid []struct {
			Name  string
			Scene openapi.PlanScene
		} `json:"invalid"`
	}
	if err := json.Unmarshal(raw, &fixture); err != nil {
		t.Fatal(err)
	}
	for _, tc := range append(fixture.Valid, fixture.Invalid...) {
		if tc.Name == scene {
			geometry := tc.Scene.RoomGeometry
			geometry.Provenance.Source = openapi.RoomGeometrySourceSketchup
			geometry.Provenance.RevisionRef = nil
			return geometry
		}
	}
	t.Fatalf("fixture %q missing", scene)
	return openapi.RoomGeometry{}
}

func TestRoomGeometryPublishIssues(t *testing.T) {
	valid := fixtureRoomGeometry(t, "L")
	if issues := RoomGeometryPublishIssues(valid); len(issues) != 0 {
		t.Fatalf("the L fixture drawn in SketchUp must stage, got %v", issues)
	}
	proyectar := valid
	proyectar.Provenance.Source = openapi.RoomGeometrySourceProyectar
	ref := "53000000-0000-0000-0000-000000000001"
	withRef := valid
	withRef.Provenance.RevisionRef = &ref
	for name, tc := range map[string]struct {
		geometry openapi.RoomGeometry
		want     []string
	}{
		"not from SketchUp":       {proyectar, []string{RoomGeometryIssueSource}},
		"names a revision":        {withRef, []string{RoomGeometryIssueRevisionRef}},
		"duplicate wall ids":      {fixtureRoomGeometry(t, "ids de muro repetidos"), []string{PlanSceneIssueDuplicateID}},
		"opening out of its wall": {fixtureRoomGeometry(t, "vano que se sale del muro"), []string{PlanSceneIssueOpeningOutOfWall}},
	} {
		if got := RoomGeometryPublishIssues(tc.geometry); !reflect.DeepEqual(got, tc.want) {
			t.Fatalf("%s: issues = %v, want %v", name, got, tc.want)
		}
	}
}

func TestHandleDesignPublishPrepare_RoomGeometryChannel(t *testing.T) {
	geometry, err := json.Marshal(fixtureRoomGeometry(t, "L"))
	if err != nil {
		t.Fatal(err)
	}
	store := &stubStore{}
	srv := &Server{Store: store}
	rr := httptest.NewRecorder()
	srv.HandleDesignPublishPrepare(rr, publishRequest(http.MethodPost, "/api/designs/"+designTestDesignID+"/publish:prepare",
		`{"manifest":`+publishManifestJSON(designTestInstanceID)+`,"room_geometry":`+string(geometry)+`}`, string(domain.RoleVendedor)))
	if rr.Code != http.StatusCreated {
		t.Fatalf("status = %d, want 201 (%s)", rr.Code, rr.Body.String())
	}
	cmd := store.prepareDesignPublishCmd
	if cmd == nil || !strings.Contains(string(cmd.RoomGeometry), `"wall-b"`) {
		t.Fatalf("the walls must reach the store beside the manifest: %+v", cmd)
	}
	if len(cmd.Manifest.Items) != 1 {
		t.Fatalf("the manifest stays the furniture manifest: %+v", cmd.Manifest)
	}

	// Without walls: nothing staged.
	store = &stubStore{}
	srv = &Server{Store: store}
	rr = httptest.NewRecorder()
	srv.HandleDesignPublishPrepare(rr, publishRequest(http.MethodPost, "/api/designs/"+designTestDesignID+"/publish:prepare",
		`{"manifest":`+publishManifestJSON(designTestInstanceID)+`}`, string(domain.RoleVendedor)))
	if rr.Code != http.StatusCreated || store.prepareDesignPublishCmd.RoomGeometry != nil {
		t.Fatalf("publish without walls: status %d, geometry %s", rr.Code, store.prepareDesignPublishCmd.RoomGeometry)
	}

	// Invalid walls: rejected before staging, with the codes.
	bad, _ := json.Marshal(fixtureRoomGeometry(t, "ids de muro repetidos"))
	store = &stubStore{}
	srv = &Server{Store: store}
	rr = httptest.NewRecorder()
	srv.HandleDesignPublishPrepare(rr, publishRequest(http.MethodPost, "/api/designs/"+designTestDesignID+"/publish:prepare",
		`{"manifest":`+publishManifestJSON(designTestInstanceID)+`,"room_geometry":`+string(bad)+`}`, string(domain.RoleVendedor)))
	if rr.Code != http.StatusBadRequest || !strings.Contains(rr.Body.String(), `"roomGeometryIssues":["DUPLICATE_ID"]`) {
		t.Fatalf("invalid walls: status %d body %s", rr.Code, rr.Body.String())
	}
	if store.prepareDesignPublishCmd != nil {
		t.Fatal("invalid walls must never be staged")
	}
}

func TestProjectPlanScenePrefersRevisionRoomGeometry(t *testing.T) {
	geometry := fixtureRoomGeometry(t, "L")
	raw, _ := json.Marshal(geometry)
	src := planDraftSource() // Proyectar has its own (different) plan
	src.DesignRevisionID = planRevisionID
	src.RevisionPublishedAt = time.Date(2026, 11, 25, 9, 0, 0, 0, time.UTC)
	src.RevisionRoomGeometry = raw
	src.Units = []storage.PlanSceneUnit{
		{FurnitureInstanceID: planFI("1"), CommercialCode: "BAJ-600", Label: "Bajo", FurnitureType: "inferior", WidthMm: 600, HeightMm: 720, DepthMm: 560,
			Transform: &domain.Transform3D{TranslationMm: [3]float64{0, 0, 100}}, RoomID: "space-cocina"},
	}
	scene, err := ProjectPlanScene(src)
	if err != nil {
		t.Fatal(err)
	}
	if issues := PlanSceneIssues(scene); len(issues) != 0 {
		t.Fatalf("a revision with SketchUp walls must pass the guard, got %v", issues)
	}
	p := scene.RoomGeometry.Provenance
	if p.Source != openapi.RoomGeometrySourceSketchup || p.RevisionRef == nil || *p.RevisionRef != planRevisionID || p.MeasureIntent != geometry.Provenance.MeasureIntent {
		t.Fatalf("provenance = %+v, want SketchUp stamped with the exact revision", p)
	}
	if len(scene.RoomGeometry.Spaces) != 1 || scene.RoomGeometry.Spaces[0].Walls[1].WallId != "wall-b" || scene.RoomGeometry.Spaces[0].Walls[0].End[0] != 3000 {
		t.Fatalf("the SketchUp walls must replace the Proyectar plan: %+v", scene.RoomGeometry.Spaces)
	}
	// #1665: its back stands on wall A's room face, so the explicit rule attaches it.
	if len(scene.Furniture) != 1 || scene.Furniture[0].SpaceId != "space-cocina" || scene.Furniture[0].Placement != openapi.PlanFootprintPlacementWall ||
		*scene.Furniture[0].WallId != "wall-a" || scene.Furniture[0].Transform.TranslationMm[0] != 0 || *scene.Furniture[0].PlinthMm != 100 {
		t.Fatalf("revision units keep their own transforms in the SketchUp frame: %+v", scene.Furniture)
	}

	// A draft never uses a revision's walls.
	draft := planDraftSource()
	draft.RevisionRoomGeometry = raw
	draftScene, err := ProjectPlanScene(draft)
	if err != nil {
		t.Fatal(err)
	}
	if draftScene.RoomGeometry.Provenance.Source != openapi.RoomGeometrySourceProyectar {
		t.Fatalf("the draft stays on the Proyectar plan: %+v", draftScene.RoomGeometry.Provenance)
	}
}
