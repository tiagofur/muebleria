package api

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/tiagofur/muebles-backend/internal/domain"
)

// #1831 M11 — a vendedor without the cost flag (VendedorCanViewCosts=false,
// the default) never receives module labor cost nor template margin/labor,
// and the costs of a project they create are server-owned.

type costTemplateStore struct {
	stubStore
	template *domain.ProjectTemplate
}

func (s *costTemplateStore) GetProjectTemplateByID(_ context.Context, id string) (*domain.ProjectTemplate, error) {
	if s.template != nil && s.template.ID == id {
		cp := *s.template
		return &cp, nil
	}
	return nil, errors.New("template not found")
}

func TestCostRedaction_ModulesHideLaborCostForVendedor(t *testing.T) {
	store := &costTemplateStore{}
	store.catalogOverride = &domain.Catalog{Modules: []domain.Module{{ID: "m1", Name: "Bajo 60", BaseLaborCost: 450}}}
	store.moduleReturnedByID = &domain.Module{ID: "m1", Name: "Bajo 60", BaseLaborCost: 450}
	srv := &Server{Store: store}

	for _, tc := range []struct {
		role string
		want float64
	}{{"vendedor", 0}, {"almacen", 0}, {"admin", 450}} {
		req := withClaims(httptest.NewRequest(http.MethodGet, "/api/catalog/modules", nil), "u1", tc.role)
		rr := httptest.NewRecorder()
		srv.HandleModules(rr, req)
		var list []domain.Module
		if err := json.Unmarshal(rr.Body.Bytes(), &list); err != nil || len(list) != 1 {
			t.Fatalf("%s list: %v %s", tc.role, err, rr.Body.String())
		}
		if list[0].BaseLaborCost != tc.want {
			t.Errorf("%s list: base_labor_cost=%v, want %v", tc.role, list[0].BaseLaborCost, tc.want)
		}

		req = withClaims(httptest.NewRequest(http.MethodGet, "/api/catalog/modules/m1", nil), "u1", tc.role)
		req.SetPathValue("id", "m1")
		rr = httptest.NewRecorder()
		srv.HandleModuleByID(rr, req)
		var one domain.Module
		if err := json.Unmarshal(rr.Body.Bytes(), &one); err != nil {
			t.Fatalf("%s get: %v", tc.role, err)
		}
		if one.BaseLaborCost != tc.want {
			t.Errorf("%s get: base_labor_cost=%v, want %v", tc.role, one.BaseLaborCost, tc.want)
		}
		// The stub hands out the same pointer: restore it for the next role.
		store.moduleReturnedByID.BaseLaborCost = 450
		store.catalogOverride.Modules[0].BaseLaborCost = 450
	}
}

func TestCostRedaction_TemplatesHideMarginForVendedor(t *testing.T) {
	store := &costTemplateStore{template: &domain.ProjectTemplate{ID: "tpl-1", MarginFactor: 1.6, LaborFixedCost: 900}}
	store.listProjectTemplates = []domain.ProjectTemplate{{ID: "tpl-1", MarginFactor: 1.6, LaborFixedCost: 900}}
	srv := &Server{Store: store}

	req := withClaims(httptest.NewRequest(http.MethodGet, "/api/project-templates", nil), "v1", "vendedor")
	rr := httptest.NewRecorder()
	srv.HandleProjectTemplates(rr, req)
	if strings.Contains(rr.Body.String(), "1.6") || strings.Contains(rr.Body.String(), "900") {
		t.Fatalf("vendedor template list leaks costs: %s", rr.Body.String())
	}

	req = withClaims(httptest.NewRequest(http.MethodGet, "/api/project-templates/tpl-1", nil), "v1", "vendedor")
	req.SetPathValue("id", "tpl-1")
	rr = httptest.NewRecorder()
	srv.HandleProjectTemplateByID(rr, req)
	var tpl domain.ProjectTemplate
	if err := json.Unmarshal(rr.Body.Bytes(), &tpl); err != nil || tpl.MarginFactor != 0 || tpl.LaborFixedCost != 0 {
		t.Fatalf("vendedor template get leaks costs: %v %s", err, rr.Body.String())
	}

	// A cost-seeing role still gets them.
	store.listProjectTemplates[0] = domain.ProjectTemplate{ID: "tpl-1", MarginFactor: 1.6, LaborFixedCost: 900}
	req = withClaims(httptest.NewRequest(http.MethodGet, "/api/project-templates", nil), "g1", "gerente_ventas")
	rr = httptest.NewRecorder()
	srv.HandleProjectTemplates(rr, req)
	if !strings.Contains(rr.Body.String(), `"margin_factor":1.6`) {
		t.Fatalf("gerente must see template costs: %s", rr.Body.String())
	}
}

func TestCostRedaction_VendedorCreateCostsAreServerOwned(t *testing.T) {
	store := &costTemplateStore{template: &domain.ProjectTemplate{ID: "tpl-1", MarginFactor: 1.6, LaborFixedCost: 900}}
	srv := &Server{Store: store}
	create := func(body string) *httptest.ResponseRecorder {
		req := withClaims(httptest.NewRequest(http.MethodPost, "/api/projects", strings.NewReader(body)), "v1", "vendedor")
		req.Header.Set("Content-Type", "application/json")
		rr := httptest.NewRecorder()
		srv.HandleProjects(rr, req)
		return rr
	}
	const customer = `"customer_id":"11111111-1111-1111-1111-111111111111","currency":"MXN"`

	// From a template: the template's real costs, whatever the client sent
	// (its redacted template read gave it 0).
	if rr := create(`{"name":"Cocina",` + customer + `,"margin_factor":0,"labor_fixed_cost":0,"source_template_id":"tpl-1"}`); rr.Code != http.StatusCreated {
		t.Fatalf("create from template: %d %s", rr.Code, rr.Body.String())
	}
	if p := store.lastCreatedProject; p.MarginFactor != 1.6 || p.LaborFixedCost != 900 {
		t.Fatalf("template costs not applied: margin=%v labor=%v", p.MarginFactor, p.LaborFixedCost)
	}

	// Without a template: workshop defaults, never the client's numbers.
	if rr := create(`{"name":"Cocina",` + customer + `,"margin_factor":9.9,"labor_fixed_cost":1}`); rr.Code != http.StatusCreated {
		t.Fatalf("plain create: %d %s", rr.Code, rr.Body.String())
	}
	if p := store.lastCreatedProject; p.MarginFactor != 1.35 || p.LaborFixedCost != 0 {
		t.Fatalf("workshop defaults not applied: margin=%v labor=%v", p.MarginFactor, p.LaborFixedCost)
	}

	// Unknown template: explicit 400, no silent default.
	if rr := create(`{"name":"Cocina",` + customer + `,"source_template_id":"nope"}`); rr.Code != http.StatusBadRequest {
		t.Fatalf("unknown template: want 400, got %d", rr.Code)
	}
}
