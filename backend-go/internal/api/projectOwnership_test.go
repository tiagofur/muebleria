package api

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/tiagofur/muebles-backend/internal/application"
	"github.com/tiagofur/muebles-backend/internal/auth"
	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/storage"
)

// #327 hardening: project organization ownership is server-authoritative.
// Create validates the requested organizations against the caller's live
// memberships (manufacturing must be a factory); update ignores client copies
// and sales-organization callers never see — nor wipe — manufacturing data.

func withOrgClaims(req *http.Request, userID, orgID string, roles ...string) *http.Request {
	claims := &auth.Claims{
		UserID: userID, OrgID: orgID, Email: userID + "@test.com",
		Roles: roles,
	}
	if len(roles) > 0 {
		claims.Role = roles[0]
	}
	return req.WithContext(context.WithValue(req.Context(), UserContextKey, claims))
}

func membershipFor(userID, orgID string, orgType domain.OrganizationType, roles ...domain.UserRole) domain.MembershipWithOrg {
	return domain.MembershipWithOrg{
		Membership: domain.Membership{
			OrganizationID: orgID, UserID: userID,
			Roles: roles, Status: domain.MembershipStatusActive,
		},
		Organization: domain.Organization{
			ID: orgID, Name: "Org " + orgID, Slug: orgID, Type: orgType, Status: domain.OrganizationStatusActive, CredentialVersion: 1,
		},
	}
}

func orgIDs(t *testing.T, rr *httptest.ResponseRecorder) (sales, mfg string) {
	t.Helper()
	var p domain.Project
	if err := json.Unmarshal(rr.Body.Bytes(), &p); err != nil {
		t.Fatalf("decoding response: %v (body=%s)", err, rr.Body.String())
	}
	return p.SalesOrganizationID, p.ManufacturingOrganizationID
}

func TestProjectOrgOwnership_CreateRejectsForeignOrg(t *testing.T) {
	const orgSales, orgOther = "org-sales", "org-other"
	srv := &Server{Store: &stubStore{
		membershipsByUser: map[string][]domain.MembershipWithOrg{
			"u1": {membershipFor("u1", orgSales, domain.OrganizationTypeStore, domain.RoleVendedor)},
		},
	}}
	body := strings.NewReader(`{"name":"Cocina","customer_id":"11111111-1111-1111-1111-111111111111","currency":"MXN","sales_organization_id":"` + orgOther + `"}`)
	req := withOrgClaims(httptest.NewRequest(http.MethodPost, "/api/projects", body), "u1", orgSales, string(domain.RoleVendedor))
	req.Header.Set("Content-Type", "application/json")
	rr := httptest.NewRecorder()

	srv.HandleProjects(rr, req)

	if rr.Code != http.StatusForbidden {
		t.Fatalf("status = %d, want 403 (body=%s)", rr.Code, rr.Body.String())
	}
	if msg := errorBody(t, rr); !strings.Contains(msg, "no pertenecés") {
		t.Errorf("error message = %q, want it to mention membership", msg)
	}
}

// relationshipStubStore answers with the relationships of the workshop (#453).
type relationshipStubStore struct {
	*stubStore
	relationships []domain.OrganizationRelationship
}

var _ application.RelationshipStore = (*relationshipStubStore)(nil)

func (s *relationshipStubStore) WithinTenantTx(ctx context.Context, _ storage.TenantActor, run func(context.Context) error) error {
	return run(ctx)
}

func (s *relationshipStubStore) GetOrganizationRelationship(_ context.Context, id string) (*domain.OrganizationRelationship, error) {
	for _, item := range s.relationships {
		if item.ID == id {
			return &item, nil
		}
	}
	return nil, storage.ErrRelationshipNotFound
}

func (s *relationshipStubStore) ListOrganizationRelationships(_ context.Context, q storage.RelationshipQuery) (*storage.RelationshipPage, error) {
	page := &storage.RelationshipPage{}
	for _, item := range s.relationships {
		if item.Status == q.Status && (q.CounterpartyID == "" || item.Has(q.CounterpartyID)) {
			page.Items = append(page.Items, item)
		}
	}
	return page, nil
}

func (s *relationshipStubStore) TransitionOrganizationRelationship(context.Context, string, domain.RelationshipStatus, string, int64) (*domain.OrganizationRelationship, error) {
	return nil, storage.ErrRelationshipNotFound
}

func (s *relationshipStubStore) GetOrganizationEntitlements(context.Context, string) (*domain.OrganizationEntitlements, error) {
	return &domain.OrganizationEntitlements{}, nil
}

func (s *relationshipStubStore) ApplyRelationshipTerms(context.Context, string, domain.RelationshipTerms, int64) (*domain.OrganizationRelationship, error) {
	return nil, storage.ErrRelationshipNotFound
}

func (s *relationshipStubStore) SetRelationshipTermsProposal(context.Context, string, *domain.RelationshipTerms, int64) (*domain.OrganizationRelationship, error) {
	return nil, storage.ErrRelationshipNotFound
}

func (s *relationshipStubStore) LockSalesPartnerCount(context.Context) (int64, error) {
	return 0, nil
}

func TestProjectOrgOwnership_RelationshipDecidesTheFactory(t *testing.T) {
	const (
		orgStore  = "10000000-0000-0000-0000-000000000001"
		factoryA  = "10000000-0000-0000-0000-00000000000a"
		factoryB  = "10000000-0000-0000-0000-00000000000b"
		stranger  = "10000000-0000-0000-0000-00000000000c"
		suspended = "10000000-0000-0000-0000-00000000000d"
	)
	link := func(factory string, status domain.RelationshipStatus, capabilities ...domain.RelationshipCapability) domain.OrganizationRelationship {
		party := func(id string, kind domain.OrganizationType) domain.RelationshipOrganization {
			return domain.RelationshipOrganization{ID: id, Name: "Org " + id, Type: kind, Operational: true}
		}
		return domain.OrganizationRelationship{
			ID: "relationship-" + factory, Type: domain.RelationshipTypeSalesChannel, Status: status, Capabilities: capabilities,
			Source: party(factory, domain.OrganizationTypeFactory), Target: party(orgStore, domain.OrganizationTypeStore),
			ValidFrom: time.Now().Add(-time.Hour),
		}
	}
	manufacture := domain.RelationshipManufacturingCreate
	a, b := link(factoryA, domain.RelationshipStatusActive, manufacture), link(factoryB, domain.RelationshipStatusActive, manufacture)
	for _, test := range []struct {
		name          string
		factory       string
		kind          domain.OrganizationType
		relationships []domain.OrganizationRelationship
		status        int
		code          string
		want          string
	}{
		{name: "the only one by default", relationships: []domain.OrganizationRelationship{a}, status: 201, want: factoryA},
		{name: "itself is not a factory", factory: orgStore, relationships: []domain.OrganizationRelationship{a}, status: 201, want: factoryA},
		{name: "one of several", factory: factoryB, relationships: []domain.OrganizationRelationship{a, b}, status: 201, want: factoryB},
		{name: "several and none chosen", relationships: []domain.OrganizationRelationship{a, b}, status: 422, code: "FACTORY_CHOICE_REQUIRED"},
		{name: "no relationship", status: 403, code: "FACTORY_NOT_AUTHORIZED"},
		{name: "a member of a factory without a relationship", factory: stranger, relationships: []domain.OrganizationRelationship{a}, status: 403, code: "FACTORY_NOT_AUTHORIZED"},
		{name: "not an identifier", factory: "x", relationships: []domain.OrganizationRelationship{a}, status: 403, code: "FACTORY_NOT_AUTHORIZED"},
		{name: "suspended", factory: suspended, relationships: []domain.OrganizationRelationship{link(suspended, domain.RelationshipStatusSuspended, manufacture)}, status: 403, code: "FACTORY_NOT_AUTHORIZED"},
		{name: "manufacturing not agreed", relationships: []domain.OrganizationRelationship{link(factoryA, domain.RelationshipStatusActive, domain.RelationshipCatalogConsume)}, status: 403, code: "FACTORY_NOT_AUTHORIZED"},
		{name: "a factory manufactures its own", kind: domain.OrganizationTypeFactory, relationships: []domain.OrganizationRelationship{a}, status: 201},
	} {
		t.Run(test.name, func(t *testing.T) {
			if test.kind == "" {
				test.kind = domain.OrganizationTypeStore
			}
			own := membershipFor("u1", orgStore, test.kind, domain.RoleVendedor)
			store := &relationshipStubStore{relationships: test.relationships, stubStore: &stubStore{
				getOrgByID: &own.Organization,
				membershipsByUser: map[string][]domain.MembershipWithOrg{
					"u1": {own, membershipFor("u1", stranger, domain.OrganizationTypeFactory, domain.RoleAdmin)},
				},
			}}
			body := strings.NewReader(`{"name":"Cocina","customer_id":"11111111-1111-1111-1111-111111111111","currency":"MXN","manufacturing_organization_id":"` + test.factory + `"}`)
			req := withOrgClaims(httptest.NewRequest(http.MethodPost, "/api/projects", body), "u1", orgStore, string(domain.RoleVendedor))
			req.Header.Set("Content-Type", "application/json")
			rr := httptest.NewRecorder()
			(&Server{Store: store}).HandleProjects(rr, req)
			if rr.Code != test.status || !strings.Contains(rr.Body.String(), test.code) {
				t.Fatalf("got %d %s, want %d %s", rr.Code, rr.Body.String(), test.status, test.code)
			}
			if test.status != http.StatusCreated {
				if store.lastCreatedProject != nil {
					t.Fatal("the refused project was persisted")
				}
				return
			}
			got := store.lastCreatedProject
			relationship := ""
			if test.want != "" {
				relationship = "relationship-" + test.want
			}
			if got.ManufacturingOrganizationID != test.want || got.ManufacturingRelationshipID != relationship {
				t.Fatalf("factory=%q relationship=%q", got.ManufacturingOrganizationID, got.ManufacturingRelationshipID)
			}
		})
	}
}

// A sales-organization caller must not receive manufacturing-internal data
// for a project manufactured by another organization (#327 no-leak rule).
func TestProjectOrgOwnership_GetRedactsManufacturingForSalesOrg(t *testing.T) {
	const orgSales, orgFactory = "org-sales", "org-factory"
	existing := &domain.Project{
		ID:                          "p1",
		Name:                        "Cocina compartida",
		OwnerUserID:                 "u1",
		SalesOrganizationID:         orgSales,
		ManufacturingOrganizationID: orgFactory,
		CutPlan:                     json.RawMessage(`{"sheets":1}`),
		EngineeringLog:              json.RawMessage(`[{"e":"cut"}]`),
		PartInstances:               []domain.PartInstance{{ID: "pi1"}},
	}
	srv := &Server{Store: &stubStore{projectReturnedByID: existing}}
	req := withOrgClaims(httptest.NewRequest(http.MethodGet, "/api/projects/p1", nil), "u1", orgSales, string(domain.RoleVendedor))
	req.SetPathValue("id", "p1")
	rr := httptest.NewRecorder()

	srv.HandleProjectByID(rr, req)

	if rr.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200 (body=%s)", rr.Code, rr.Body.String())
	}
	var got domain.Project
	if err := json.Unmarshal(rr.Body.Bytes(), &got); err != nil {
		t.Fatalf("decoding response: %v", err)
	}
	if got.CutPlan != nil || got.EngineeringLog != nil || len(got.PartInstances) != 0 {
		t.Fatalf("sales org must not see manufacturing data: cut=%v log=%v parts=%d",
			got.CutPlan != nil, got.EngineeringLog != nil, len(got.PartInstances))
	}
	// Commercial identity stays visible so the store can keep selling.
	if got.SalesOrganizationID != orgSales || got.ManufacturingOrganizationID != orgFactory {
		t.Errorf("org identity must stay visible: sales=%q mfg=%q", got.SalesOrganizationID, got.ManufacturingOrganizationID)
	}
}

// The manufacturing organization always sees the full payload.
func TestProjectOrgOwnership_GetKeepsManufacturingForFactoryOrg(t *testing.T) {
	const orgSales, orgFactory = "org-sales", "org-factory"
	existing := &domain.Project{
		ID:                          "p1",
		Name:                        "Cocina compartida",
		SalesOrganizationID:         orgSales,
		ManufacturingOrganizationID: orgFactory,
		CutPlan:                     json.RawMessage(`{"sheets":1}`),
	}
	srv := &Server{Store: &stubStore{projectReturnedByID: existing}}
	req := withOrgClaims(httptest.NewRequest(http.MethodGet, "/api/projects/p1", nil), "u2", orgFactory, string(domain.RoleProduccion))
	req.SetPathValue("id", "p1")
	rr := httptest.NewRecorder()

	srv.HandleProjectByID(rr, req)

	if rr.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200 (body=%s)", rr.Code, rr.Body.String())
	}
	var got domain.Project
	if err := json.Unmarshal(rr.Body.Bytes(), &got); err != nil {
		t.Fatalf("decoding response: %v", err)
	}
	if got.CutPlan == nil {
		t.Fatal("manufacturing org must see the cut plan")
	}
}

// Update must ignore client-sent ownership copies and must not let a sales
// caller's round-trip PUT wipe the manufacturing payload.
func TestProjectOrgOwnership_UpdatePreservesOwnershipAndManufacturing(t *testing.T) {
	const orgSales, orgFactory, orgEvil = "org-sales", "org-factory", "org-evil"
	existing := &domain.Project{
		ID:                          "p1",
		Name:                        "Cocina compartida",
		Status:                      domain.StatusDraft,
		OwnerUserID:                 "u1",
		SalesOrganizationID:         orgSales,
		ManufacturingOrganizationID: orgFactory,
		CutPlan:                     json.RawMessage(`{"sheets":1}`),
		EngineeringLog:              json.RawMessage(`[{"e":"cut"}]`),
	}
	store := &stubStore{projectReturnedByID: existing}
	srv := &Server{Store: store}
	// The sales caller attempts to repoint both orgs at orgEvil.
	body := strings.NewReader(`{"id":"p1","name":"Hack","customer_id":"11111111-1111-1111-1111-111111111111","currency":"MXN","owner_user_id":"u1","status":"draft","items":[],` +
		`"sales_organization_id":"` + orgEvil + `","manufacturing_organization_id":"` + orgEvil + `"}`)
	req := withOrgClaims(httptest.NewRequest(http.MethodPut, "/api/projects/p1", body), "u1", orgSales, string(domain.RoleVendedor))
	req.SetPathValue("id", "p1")
	req.Header.Set("Content-Type", "application/json")
	rr := httptest.NewRecorder()

	srv.HandleProjectByID(rr, req)

	if rr.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200 (body=%s)", rr.Code, rr.Body.String())
	}
	sales, mfg := orgIDs(t, rr)
	if sales != orgSales || mfg != orgFactory {
		t.Fatalf("ownership was reassigned: sales=%q mfg=%q, want %q/%q", sales, mfg, orgSales, orgFactory)
	}
	if store.lastUpdatedProject == nil {
		t.Fatal("update did not reach the stub store")
	}
	upd := store.lastUpdatedProject
	if upd.SalesOrganizationID != orgSales || upd.ManufacturingOrganizationID != orgFactory {
		t.Fatalf("persisted ownership changed: sales=%q mfg=%q", upd.SalesOrganizationID, upd.ManufacturingOrganizationID)
	}
	if upd.CutPlan == nil || upd.EngineeringLog == nil {
		t.Fatal("sales PUT must restore (not wipe) the stored manufacturing payload")
	}
}

// F178: manufacturing subresources are factory-only. The wrapper returns the
// same 404 as a missing project for the sales org (never confirms existence)
// and passes the manufacturing org through.
func TestManufacturingOnly_RouteGate(t *testing.T) {
	const orgSales, orgFactory = "org-sales", "org-factory"
	newSrv := func() *Server {
		return &Server{Store: &stubStore{projectReturnedByID: &domain.Project{
			ID:                          "p1",
			Name:                        "Split",
			SalesOrganizationID:         orgSales,
			ManufacturingOrganizationID: orgFactory,
		}}}
	}
	wrapped := func(srv *Server) http.HandlerFunc {
		return srv.manufacturingOnly(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			w.WriteHeader(http.StatusOK)
		}))
	}

	req := withOrgClaims(httptest.NewRequest(http.MethodGet, "/api/projects/p1/part-executions", nil),
		"u1", orgSales, string(domain.RoleAdmin))
	req.SetPathValue("id", "p1")
	rr := httptest.NewRecorder()
	wrapped(newSrv()).ServeHTTP(rr, req)
	if rr.Code != http.StatusNotFound {
		t.Fatalf("sales org on manufacturing route: got %d, want 404 (body=%s)", rr.Code, rr.Body.String())
	}

	req = withOrgClaims(httptest.NewRequest(http.MethodGet, "/api/projects/p1/part-executions", nil),
		"u2", orgFactory, string(domain.RoleProduccion))
	req.SetPathValue("id", "p1")
	rr = httptest.NewRecorder()
	wrapped(newSrv()).ServeHTTP(rr, req)
	if rr.Code != http.StatusOK {
		t.Fatalf("manufacturing org on manufacturing route: got %d, want 200", rr.Code)
	}
}

// F178: the aggregate redaction also covers the subprocess payloads loaded by
// GetProjectByID (MRP planning, quality, job costing).
func TestProjectOrgOwnership_GetRedactsSubprocessesForSalesOrg(t *testing.T) {
	const orgSales, orgFactory = "org-sales", "org-factory"
	existing := &domain.Project{
		ID:                          "p1",
		Name:                        "Split",
		OwnerUserID:                 "u1",
		SalesOrganizationID:         orgSales,
		ManufacturingOrganizationID: orgFactory,
		CutPlan:                     json.RawMessage(`{"sheets":1}`),
		MaterialPlanning:            &domain.MaterialPlanning{ID: "mrp-1"},
		Quality:                     &domain.QualityJob{ID: "q-1"},
		Costing:                     &domain.JobCosting{ID: "jc-1"},
	}
	srv := &Server{Store: &stubStore{projectReturnedByID: existing}}
	req := withOrgClaims(httptest.NewRequest(http.MethodGet, "/api/projects/p1", nil), "u1", orgSales, string(domain.RoleVendedor))
	req.SetPathValue("id", "p1")
	rr := httptest.NewRecorder()

	srv.HandleProjectByID(rr, req)

	if rr.Code != http.StatusOK {
		t.Fatalf("status = %d (body=%s)", rr.Code, rr.Body.String())
	}
	if strings.Contains(rr.Body.String(), "material_planning") ||
		strings.Contains(rr.Body.String(), "quality") ||
		strings.Contains(rr.Body.String(), "costing") ||
		strings.Contains(rr.Body.String(), "cut_plan") {
		t.Fatalf("sales org must not see manufacturing/subprocess payloads: %s", rr.Body.String())
	}
}
