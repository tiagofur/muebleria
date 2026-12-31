package api

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/domain/engine"
)

// #1832 — the project aggregate save keeps what the caller could not see or
// does not own (A3), refuses a stale revision (A4) and a create only takes
// editable quote content (A10).

const integrityProjectID = "22222222-2222-2222-2222-222222222222"
const integrityCustomerID = "11111111-1111-1111-1111-111111111111"

func integrityProject() *domain.Project {
	install := "2027-01-15"
	survey := time.Date(2026, 12, 1, 10, 0, 0, 0, time.UTC)
	return &domain.Project{
		ID:                        integrityProjectID,
		Name:                      "Cocina Pérez",
		CustomerID:                integrityCustomerID,
		Currency:                  "MXN",
		MarginFactor:              1.5,
		LaborFixedCost:            800,
		Status:                    domain.StatusDraft,
		OwnerUserID:               "v1",
		TechnicalStatus:           "in_review",
		SurveyCompletedAt:         &survey,
		AssignedEngineerID:        "33333333-3333-3333-3333-333333333333",
		InstallationScheduledDate: &install,
		AggregateRevision:         4,
	}
}

// integrityGet reads the project as role through the handler. The stub
// returns its stored pointer, which the GET redacts in place, so the stored
// row is re-seeded afterwards — the real store returns a fresh copy per read.
func integrityGet(t *testing.T, srv *Server, role string) []byte {
	t.Helper()
	store := stubOf(srv)
	seed := *store.projectReturnedByID
	if seed.PriceSnapshot != nil {
		snap := *seed.PriceSnapshot
		seed.PriceSnapshot = &snap
	}
	defer func() { store.projectReturnedByID = &seed }()
	req := withClaims(httptest.NewRequest(http.MethodGet, "/api/projects/"+integrityProjectID, nil), "v1", role)
	req.SetPathValue("id", integrityProjectID)
	rr := httptest.NewRecorder()
	srv.HandleProjectByID(rr, req)
	if rr.Code != http.StatusOK {
		t.Fatalf("GET as %s: %d %s", role, rr.Code, rr.Body.String())
	}
	return rr.Body.Bytes()
}

func stubOf(srv *Server) *stubStore {
	if s, ok := srv.Store.(*snapshotCaptureStore); ok {
		return &s.stubStore
	}
	return srv.Store.(*stubStore)
}

// snapshotCaptureStore keeps a deep copy of the snapshot UpdateProject got:
// the handler redacts its readback in place, and the stub's readback shares
// the pointer with what was "stored".
type snapshotCaptureStore struct {
	stubStore
	saved *domain.QuotePriceSnapshot
}

func (s *snapshotCaptureStore) UpdateProject(ctx context.Context, id string, p *domain.Project) error {
	if p.PriceSnapshot != nil {
		cp := *p.PriceSnapshot
		s.saved = &cp
	}
	return s.stubStore.UpdateProject(ctx, id, p)
}

func integrityPut(srv *Server, role string, body []byte) *httptest.ResponseRecorder {
	req := withClaims(httptest.NewRequest(http.MethodPut, "/api/projects/"+integrityProjectID, strings.NewReader(string(body))), "v1", role)
	req.SetPathValue("id", integrityProjectID)
	req.Header.Set("Content-Type", "application/json")
	rr := httptest.NewRecorder()
	srv.HandleProjectByID(rr, req)
	return rr
}

// withJSONField returns body with key set to value (raw JSON).
func withJSONField(t *testing.T, body []byte, key string, value any) []byte {
	t.Helper()
	var m map[string]any
	if err := json.Unmarshal(body, &m); err != nil {
		t.Fatal(err)
	}
	if value == nil {
		delete(m, key)
	} else {
		m[key] = value
	}
	out, err := json.Marshal(m)
	if err != nil {
		t.Fatal(err)
	}
	return out
}

func TestProjectSave_CostBlindRoundTripKeepsMarginAndLabor(t *testing.T) {
	store := &stubStore{projectReturnedByID: integrityProject()}
	srv := &Server{Store: store}

	body := integrityGet(t, srv, "vendedor")
	var seen domain.Project
	if err := json.Unmarshal(body, &seen); err != nil {
		t.Fatal(err)
	}
	if seen.MarginFactor != 0 || seen.LaborFixedCost != 0 {
		t.Fatalf("precondition: vendedor GET must be redacted, got margin=%v labor=%v", seen.MarginFactor, seen.LaborFixedCost)
	}

	// The vendedor edits the name and saves back exactly what they received.
	body = withJSONField(t, body, "name", "Cocina Pérez (v2)")
	if rr := integrityPut(srv, "vendedor", body); rr.Code != http.StatusOK {
		t.Fatalf("PUT: %d %s", rr.Code, rr.Body.String())
	}
	saved := store.lastUpdatedProject
	if saved.Name != "Cocina Pérez (v2)" {
		t.Fatalf("the visible edit must persist, got %q", saved.Name)
	}
	if saved.MarginFactor != 1.5 || saved.LaborFixedCost != 800 {
		t.Fatalf("stored costs must survive a cost-blind save: margin=%v labor=%v", saved.MarginFactor, saved.LaborFixedCost)
	}

	// A cost-viewing role still edits costs.
	store.lastUpdatedProject = nil
	store.projectReturnedByID = integrityProject()
	body = withJSONField(t, integrityGet(t, srv, "admin"), "margin_factor", 1.8)
	if rr := integrityPut(srv, "admin", body); rr.Code != http.StatusOK {
		t.Fatalf("admin PUT: %d %s", rr.Code, rr.Body.String())
	}
	if store.lastUpdatedProject.MarginFactor != 1.8 {
		t.Fatalf("admin margin edit lost: %v", store.lastUpdatedProject.MarginFactor)
	}
}

func TestProjectSave_CostBlindKeepsTheStoredSnapshotOfAClosedQuote(t *testing.T) {
	stored := integrityProject()
	stored.Status = domain.StatusQuoted
	stored.PriceSnapshot = &domain.QuotePriceSnapshot{
		CapturedAt: time.Date(2026, 12, 10, 10, 0, 0, 0, time.UTC),
		Breakdown:  domain.QuoteBreakdown{MaterialsCost: 1000, DirectCost: 1200, LaborFixedCost: 800, MarginFactor: 1.5, SalePrice: 3000},
	}
	store := &snapshotCaptureStore{}
	store.projectReturnedByID = stored
	srv := &Server{Store: store}

	body := integrityGet(t, srv, "vendedor")
	if rr := integrityPut(srv, "vendedor", body); rr.Code != http.StatusOK {
		t.Fatalf("PUT: %d %s", rr.Code, rr.Body.String())
	}
	snap := store.saved
	if snap == nil || snap.Breakdown.SalePrice != 3000 || snap.Breakdown.MarginFactor != 1.5 || snap.Breakdown.MaterialsCost != 1000 {
		t.Fatalf("the frozen snapshot must not be rewritten with redacted zeros: %+v", snap)
	}
}

func TestProjectSave_StaleRevisionIs412(t *testing.T) {
	store := &stubStore{projectReturnedByID: integrityProject()}
	srv := &Server{Store: store}
	body := integrityGet(t, srv, "admin")

	rr := integrityPut(srv, "admin", withJSONField(t, body, "expected_aggregate_revision", 3))
	if rr.Code != http.StatusPreconditionFailed {
		t.Fatalf("stale revision: want 412, got %d %s", rr.Code, rr.Body.String())
	}
	if !strings.Contains(rr.Body.String(), "VERSION_CONFLICT") {
		t.Fatalf("412 must carry the typed VERSION_CONFLICT code: %s", rr.Body.String())
	}
	if store.lastUpdatedProject != nil {
		t.Fatal("a stale save must not write")
	}

	if rr := integrityPut(srv, "admin", withJSONField(t, body, "expected_aggregate_revision", 4)); rr.Code != http.StatusOK {
		t.Fatalf("current revision: want 200, got %d %s", rr.Code, rr.Body.String())
	}
}

func TestProjectSave_TechnicalFieldsAreServerOwned(t *testing.T) {
	store := &stubStore{projectReturnedByID: integrityProject()}
	srv := &Server{Store: store}
	body := integrityGet(t, srv, "vendedor")

	// Status and survey stamp never move through the aggregate save.
	forged := withJSONField(t, body, "technical_status", "completed")
	forged = withJSONField(t, forged, "survey_completed_at", "2020-01-01T00:00:00Z")
	if rr := integrityPut(srv, "vendedor", forged); rr.Code != http.StatusOK {
		t.Fatalf("PUT: %d %s", rr.Code, rr.Body.String())
	}
	saved := store.lastUpdatedProject
	if saved.TechnicalStatus != "in_review" || saved.SurveyCompletedAt == nil || saved.SurveyCompletedAt.Year() != 2026 {
		t.Fatalf("technical status/survey must be restored: %q %v", saved.TechnicalStatus, saved.SurveyCompletedAt)
	}

	// A vendedor changing the installation date or the engineer: explicit 403.
	store.lastUpdatedProject = nil
	store.projectReturnedByID = integrityProject()
	if rr := integrityPut(srv, "vendedor", withJSONField(t, body, "installation_scheduled_date", "2027-02-01")); rr.Code != http.StatusForbidden {
		t.Fatalf("vendedor date change: want 403, got %d", rr.Code)
	}

	// Admin may, with validation.
	adminBody := integrityGet(t, srv, "admin")
	if rr := integrityPut(srv, "admin", withJSONField(t, adminBody, "assigned_engineer_id", "pepe")); rr.Code != http.StatusBadRequest {
		t.Fatalf("non-UUID engineer: want 400, got %d", rr.Code)
	}
	if rr := integrityPut(srv, "admin", withJSONField(t, adminBody, "installation_scheduled_date", "01/02/2027")); rr.Code != http.StatusBadRequest {
		t.Fatalf("bad date: want 400, got %d", rr.Code)
	}
	if rr := integrityPut(srv, "admin", withJSONField(t, adminBody, "installation_scheduled_date", "2027-02-01")); rr.Code != http.StatusOK {
		t.Fatalf("admin date change: %d %s", rr.Code, rr.Body.String())
	}
	if d := store.lastUpdatedProject.InstallationScheduledDate; d == nil || *d != "2027-02-01" {
		t.Fatalf("admin date change lost: %v", d)
	}
}

func TestProjectCreate_IgnoresServerOwnedState(t *testing.T) {
	store := &stubStore{}
	srv := &Server{Store: store}
	body := `{
		"id": "44444444-4444-4444-4444-444444444444",
		"name": "Cocina",
		"customer_id": "` + integrityCustomerID + `",
		"currency": "MXN",
		"status": "accepted",
		"commercial_status": "won",
		"approvals": [{"id": "a1", "type": "design", "status": "approved"}],
		"production_release": {"released": true},
		"part_instances": [{"id": "p1"}],
		"module_units": [{"id": "u1"}],
		"design_revisions": [{"id": "d1"}],
		"engineering_log": [{"at": "x"}],
		"cut_plan": {"sheets": 3},
		"technical_status": "completed",
		"survey_completed_at": "2020-01-01T00:00:00Z",
		"aggregate_revision": 99,
		"items": [{"id": "55555555-5555-5555-5555-555555555555", "module_id": "66666666-6666-6666-6666-666666666666", "quantity": 1, "floor_status": "embalado"}]
	}`
	req := withClaims(httptest.NewRequest(http.MethodPost, "/api/projects", strings.NewReader(body)), "u1", "admin")
	req.Header.Set("Content-Type", "application/json")
	rr := httptest.NewRecorder()
	srv.HandleProjects(rr, req)
	if rr.Code != http.StatusCreated {
		t.Fatalf("create: %d %s", rr.Code, rr.Body.String())
	}
	p := store.lastCreatedProject
	if p.Status != domain.StatusDraft || p.CommercialStatus != nil || p.Approvals != nil || p.ProductionRelease != nil ||
		p.PartInstances != nil || p.ModuleUnits != nil || p.DesignRevisions != nil || p.EngineeringLog != nil ||
		p.TechnicalStatus != "" || p.SurveyCompletedAt != nil || p.AggregateRevision != 0 {
		t.Fatalf("server-owned state persisted from the client: %+v", p)
	}
	if len(p.Items) != 1 || p.Items[0].FloorStatus != "" {
		t.Fatalf("lines are kept, their floor status is not: %+v", p.Items)
	}
	if p.CutPlan == nil {
		t.Fatal("the client-authored cut plan (optimizer output) is editable content and must be kept")
	}
	if p.Name != "Cocina" || p.CustomerID != integrityCustomerID {
		t.Fatalf("editable content lost: %+v", p)
	}
}

func TestProjectSave_CostBlindCloseIsFrozenByTheServer(t *testing.T) {
	store := &snapshotCaptureStore{}
	store.projectReturnedByID = integrityProject()
	store.catalogOverride = &domain.Catalog{}
	srv := &Server{Store: store}

	body := integrityGet(t, srv, "vendedor")
	body = withJSONField(t, body, "status", "quoted")
	// The client's snapshot is built from redacted numbers; a forged one is
	// just as untrusted.
	body = withJSONField(t, body, "price_snapshot", map[string]any{
		"captured_at": "2026-12-18T00:00:00Z",
		"breakdown":   map[string]any{"margin_factor": 0, "labor_fixed_cost": 0, "sale_price": 1},
	})
	if rr := integrityPut(srv, "vendedor", body); rr.Code != http.StatusOK {
		t.Fatalf("PUT: %d %s", rr.Code, rr.Body.String())
	}
	snap := store.saved
	if snap == nil {
		t.Fatal("closing must freeze a snapshot")
	}
	if snap.Breakdown.MarginFactor != 1.5 || snap.Breakdown.LaborFixedCost != 800 || snap.Breakdown.SalePrice == 1 {
		t.Fatalf("the server must freeze from the stored costs, got %+v", snap.Breakdown)
	}
}

func TestProjectCreate_TechnicalFieldsNeedTheWorkflowRole(t *testing.T) {
	create := func(role, extra string) (*httptest.ResponseRecorder, *stubStore) {
		store := &stubStore{}
		srv := &Server{Store: store}
		body := `{"name":"Cocina","customer_id":"` + integrityCustomerID + `","currency":"MXN"` + extra + `}`
		req := withClaims(httptest.NewRequest(http.MethodPost, "/api/projects", strings.NewReader(body)), "u1", role)
		req.Header.Set("Content-Type", "application/json")
		rr := httptest.NewRecorder()
		srv.HandleProjects(rr, req)
		return rr, store
	}
	const fields = `,"assigned_engineer_id":"33333333-3333-3333-3333-333333333333","installation_scheduled_date":"2027-01-01"`
	if rr, _ := create("vendedor", fields); rr.Code != http.StatusForbidden {
		t.Fatalf("vendedor with technical fields: want 403, got %d", rr.Code)
	}
	if rr, _ := create("vendedor", ""); rr.Code != http.StatusCreated {
		t.Fatalf("vendedor plain create: %d %s", rr.Code, rr.Body.String())
	}
	if rr, _ := create("admin", `,"installation_scheduled_date":"mañana"`); rr.Code != http.StatusBadRequest {
		t.Fatalf("bad date: want 400, got %d", rr.Code)
	}
	rr, store := create("admin", fields)
	if rr.Code != http.StatusCreated {
		t.Fatalf("admin create: %d %s", rr.Code, rr.Body.String())
	}
	if p := store.lastCreatedProject; p.AssignedEngineerID == "" || p.InstallationScheduledDate == nil || *p.InstallationScheduledDate != "2027-01-01" {
		t.Fatalf("admin technical fields lost: %+v", p)
	}
}

// profileDemandStore prices governed joinery hardware like the real store.
type profileDemandStore struct{ snapshotCaptureStore }

func (s *profileDemandStore) PrepareLivePricing(_ context.Context, p *domain.Project, _ domain.Catalog) (domain.Project, [][]engine.HardwareProfileDemandLine, error) {
	demand := make([][]engine.HardwareProfileDemandLine, len(p.Items))
	for i := range demand {
		demand[i] = []engine.HardwareProfileDemandLine{{HardwareID: "hw-prof", Quantity: 4}}
	}
	return *p, demand, nil
}

// #1852 — a closed project that never had a snapshot is frozen by the server,
// with the governed joinery hardware the live estimate prices.
func TestProjectSave_LegacyClosedProjectIsFrozenWithProfileDemand(t *testing.T) {
	stored := integrityProject()
	stored.Status = domain.StatusAccepted
	stored.LaborFixedCost = 0
	stored.Items = []domain.ProjectItem{{ID: "44444444-4444-4444-4444-444444444444", ModuleID: "55555555-5555-5555-5555-555555555555", Quantity: 2}}
	store := &profileDemandStore{}
	store.projectReturnedByID = stored
	store.catalogOverride = &domain.Catalog{
		Modules:  []domain.Module{{ID: "55555555-5555-5555-5555-555555555555", Code: "MOD", Name: "Mueble", BaseMode: "none"}},
		Hardware: []domain.Hardware{{ID: "hw-prof", Code: "PRF", Name: "Minifix", Unit: "piece", CostPerUnit: 2.5, Active: true}},
	}
	srv := &Server{Store: store}

	raw, err := json.Marshal(stored)
	if err != nil {
		t.Fatal(err)
	}
	body := withJSONField(t, raw, "price_snapshot", map[string]any{
		"captured_at": "2026-12-24T00:00:00Z",
		"breakdown":   map[string]any{"margin_factor": 1.5, "sale_price": 1},
	})
	if rr := integrityPut(srv, "admin", body); rr.Code != http.StatusOK {
		t.Fatalf("PUT: %d %s", rr.Code, rr.Body.String())
	}
	// 4 × 2.5 × 2 muebles × margen 1.5.
	if store.saved == nil || store.saved.Breakdown.SalePrice != 30 {
		t.Fatalf("snapshot = %+v, want sale price 30", store.saved)
	}
	if store.saved.HardwareCostPerUnit["hw-prof"] != 2.5 {
		t.Fatalf("the governed hardware price must be frozen too: %+v", store.saved.HardwareCostPerUnit)
	}
}
