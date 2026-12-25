package api

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/tiagofur/muebles-backend/internal/auth"
	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/storage"
)

// #387 / DT-3: Design aggregate and immutable DesignRevision snapshots handler unit tests
// (withClaims + stubStore, no DB): role guard, generated-DTO round-trip, typed error mapping.

const (
	designTestProjectID  = "41000000-0000-0000-0000-000000000001"
	designTestDesignID   = "52000000-0000-0000-0000-000000000001"
	designTestRevisionID = "53000000-0000-0000-0000-000000000001"
	designTestInstanceID = "51000000-0000-0000-0000-0000000000f1"
)

func designRequest(method, target, body, role string) *http.Request {
	var reader *strings.Reader
	if body == "" {
		reader = strings.NewReader("")
	} else {
		reader = strings.NewReader(body)
	}
	req := withClaims(httptest.NewRequest(method, target, reader), "admin-1", role)
	if body != "" {
		req.Header.Set("Content-Type", "application/json")
	}
	req.SetPathValue("projectId", designTestProjectID)
	req.SetPathValue("designId", designTestDesignID)
	req.SetPathValue("revisionId", designTestRevisionID)
	return req
}

func TestHandleProjectDesigns_CreateReturns201(t *testing.T) {
	store := &stubStore{}
	srv := &Server{Store: store}
	req := designRequest(http.MethodPost, "/api/projects/"+designTestProjectID+"/designs",
		`{"name":"Cocina Principal","source_quote_revision_id":"70000000-0000-0000-0000-000000000001"}`,
		string(domain.RoleVendedor))
	rr := httptest.NewRecorder()

	srv.HandleProjectDesigns(rr, req)

	if rr.Code != http.StatusCreated {
		t.Fatalf("status = %d, want 201 (body=%s)", rr.Code, rr.Body.String())
	}
	if store.createDesignCmd == nil {
		t.Fatal("store must receive createDesign command")
	}
	cmd := *store.createDesignCmd
	if cmd.ProjectID != designTestProjectID || cmd.Name != "Cocina Principal" {
		t.Fatalf("command mismatch: %+v", cmd)
	}
	if cmd.SourceQuoteRevisionID != "70000000-0000-0000-0000-000000000001" {
		t.Fatalf("source quote revision id lost: %+v", cmd)
	}
	body := rr.Body.String()
	for _, key := range []string{`"id":"des-1"`, `"project_id":"` + designTestProjectID + `"`, `"name":"Cocina Principal"`, `"status":"active"`} {
		if !strings.Contains(body, key) {
			t.Fatalf("DTO body %s missing %s", body, key)
		}
	}
}

func TestHandleProjectDesigns_DraftPreparationConflictReturns409(t *testing.T) {
	srv := &Server{Store: &stubStore{createDesignErr: storage.ErrDraftUnitPreparationConflict}}
	req := designRequest(http.MethodPost, "/api/projects/"+designTestProjectID+"/designs",
		`{"name":"Concurrent draft"}`, string(domain.RoleVendedor))
	rr := httptest.NewRecorder()

	srv.HandleProjectDesigns(rr, req)

	if rr.Code != http.StatusConflict || !strings.Contains(rr.Body.String(), `"code":"CONFLICT"`) {
		t.Fatalf("draft preparation conflict status=%d body=%s, want typed 409", rr.Code, rr.Body.String())
	}
}

func TestHandleProjectDesigns_CreateRoleGuard(t *testing.T) {
	store := &stubStore{}
	srv := &Server{Store: store}
	req := designRequest(http.MethodPost, "/api/projects/"+designTestProjectID+"/designs",
		`{"name":"Test"}`, string(domain.RoleProduccion))
	rr := httptest.NewRecorder()

	srv.HandleProjectDesigns(rr, req)

	if rr.Code != http.StatusForbidden {
		t.Fatalf("status = %d, want 403 (body=%s)", rr.Code, rr.Body.String())
	}
	if store.createDesignCmd != nil {
		t.Fatal("production role must not create designs")
	}
}

func TestHandleProjectDesigns_ListReturns200(t *testing.T) {
	store := &stubStore{
		designsByID: map[string]domain.Design{
			"des-1": {
				ID:        "des-1",
				ProjectID: designTestProjectID,
				Name:      "Design 1",
				Status:    domain.DesignStatusActive,
			},
		},
	}
	srv := &Server{Store: store}
	req := designRequest(http.MethodGet, "/api/projects/"+designTestProjectID+"/designs", "", string(domain.RoleAdmin))
	rr := httptest.NewRecorder()

	srv.HandleProjectDesigns(rr, req)

	if rr.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200 (body=%s)", rr.Code, rr.Body.String())
	}
	if !strings.Contains(rr.Body.String(), `"name":"Design 1"`) {
		t.Fatalf("body = %s, want Design 1", rr.Body.String())
	}
}

type designsOfMissingProjectStore struct{ *stubStore }

func (designsOfMissingProjectStore) ListDesignsByProject(context.Context, string) ([]domain.Design, error) {
	return nil, domain.ErrDesignNotFound
}

func TestHandleProjectDesigns_ListOfMissingProjectReturns404(t *testing.T) {
	srv := &Server{Store: designsOfMissingProjectStore{&stubStore{}}}
	rr := httptest.NewRecorder()

	srv.HandleProjectDesigns(rr, designRequest(http.MethodGet, "/api/projects/"+designTestProjectID+"/designs", "", string(domain.RoleAdmin)))

	if rr.Code != http.StatusNotFound {
		t.Fatalf("status = %d, want 404 (body=%s)", rr.Code, rr.Body.String())
	}
}

func TestHandleDesign_GetReturns200(t *testing.T) {
	store := &stubStore{
		designsByID: map[string]domain.Design{
			designTestDesignID: {
				ID:        designTestDesignID,
				ProjectID: designTestProjectID,
				Name:      "Master Design",
				Status:    domain.DesignStatusActive,
			},
		},
	}
	srv := &Server{Store: store}
	req := designRequest(http.MethodGet, "/api/designs/"+designTestDesignID, "", string(domain.RoleAdmin))
	rr := httptest.NewRecorder()

	srv.HandleDesign(rr, req)

	if rr.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200 (body=%s)", rr.Code, rr.Body.String())
	}
	if !strings.Contains(rr.Body.String(), `"name":"Master Design"`) {
		t.Fatalf("body = %s, want Master Design", rr.Body.String())
	}
}

func TestHandleDesignRevisions_PublishReturns201(t *testing.T) {
	v := 1
	store := &stubStore{
		designsByID: map[string]domain.Design{
			designTestDesignID: {
				ID:        designTestDesignID,
				ProjectID: designTestProjectID,
				Status:    domain.DesignStatusActive,
			},
		},
		designWorkingCopiesByID: map[string]domain.DesignWorkingCopy{
			designTestDesignID: {
				DesignID:   designTestDesignID,
				ProjectID:  designTestProjectID,
				SourceType: domain.DesignRevisionSourceSketchup,
				Items: []domain.DesignWorkingItem{
					{
						ID:                  "witem-1",
						DesignID:            designTestDesignID,
						FurnitureInstanceID: designTestInstanceID,
						DefinitionVersion:   &v,
						Parameters:          map[string]any{"widthMm": 600.0},
						MaterialChoices:     map[string]string{"CARCASS": "WHITE-18"},
						Transform: &domain.Transform3D{
							TranslationMm: [3]float64{100, 200, 0},
							RotationDeg:   [3]float64{0, 0, 90},
						},
						RoomID: "kitchen",
						TechnicalClientLocator: &domain.TechnicalClientLocator{
							Kind:  "sketchup_persistent_id",
							Value: "skp-999",
						},
					},
				},
			},
		},
	}
	srv := &Server{Store: store}
	reqBody := `{"source_type":"sketchup"}`
	req := designRequest(http.MethodPost, "/api/designs/"+designTestDesignID+"/revisions", reqBody, string(domain.RoleVendedor))
	rr := httptest.NewRecorder()

	srv.HandleDesignRevisions(rr, req)

	if rr.Code != http.StatusCreated {
		t.Fatalf("status = %d, want 201 (body=%s)", rr.Code, rr.Body.String())
	}
	if store.publishDesignRevisionCmd == nil {
		t.Fatal("store must receive publishDesignRevision command")
	}
	cmd := *store.publishDesignRevisionCmd
	if cmd.DesignID != designTestDesignID || cmd.SourceType != domain.DesignRevisionSourceSketchup {
		t.Fatalf("command mismatch: %+v", cmd)
	}
	body := rr.Body.String()
	for _, key := range []string{`"revision_number":1`, `"source_type":"sketchup"`, `"status":"published"`, `"skp-999"`} {
		if !strings.Contains(body, key) {
			t.Fatalf("DTO body %s missing %s", body, key)
		}
	}
}

func TestHandleDesignRevisions_TypedErrors(t *testing.T) {
	cases := []struct {
		name string
		err  error
		want int
	}{
		{"not found", domain.ErrDesignNotFound, http.StatusNotFound},
		{"revision not found", domain.ErrDesignRevisionNotFound, http.StatusNotFound},
		{"design not active", domain.ErrDesignNotActive, http.StatusConflict},
		{"stale base conflict", domain.ErrDesignRevisionConflict, http.StatusConflict},
		{"invalid parent", domain.ErrInvalidParentRevision, http.StatusBadRequest},
		{"duplicate FI", domain.ErrDuplicateFurnitureInstanceInRevision, http.StatusBadRequest},
		{"cross project FI", domain.ErrCrossProjectFurnitureInstance, http.StatusBadRequest},
		{"lifecycle conflict", domain.ErrFurnitureInstanceLifecycleConflict, http.StatusConflict},
		{"instance not found", storage.ErrFurnitureInstanceNotFound, http.StatusBadRequest},
		{"project not writable", domain.ErrFurnitureInstanceProjectNotWritable, http.StatusForbidden},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			srv := &Server{Store: &stubStore{publishDesignRevisionErr: tc.err}}
			reqBody := `{"source_type":"sketchup"}`
			req := designRequest(http.MethodPost, "/api/designs/"+designTestDesignID+"/revisions", reqBody, string(domain.RoleAdmin))
			rr := httptest.NewRecorder()

			srv.HandleDesignRevisions(rr, req)

			if rr.Code != tc.want {
				t.Fatalf("status = %d, want %d (body=%s)", rr.Code, tc.want, rr.Body.String())
			}
		})
	}
}

func TestHandleDesignRevision_GetReturns200WithItems(t *testing.T) {
	store := &stubStore{
		designRevisionsByID: map[string]domain.DesignRevision{
			designTestRevisionID: {
				ID:             designTestRevisionID,
				DesignID:       designTestDesignID,
				RevisionNumber: 1,
				SourceType:     domain.DesignRevisionSourceSketchup,
				Status:         domain.DesignRevisionStatusPublished,
				Items: []domain.DesignRevisionItem{
					{
						ID:                  "ditem-1",
						DesignRevisionID:    designTestRevisionID,
						FurnitureInstanceID: designTestInstanceID,
						Parameters:          map[string]any{"widthMm": 600.0},
						MaterialChoices:     map[string]string{"CARCASS": "WHITE-18"},
					},
				},
			},
		},
	}
	srv := &Server{Store: store}
	req := designRequest(http.MethodGet, "/api/designs/"+designTestDesignID+"/revisions/"+designTestRevisionID, "", string(domain.RoleAdmin))
	rr := httptest.NewRecorder()

	srv.HandleDesignRevision(rr, req)

	if rr.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200 (body=%s)", rr.Code, rr.Body.String())
	}
	body := rr.Body.String()
	if !strings.Contains(body, `"revision_number":1`) || !strings.Contains(body, `"ditem-1"`) {
		t.Fatalf("body = %s, want revision 1 with ditem-1", body)
	}
}

func TestHandleDesignWorkingCopy_GetReturns200(t *testing.T) {
	store := &stubStore{
		designWorkingCopiesByID: map[string]domain.DesignWorkingCopy{
			designTestDesignID: {
				DesignID:   designTestDesignID,
				ProjectID:  designTestProjectID,
				SourceType: domain.DesignRevisionSourceManual,
				Items: []domain.DesignWorkingItem{
					{
						ID:                  "witem-1",
						DesignID:            designTestDesignID,
						FurnitureInstanceID: designTestInstanceID,
						Parameters:          map[string]any{"width": 800},
						MaterialChoices:     map[string]string{"carcase": "mdf-18"},
					},
				},
			},
		},
	}
	srv := &Server{Store: store}
	req := designRequest(http.MethodGet, "/api/designs/"+designTestDesignID+"/working-copy", "", string(domain.RoleAdmin))
	rr := httptest.NewRecorder()

	srv.HandleDesignWorkingCopy(rr, req)

	if rr.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200 (body=%s)", rr.Code, rr.Body.String())
	}
	body := rr.Body.String()
	if !strings.Contains(body, `"design_id":"`+designTestDesignID+`"`) || !strings.Contains(body, `"witem-1"`) {
		t.Fatalf("body = %s, want working copy with witem-1", body)
	}
}

func TestHandleDesignWorkingCopy_PutReturns200(t *testing.T) {
	store := &stubStore{}
	srv := &Server{Store: store}
	reqBody := `{
		"source_type": "manual",
		"expected_working_version": "2026-09-21T00:00:00.000000Z",
		"items": [
			{
				"furniture_instance_id": "` + designTestInstanceID + `",
				"parameters": {"width": 850},
				"material_choices": {"carcase": "mdf-18"}
			}
		]
	}`
	req := designRequest(http.MethodPut, "/api/designs/"+designTestDesignID+"/working-copy", reqBody, string(domain.RoleAdmin))
	rr := httptest.NewRecorder()

	srv.HandleDesignWorkingCopy(rr, req)

	if rr.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200 (body=%s)", rr.Code, rr.Body.String())
	}
	if store.updateDesignWorkingCopyCmd == nil {
		t.Fatal("store must receive updateDesignWorkingCopy command")
	}
	if len(store.updateDesignWorkingCopyCmd.Items) != 1 {
		t.Fatalf("items count = %d, want 1", len(store.updateDesignWorkingCopyCmd.Items))
	}
	if store.updateDesignWorkingCopyCmd.ExpectedWorkingVersion == nil ||
		!store.updateDesignWorkingCopyCmd.ExpectedWorkingVersion.UTC().Equal(time.Date(2026, 9, 21, 0, 0, 0, 0, time.UTC)) {
		t.Fatalf("expected_working_version = %v, want the canonical token from the body", store.updateDesignWorkingCopyCmd.ExpectedWorkingVersion)
	}
}

// #810 — the PUT is a conflict-safe frontier: a missing canonical token
// rejects with 428 before touching the store, an unparsable token with 400,
// and a stale token surfaces the typed 409 VERSION_CONFLICT.
func TestHandleDesignWorkingCopy_PreconditionAndTypedConflict(t *testing.T) {
	srv := &Server{Store: &stubStore{}}

	missing := designRequest(http.MethodPut, "/api/designs/"+designTestDesignID+"/working-copy",
		`{"items": []}`, string(domain.RoleAdmin))
	rr := httptest.NewRecorder()
	srv.HandleDesignWorkingCopy(rr, missing)
	if rr.Code != http.StatusPreconditionRequired {
		t.Fatalf("missing token status = %d, want 428 (body=%s)", rr.Code, rr.Body.String())
	}
	if !strings.Contains(rr.Body.String(), "PRECONDITION_REQUIRED") {
		t.Fatalf("missing token body = %s, want PRECONDITION_REQUIRED code", rr.Body.String())
	}

	unparsable := designRequest(http.MethodPut, "/api/designs/"+designTestDesignID+"/working-copy",
		`{"expected_working_version": "hace-un-rato", "items": []}`, string(domain.RoleAdmin))
	rr = httptest.NewRecorder()
	srv.HandleDesignWorkingCopy(rr, unparsable)
	if rr.Code != http.StatusBadRequest {
		t.Fatalf("unparsable token status = %d, want 400 (body=%s)", rr.Code, rr.Body.String())
	}

	conflictStore := &stubStore{updateDesignWorkingCopyErr: storage.ErrWorkingCopyVersionConflict}
	srv = &Server{Store: conflictStore}
	stale := designRequest(http.MethodPut, "/api/designs/"+designTestDesignID+"/working-copy",
		`{"expected_working_version": "2026-09-21T00:00:00.000000Z", "items": []}`, string(domain.RoleAdmin))
	rr = httptest.NewRecorder()
	srv.HandleDesignWorkingCopy(rr, stale)
	if rr.Code != http.StatusConflict {
		t.Fatalf("stale token status = %d, want 409 (body=%s)", rr.Code, rr.Body.String())
	}
	if !strings.Contains(rr.Body.String(), "VERSION_CONFLICT") {
		t.Fatalf("stale token body = %s, want VERSION_CONFLICT code", rr.Body.String())
	}
	if conflictStore.updateDesignWorkingCopyCmd == nil {
		t.Fatal("typed conflict must still reach the store command with the token")
	}
}

func TestHandleDesignWorkingCopyReset_PostReturns200(t *testing.T) {
	store := &stubStore{}
	srv := &Server{Store: store}
	reqBody := `{"revision_id":"` + designTestRevisionID + `", "expected_working_version": "2026-09-21T00:00:00.000000Z"}`
	req := designRequest(http.MethodPost, "/api/designs/"+designTestDesignID+"/working-copy:reset", reqBody, string(domain.RoleAdmin))
	rr := httptest.NewRecorder()

	srv.HandleDesignWorkingCopyReset(rr, req)

	if rr.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200 (body=%s)", rr.Code, rr.Body.String())
	}
	if store.resetDesignWorkingCopyCmd == nil {
		t.Fatal("store must receive resetDesignWorkingCopy command")
	}
	if store.resetDesignWorkingCopyCmd.RevisionID != designTestRevisionID {
		t.Fatalf("revision_id = %s, want %s", store.resetDesignWorkingCopyCmd.RevisionID, designTestRevisionID)
	}
}

func TestDesignRevisionDTOCarriesFrozenPresentationAndHonestLegacyState(t *testing.T) {
	frozen := domain.DesignRevisionItem{PresentationSnapshot: &domain.DesignRevisionPresentationSnapshot{
		SchemaVersion: 1, Unit: domain.DesignRevisionUnitDescriptor{Label: "Gabinete 1", Index: 1, Total: 1},
		Definition: domain.DesignRevisionDefinition{Code: "MOD-1", Name: "Gabinete"},
		Parameters: []domain.DesignRevisionParameter{{Key: "widthMm", Label: "Ancho", Value: 600.0, Unit: "mm", State: "available"}},
		Materials:  []domain.DesignRevisionMaterial{{Role: "INTERIOR", Name: "Blanco", Provenance: domain.DesignMaterialProvenanceQuoted}},
		Room:       domain.DesignRevisionRoomDescriptor{Label: "Cocina", State: "available"},
	}}
	dto := toDesignRevisionItemDTO(frozen)
	if dto.DescriptorState != "available" || dto.PresentationSnapshot == nil || dto.PresentationSnapshot.Definition.Name == nil || *dto.PresentationSnapshot.Definition.Name != "Gabinete" || dto.PresentationSnapshot.Materials[0].Provenance != "quoted" {
		t.Fatalf("frozen DTO mismatch: %#v", dto)
	}
	legacy := toDesignRevisionItemDTO(domain.DesignRevisionItem{})
	if legacy.DescriptorState != "unavailable_legacy" || legacy.PresentationSnapshot != nil {
		t.Fatalf("legacy DTO invented presentation: %#v", legacy)
	}
}

// #1209 PR2: the working-copy PUT validates finish ids at the boundary —
// unknown presets reject with 400 before the store ever sees the write.
func TestHandleDesignWorkingCopy_PutRejectsUnknownFinish(t *testing.T) {
	srv := &Server{Store: &stubStore{}}
	reqBody := `{
		"source_type": "manual",
		"expected_working_version": "2026-09-21T00:00:00.000000Z",
		"items": [
			{
				"furniture_instance_id": "` + designTestInstanceID + `",
				"parameters": {"width": 850},
				"material_choices": {"JALADERA": "hw-jal"},
				"option_finishes": {"JALADERA": "rose-gold"}
			}
		]
	}`
	req := designRequest(http.MethodPut, "/api/designs/"+designTestDesignID+"/working-copy", reqBody, string(domain.RoleAdmin))
	rr := httptest.NewRecorder()

	srv.HandleDesignWorkingCopy(rr, req)

	if rr.Code != http.StatusBadRequest {
		t.Fatalf("status = %d, want 400 (body=%s)", rr.Code, rr.Body.String())
	}
	if !strings.Contains(rr.Body.String(), "rose-gold") {
		t.Fatalf("body = %s, want it to name the unknown finish", rr.Body.String())
	}
}

// #1375: Authoring surface gate on working copy mutations.
func TestHandleDesignWorkingCopy_AuthoringSurfaceGate(t *testing.T) {
	design := domain.Design{ID: designTestDesignID, ProjectID: designTestProjectID, Status: domain.DesignStatusActive}
	reqBody := `{
		"source_type": "sketchup",
		"expected_working_version": "2026-09-21T00:00:00.000000Z",
		"items": []
	}`

	t.Run("sketchup client rejected on proyectar project", func(t *testing.T) {
		project := domain.Project{ID: designTestProjectID, AuthoringSurface: domain.AuthoringSurfaceProyectar}
		store := &stubStore{
			designsByID:         map[string]domain.Design{designTestDesignID: design},
			projectReturnedByID: &project,
		}
		srv := &Server{Store: store}
		req := designRequest(http.MethodPut, "/api/designs/"+designTestDesignID+"/working-copy", reqBody, string(domain.RoleAdmin))
		claims := claimsFromRequest(req)
		claims.Client = auth.ExtensionClient
		rr := httptest.NewRecorder()

		srv.HandleDesignWorkingCopy(rr, req)

		if rr.Code != http.StatusForbidden {
			t.Fatalf("status = %d, want 403 (body=%s)", rr.Code, rr.Body.String())
		}
		if !strings.Contains(rr.Body.String(), "Proyectar") {
			t.Errorf("expected error message to mention Proyectar, got: %s", rr.Body.String())
		}
	})

	t.Run("sketchup client allowed on sketchup project", func(t *testing.T) {
		project := domain.Project{ID: designTestProjectID, AuthoringSurface: domain.AuthoringSurfaceSketchup}
		store := &stubStore{
			designsByID:         map[string]domain.Design{designTestDesignID: design},
			projectReturnedByID: &project,
		}
		srv := &Server{Store: store}
		req := designRequest(http.MethodPut, "/api/designs/"+designTestDesignID+"/working-copy", reqBody, string(domain.RoleAdmin))
		claims := claimsFromRequest(req)
		claims.Client = auth.ExtensionClient
		rr := httptest.NewRecorder()

		srv.HandleDesignWorkingCopy(rr, req)

		if rr.Code != http.StatusOK {
			t.Fatalf("status = %d, want 200 (body=%s)", rr.Code, rr.Body.String())
		}
	})

	t.Run("web client allowed on proyectar project", func(t *testing.T) {
		project := domain.Project{ID: designTestProjectID, AuthoringSurface: domain.AuthoringSurfaceProyectar}
		store := &stubStore{
			designsByID:         map[string]domain.Design{designTestDesignID: design},
			projectReturnedByID: &project,
		}
		srv := &Server{Store: store}
		req := designRequest(http.MethodPut, "/api/designs/"+designTestDesignID+"/working-copy", reqBody, string(domain.RoleAdmin))
		rr := httptest.NewRecorder()

		srv.HandleDesignWorkingCopy(rr, req)

		if rr.Code != http.StatusOK {
			t.Fatalf("status = %d, want 200 (body=%s)", rr.Code, rr.Body.String())
		}
	})
}

func TestHandleDesignRevisions_AuthoringSurfaceGate(t *testing.T) {
	design := domain.Design{ID: designTestDesignID, ProjectID: designTestProjectID, Status: domain.DesignStatusActive}
	reqBody := `{"description":"test publish"}`

	t.Run("sketchup client rejected on publish for proyectar project", func(t *testing.T) {
		project := domain.Project{ID: designTestProjectID, AuthoringSurface: domain.AuthoringSurfaceProyectar}
		store := &stubStore{
			designsByID:         map[string]domain.Design{designTestDesignID: design},
			projectReturnedByID: &project,
		}
		srv := &Server{Store: store}
		req := designRequest(http.MethodPost, "/api/designs/"+designTestDesignID+"/revisions", reqBody, string(domain.RoleAdmin))
		claims := claimsFromRequest(req)
		claims.Client = auth.ExtensionClient
		rr := httptest.NewRecorder()

		srv.HandleDesignRevisions(rr, req)

		if rr.Code != http.StatusForbidden {
			t.Fatalf("status = %d, want 403 (body=%s)", rr.Code, rr.Body.String())
		}
		if !strings.Contains(rr.Body.String(), "Proyectar") {
			t.Errorf("expected error message to mention Proyectar, got: %s", rr.Body.String())
		}
	})
}
