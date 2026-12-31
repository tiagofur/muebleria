package api

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/tiagofur/muebles-backend/internal/domain"
)

// #1831 — explicit RBAC + portfolio on project photos, warranties, internal
// messages and the technical workflow, plus the photo media boundary.

const (
	asOwnProject   = "11111111-0000-4000-8000-000000000001"
	asOtherProject = "11111111-0000-4000-8000-000000000002"
)

type afterSalesStore struct {
	stubStore
	projects      map[string]*domain.Project
	photo         *domain.ProjectPhoto
	createdPhoto  *domain.ProjectPhoto
	tickets       map[string]*domain.WarrantyTicket
	createdTicket *domain.WarrantyTicket
	deletedTicket string
	listOwner     string
	createdMsg    *domain.ProjectInternalMessage
	workflowSet   bool
	surveyAt      *string
	showcase      []domain.ShowcasePhotoItem
}

func newAfterSalesStore() *afterSalesStore {
	return &afterSalesStore{
		projects: map[string]*domain.Project{
			asOwnProject:   {ID: asOwnProject, OwnerUserID: "v-own", CustomerID: "cust-own", TechnicalStatus: "pending_assignment"},
			asOtherProject: {ID: asOtherProject, OwnerUserID: "v-other", CustomerID: "cust-other", TechnicalStatus: "pending_assignment"},
		},
		tickets: map[string]*domain.WarrantyTicket{
			"t-other": {ID: "t-other", ProjectID: asOtherProject, Title: "Bisagra", Status: domain.WarrantyStatusOpen},
		},
	}
}

func (s *afterSalesStore) GetProjectByID(_ context.Context, id string) (*domain.Project, error) {
	if p, ok := s.projects[id]; ok {
		cp := *p
		return &cp, nil
	}
	return nil, errors.New("project not found")
}

func (s *afterSalesStore) ListProjectPhotos(context.Context, string) ([]domain.ProjectPhoto, error) {
	return []domain.ProjectPhoto{}, nil
}

func (s *afterSalesStore) GetProjectPhotoByID(_ context.Context, id string) (*domain.ProjectPhoto, error) {
	if s.photo != nil && s.photo.ID == id {
		cp := *s.photo
		return &cp, nil
	}
	return nil, sql.ErrNoRows
}

func (s *afterSalesStore) CreateProjectPhoto(_ context.Context, p *domain.ProjectPhoto) error {
	p.ID = "photo-new"
	s.createdPhoto = p
	return nil
}

func (s *afterSalesStore) ListShowcasePhotos(context.Context, bool) ([]domain.ShowcasePhotoItem, error) {
	return s.showcase, nil
}

func (s *afterSalesStore) GetWarrantyTicketByID(_ context.Context, id string) (*domain.WarrantyTicket, error) {
	if t, ok := s.tickets[id]; ok {
		cp := *t
		return &cp, nil
	}
	return nil, errors.New("warranty ticket not found")
}

func (s *afterSalesStore) ListWarrantyTickets(_ context.Context, _, _, _, owner string) ([]domain.WarrantyTicket, error) {
	s.listOwner = owner
	return []domain.WarrantyTicket{}, nil
}

func (s *afterSalesStore) CreateWarrantyTicket(_ context.Context, t *domain.WarrantyTicket) error {
	s.createdTicket = t
	return nil
}

func (s *afterSalesStore) DeleteWarrantyTicket(_ context.Context, id string) error {
	s.deletedTicket = id
	return nil
}

func (s *afterSalesStore) CreateProjectInternalMessage(_ context.Context, m *domain.ProjectInternalMessage) error {
	s.createdMsg = m
	return nil
}

func (s *afterSalesStore) UpdateProjectTechnicalWorkflow(_ context.Context, _ string, _ *string, _ string, survey *string, _ *string) error {
	s.workflowSet = true
	s.surveyAt = survey
	return nil
}

type asCall struct {
	method, path string
	pathValues   map[string]string
	body         any
	handler      func(*Server) http.HandlerFunc
}

func (c asCall) do(t *testing.T, srv *Server, userID, role string) *httptest.ResponseRecorder {
	t.Helper()
	var raw []byte
	if c.body != nil {
		raw, _ = json.Marshal(c.body)
	}
	req := httptest.NewRequest(c.method, c.path, bytes.NewReader(raw))
	if c.body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	for k, v := range c.pathValues {
		req.SetPathValue(k, v)
	}
	req = withClaims(req, userID, role)
	w := httptest.NewRecorder()
	c.handler(srv)(w, req)
	return w
}

func photosH(s *Server) http.HandlerFunc     { return s.HandleProjectPhotos }
func photoByIDH(s *Server) http.HandlerFunc  { return s.HandleProjectPhotoByID }
func messagesH(s *Server) http.HandlerFunc   { return s.HandleProjectInternalMessages }
func workflowH(s *Server) http.HandlerFunc   { return s.HandleProjectTechnicalWorkflow }
func warrantiesH(s *Server) http.HandlerFunc { return s.HandleWarrantyTickets }
func warrantyH(s *Server) http.HandlerFunc   { return s.HandleWarrantyTicketByID }

func TestAfterSales_AlmacenIsDenied(t *testing.T) {
	srv := &Server{Store: newAfterSalesStore()}
	own := map[string]string{"id": asOwnProject}
	calls := map[string]asCall{
		"list photos":    {http.MethodGet, "/x", own, nil, photosH},
		"upload photo":   {http.MethodPost, "/x", own, map[string]any{"url": "https://cdn.example.com/a.jpg"}, photosH},
		"list messages":  {http.MethodGet, "/x", own, nil, messagesH},
		"post message":   {http.MethodPost, "/x", own, map[string]any{"content": "hola"}, messagesH},
		"workflow":       {http.MethodPatch, "/x", own, map[string]any{"technical_status": "in_review"}, workflowH},
		"list warranty":  {http.MethodGet, "/x", nil, nil, warrantiesH},
		"open warranty":  {http.MethodPost, "/x", nil, map[string]any{"project_id": asOwnProject, "title": "x"}, warrantiesH},
		"get warranty":   {http.MethodGet, "/x", map[string]string{"id": "t-other"}, nil, warrantyH},
		"patch warranty": {http.MethodPatch, "/x", map[string]string{"id": "t-other"}, map[string]any{"title": "y"}, warrantyH},
	}
	for name, c := range calls {
		if w := c.do(t, srv, "alm-1", "almacen"); w.Code != http.StatusForbidden {
			t.Errorf("%s: almacén must get 403, got %d: %s", name, w.Code, w.Body.String())
		}
	}
}

func TestAfterSales_VendedorOutsidePortfolioGets404(t *testing.T) {
	store := newAfterSalesStore()
	srv := &Server{Store: store}
	other := map[string]string{"id": asOtherProject}
	calls := map[string]asCall{
		"list photos":   {http.MethodGet, "/x", other, nil, photosH},
		"upload photo":  {http.MethodPost, "/x", other, map[string]any{"url": "https://cdn.example.com/a.jpg"}, photosH},
		"list messages": {http.MethodGet, "/x", other, nil, messagesH},
		"post message":  {http.MethodPost, "/x", other, map[string]any{"content": "hola"}, messagesH},
		"open warranty": {http.MethodPost, "/x", nil, map[string]any{"project_id": asOtherProject, "title": "x"}, warrantiesH},
		"get warranty":  {http.MethodGet, "/x", map[string]string{"id": "t-other"}, nil, warrantyH},
	}
	for name, c := range calls {
		if w := c.do(t, srv, "v-own", "vendedor"); w.Code != http.StatusNotFound {
			t.Errorf("%s: vendedor outside the portfolio must get 404, got %d: %s", name, w.Code, w.Body.String())
		}
	}
	// The list is narrowed to the seller's own portfolio in storage.
	if w := (asCall{http.MethodGet, "/x", nil, nil, warrantiesH}).do(t, srv, "v-own", "vendedor"); w.Code != http.StatusOK || store.listOwner != "v-own" {
		t.Fatalf("vendedor list: code=%d owner filter=%q", w.Code, store.listOwner)
	}
	if w := (asCall{http.MethodGet, "/x", nil, nil, warrantiesH}).do(t, srv, "g-1", "gerente_ventas"); w.Code != http.StatusOK || store.listOwner != "" {
		t.Fatalf("gerente list must not be narrowed: code=%d owner=%q", w.Code, store.listOwner)
	}
	// Vendedor never moves the technical workflow, even on their own project.
	own := map[string]string{"id": asOwnProject}
	if w := (asCall{http.MethodPatch, "/x", own, map[string]any{"technical_status": "in_review"}, workflowH}).do(t, srv, "v-own", "vendedor"); w.Code != http.StatusForbidden {
		t.Fatalf("vendedor workflow: want 403, got %d", w.Code)
	}
	// Nor hard-deletes a ticket.
	if w := (asCall{http.MethodDelete, "/x", map[string]string{"id": "t-other"}, nil, warrantyH}).do(t, srv, "v-other", "vendedor"); w.Code != http.StatusForbidden {
		t.Fatalf("vendedor delete: want 403, got %d", w.Code)
	}
}

func TestAfterSales_JSONPhotoRejectsServerMedia(t *testing.T) {
	store := newAfterSalesStore()
	srv := &Server{Store: store}
	own := map[string]string{"id": asOwnProject}
	for _, url := range []string{
		"/api/media/0123456789abcdef0123456789abcdef.png", // another resource's file
		"https://granete.example.com/api/media/0123456789abcdef0123456789abcdef.png",
		"http://cdn.example.com/a.jpg",
		"cdn.example.com/a.jpg",
		"//cdn.example.com/a.jpg",
	} {
		w := (asCall{http.MethodPost, "/x", own, map[string]any{"url": url}, photosH}).do(t, srv, "v-own", "vendedor")
		if w.Code != http.StatusBadRequest {
			t.Errorf("url %q: want 400, got %d", url, w.Code)
		}
	}
	if store.createdPhoto != nil {
		t.Fatal("no photo may be stored for a rejected url")
	}
	w := (asCall{http.MethodPost, "/x", own, map[string]any{"url": "https://cdn.example.com/a.jpg"}, photosH}).do(t, srv, "v-own", "vendedor")
	if w.Code != http.StatusCreated || store.createdPhoto == nil || store.createdPhoto.MediaFile != "" {
		t.Fatalf("external https photo: code=%d photo=%+v", w.Code, store.createdPhoto)
	}
}

func TestAfterSales_PhotoMustBelongToPathProject(t *testing.T) {
	store := newAfterSalesStore()
	store.photo = &domain.ProjectPhoto{ID: "ph-1", ProjectID: asOtherProject, MediaFile: "0123456789abcdef0123456789abcdef.png"}
	srv := &Server{Store: store}
	// Admin sees both projects; the photo of project B is not reachable
	// through project A's path.
	for _, method := range []string{http.MethodPatch, http.MethodDelete} {
		c := asCall{method, "/x", map[string]string{"id": asOwnProject, "photoId": "ph-1"}, map[string]any{"caption": "x"}, photoByIDH}
		if w := c.do(t, srv, "admin-1", "admin"); w.Code != http.StatusNotFound {
			t.Errorf("%s: want 404 for a photo of another project, got %d", method, w.Code)
		}
	}
}

func TestAfterSales_WarrantyServerOwnedFieldsAndAudit(t *testing.T) {
	store := newAfterSalesStore()
	srv := &Server{Store: store}
	w := (asCall{http.MethodPost, "/x", nil, map[string]any{
		"id": "forged-id", "ticket_number": "GAR-FORGED", "status": "resolved",
		"customer_id": "cust-other", "project_id": asOwnProject, "title": "Frente rayado",
	}, warrantiesH}).do(t, srv, "v-own", "vendedor")
	if w.Code != http.StatusCreated {
		t.Fatalf("create: %d %s", w.Code, w.Body.String())
	}
	got := store.createdTicket
	if got.ID == "forged-id" || got.TicketNumber == "GAR-FORGED" || got.Status != domain.WarrantyStatusOpen ||
		got.CustomerID == nil || *got.CustomerID != "cust-own" {
		t.Fatalf("server-owned fields taken from the client: %+v", got)
	}
	if w := (asCall{http.MethodPost, "/x", nil, map[string]any{"project_id": asOwnProject, "title": "x", "category": "bogus"}, warrantiesH}).do(t, srv, "v-own", "vendedor"); w.Code != http.StatusBadRequest {
		t.Fatalf("invalid category: want 400, got %d", w.Code)
	}
	// Manager delete is audited in the same request.
	if w := (asCall{http.MethodDelete, "/x", map[string]string{"id": "t-other"}, nil, warrantyH}).do(t, srv, "gv-1", "gerente_ventas"); w.Code != http.StatusOK {
		t.Fatalf("delete: %d %s", w.Code, w.Body.String())
	}
	if store.deletedTicket != "t-other" || len(store.auditEvents) != 1 || store.auditEvents[0].EventType != "warranty_ticket_deleted" {
		t.Fatalf("delete must be audited: deleted=%q audit=%+v", store.deletedTicket, store.auditEvents)
	}
}

func TestAfterSales_TechnicalWorkflowGuards(t *testing.T) {
	store := newAfterSalesStore()
	srv := &Server{Store: store}
	own := map[string]string{"id": asOwnProject}
	bad := []map[string]any{
		{"technical_status": "completed"},    // not reachable from pending_assignment
		{"technical_status": "made_up"},      // unknown
		{"assigned_engineer_id": "not-uuid"}, // malformed
		{"installation_scheduled_date": "x"}, // malformed date
	}
	for _, body := range bad {
		if w := (asCall{http.MethodPatch, "/x", own, body, workflowH}).do(t, srv, "ing-1", "ingeniero"); w.Code != http.StatusBadRequest {
			t.Errorf("%v: want 400, got %d", body, w.Code)
		}
	}
	if store.workflowSet {
		t.Fatal("no rejected request may write")
	}
	// force_release is a floor-supervisor call.
	store.projects[asOwnProject].TechnicalStatus = "in_workshop"
	if w := (asCall{http.MethodPatch, "/x", own, map[string]any{"technical_status": "ready_to_install", "force_release": true}, workflowH}).do(t, srv, "p-1", "produccion"); w.Code != http.StatusForbidden {
		t.Fatalf("produccion force_release: want 403, got %d", w.Code)
	}
	// survey_completed_at is stamped by the server: the client value is only intent.
	store.projects[asOwnProject].TechnicalStatus = "pending_assignment"
	w := (asCall{http.MethodPatch, "/x", own, map[string]any{"technical_status": "in_review", "survey_completed_at": "1999-01-01T00:00:00Z"}, workflowH}).do(t, srv, "ing-1", "ingeniero")
	if w.Code != http.StatusOK || store.surveyAt == nil || *store.surveyAt == "1999-01-01T00:00:00Z" {
		t.Fatalf("survey must be server-stamped: code=%d survey=%v body=%s", w.Code, store.surveyAt, w.Body.String())
	}
}

func TestAfterSales_ShowcaseHidesOtherSellersCustomers(t *testing.T) {
	store := newAfterSalesStore()
	store.showcase = []domain.ShowcasePhotoItem{
		{ID: "a", CustomerName: "Cliente propio", OwnerUserID: "v-own"},
		{ID: "b", CustomerName: "Cliente ajeno", OwnerUserID: "v-other"},
	}
	srv := &Server{Store: store}
	w := (asCall{http.MethodGet, "/x", nil, nil, func(s *Server) http.HandlerFunc { return s.HandleShowcasePhotos }}).do(t, srv, "v-own", "vendedor")
	var items []domain.ShowcasePhotoItem
	if err := json.Unmarshal(w.Body.Bytes(), &items); err != nil || len(items) != 2 {
		t.Fatalf("decode showcase: %v %s", err, w.Body.String())
	}
	if items[0].CustomerName != "Cliente propio" || items[1].CustomerName != "" {
		t.Fatalf("vendedor must only see own customers: %+v", items)
	}
	if w := (asCall{http.MethodGet, "/x", nil, nil, func(s *Server) http.HandlerFunc { return s.HandleShowcasePhotos }}).do(t, srv, "alm-1", "almacen"); w.Code != http.StatusForbidden {
		t.Fatalf("almacén showcase: want 403, got %d", w.Code)
	}
}

// #1966: the current flow never records the workshop steps by hand; the
// physical units on the truck are the proof. One missing unit still blocks.
func TestTechnicalWorkflow_LoadedUnitsReleaseTheDelivery(t *testing.T) {
	for _, c := range []struct {
		name   string
		last   domain.ModuleUnitStatus
		target string
		want   int
	}{
		{"every unit loaded", domain.ModuleUnitStatusLoaded, "ready_to_install", http.StatusOK},
		{"one unit still packaged", domain.ModuleUnitStatusPackaged, "ready_to_install", http.StatusBadRequest},
		{"loading proves nothing past the delivery", domain.ModuleUnitStatusLoaded, "completed", http.StatusBadRequest},
	} {
		t.Run(c.name, func(t *testing.T) {
			store := newAfterSalesStore()
			project := store.projects[asOwnProject]
			project.TechnicalStatus = ""
			project.Items = []domain.ProjectItem{{ID: "line", Quantity: 2}}
			project.ModuleUnits = []domain.ModuleUnitExecution{{ID: "u1", Status: domain.ModuleUnitStatusLoaded}, {ID: "u2", Status: c.last}}
			w := (asCall{http.MethodPatch, "/x", map[string]string{"id": asOwnProject}, map[string]any{"technical_status": c.target}, workflowH}).do(t, &Server{Store: store}, "p-1", "produccion")
			if w.Code != c.want || store.workflowSet != (c.want == http.StatusOK) {
				t.Fatalf("code=%d want=%d written=%v body=%s", w.Code, c.want, store.workflowSet, w.Body.String())
			}
		})
	}
}
