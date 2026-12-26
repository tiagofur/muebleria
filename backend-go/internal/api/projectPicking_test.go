package api

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/tiagofur/muebles-backend/internal/domain"
)

func TestPicking_ListVisibleToPurchasingRoles(t *testing.T) {
	store := &stubStore{
		pickingList: []domain.ProjectPicking{
			{ProjectID: "p1", Material: "herrajes", Status: "despachado"},
			{ProjectID: "p1", Material: "tableros", Status: "pendiente"},
		},
	}
	srv := &Server{Store: store}

	for _, role := range []domain.UserRole{domain.RoleAdmin, domain.RoleGerenteProduccion, domain.RoleAlmacen} {
		req := withClaims(httptest.NewRequest(http.MethodGet, "/api/picking", nil), "u1", string(role))
		rr := httptest.NewRecorder()
		srv.HandlePickingList(rr, req)
		if rr.Code != http.StatusOK {
			t.Fatalf("role %s: status %d want 200 (body=%s)", role, rr.Code, rr.Body.String())
		}
		var got []domain.ProjectPicking
		if err := json.Unmarshal(rr.Body.Bytes(), &got); err != nil {
			t.Fatalf("decoding: %v", err)
		}
		if len(got) != 2 || got[0].ProjectID != "p1" || got[0].Material != "herrajes" {
			t.Fatalf("role %s: %#v", role, got)
		}
	}
}

func TestPicking_ListDeniedToOtherRoles(t *testing.T) {
	srv := &Server{Store: &stubStore{}}
	for _, role := range []domain.UserRole{domain.RoleIngeniero, domain.RoleProduccion, domain.RoleVendedor, domain.RoleUser} {
		req := withClaims(httptest.NewRequest(http.MethodGet, "/api/picking", nil), "u1", string(role))
		rr := httptest.NewRecorder()
		srv.HandlePickingList(rr, req)
		if rr.Code != http.StatusForbidden {
			t.Fatalf("role %s: status %d want 403 (body=%s)", role, rr.Code, rr.Body.String())
		}
	}
}

const pickingTestProject = "c2000000-0000-0000-0000-0000000000aa"

func doPicking(srv *Server, action, role, body string) *httptest.ResponseRecorder {
	req := withClaims(httptest.NewRequest(http.MethodPost, "/api/picking/"+action, strings.NewReader(body)), "a1", role)
	req.Header.Set("Content-Type", "application/json")
	rr := httptest.NewRecorder()
	if action == "dispatch" {
		srv.HandlePickingDispatch(rr, req)
	} else {
		srv.HandlePickingRevert(rr, req)
	}
	return rr
}

func TestPicking_CommandsCarryTheListAndTheActor(t *testing.T) {
	for _, role := range []domain.UserRole{domain.RoleAdmin, domain.RoleAlmacen} {
		store := &stubStore{}
		srv := &Server{Store: store}
		if rr := doPicking(srv, "dispatch", string(role), `{"project_id":"`+pickingTestProject+`","material":"herrajes","lines":[{"material_id":" h1 ","quantity":2.5}]}`); rr.Code != http.StatusOK {
			t.Fatalf("%s dispatch: %d %s", role, rr.Code, rr.Body.String())
		}
		cmd := store.pickingDispatches[0]
		if cmd.ProjectID != pickingTestProject || cmd.Material != domain.StockKindHerrajes ||
			len(cmd.Lines) != 1 || cmd.Lines[0] != (domain.PickingDispatchLine{MaterialID: "h1", Quantity: 2.5}) {
			t.Fatalf("command: %+v", cmd)
		}
		if cmd.ByUserID == nil || *cmd.ByUserID != "a1" || cmd.At.IsZero() {
			t.Fatalf("the server must stamp who and when: %+v", cmd)
		}
		if rr := doPicking(srv, "revert", string(role), `{"project_id":"`+pickingTestProject+`","material":"herrajes"}`); rr.Code != http.StatusOK {
			t.Fatalf("%s revert: %d %s", role, rr.Code, rr.Body.String())
		}
		if len(store.pickingReverts) != 1 || store.pickingReverts[0].ByUserID == nil {
			t.Fatalf("revert: %+v", store.pickingReverts)
		}
	}
}

func TestPicking_CommandsDeniedToOtherRoles(t *testing.T) {
	store := &stubStore{}
	srv := &Server{Store: store}
	for _, role := range []domain.UserRole{domain.RoleGerenteProduccion, domain.RoleVendedor, domain.RoleIngeniero, domain.RoleProduccion} {
		for _, action := range []string{"dispatch", "revert"} {
			if rr := doPicking(srv, action, string(role), `{"project_id":"`+pickingTestProject+`","material":"herrajes"}`); rr.Code != http.StatusForbidden {
				t.Fatalf("%s %s: status %d want 403", role, action, rr.Code)
			}
		}
	}
	if len(store.pickingDispatches)+len(store.pickingReverts) != 0 {
		t.Fatal("a denied role must not reach the store")
	}
}

func TestPicking_CommandsRejectInvalidInput(t *testing.T) {
	store := &stubStore{}
	srv := &Server{Store: store}
	for name, tc := range map[string]struct {
		body string
		want int
	}{
		"bad material":    {`{"project_id":"` + pickingTestProject + `","material":"tornillos"}`, http.StatusBadRequest},
		"missing project": {`{"project_id":"","material":"herrajes"}`, http.StatusBadRequest},
		"not a project":   {`{"project_id":"p-nope","material":"herrajes"}`, http.StatusNotFound},
		"zero quantity":   {`{"project_id":"` + pickingTestProject + `","material":"herrajes","lines":[{"material_id":"h1","quantity":0}]}`, http.StatusBadRequest},
		"negative":        {`{"project_id":"` + pickingTestProject + `","material":"herrajes","lines":[{"material_id":"h1","quantity":-1}]}`, http.StatusBadRequest},
		"no material id":  {`{"project_id":"` + pickingTestProject + `","material":"herrajes","lines":[{"material_id":" ","quantity":1}]}`, http.StatusBadRequest},
	} {
		if rr := doPicking(srv, "dispatch", string(domain.RoleAdmin), tc.body); rr.Code != tc.want {
			t.Fatalf("%s: status %d want %d (%s)", name, rr.Code, tc.want, rr.Body.String())
		}
	}
	if len(store.pickingDispatches) != 0 {
		t.Fatal("invalid input must not reach the store")
	}
}

func TestPicking_CommandErrorsMapToStatus(t *testing.T) {
	for _, tc := range []struct {
		err  error
		want int
	}{
		{domain.ErrPickingProjectNotFound, http.StatusNotFound},
		{domain.ErrPickingAlreadyDispatched, http.StatusConflict},
		{domain.ErrPickingNotDispatched, http.StatusConflict},
		{fmt.Errorf("%w: faltan 2", domain.ErrStockInsufficient), http.StatusConflict},
		{errors.New("boom"), http.StatusInternalServerError},
	} {
		srv := &Server{Store: &stubStore{pickingErr: tc.err}}
		for _, action := range []string{"dispatch", "revert"} {
			rr := doPicking(srv, action, string(domain.RoleAdmin), `{"project_id":"`+pickingTestProject+`","material":"herrajes"}`)
			if rr.Code != tc.want {
				t.Fatalf("%v: status %d want %d", tc.err, rr.Code, tc.want)
			}
			if strings.Contains(rr.Body.String(), "boom") {
				t.Fatal("internal detail leaked")
			}
		}
	}
}

func TestRBAC_PickingDomainParity(t *testing.T) {
	if !domain.RoleCanAccessPurchasingNav(domain.RoleAdmin) {
		t.Fatal("admin opens purchasing nav")
	}
	if !domain.RoleCanAccessPurchasingNav(domain.RoleGerenteProduccion) {
		t.Fatal("gerente_produccion opens purchasing nav")
	}
	if !domain.RoleCanAccessPurchasingNav(domain.RoleAlmacen) {
		t.Fatal("almacen opens purchasing nav")
	}
	if domain.RoleCanAccessPurchasingNav(domain.RoleIngeniero) {
		t.Fatal("ingeniero stays out of purchasing")
	}
	if domain.RoleCanMarkPicking(domain.RoleGerenteProduccion) {
		t.Fatal("gerente_produccion reads picking but must not mark")
	}
	if !domain.RoleCanMarkPicking(domain.RoleAdmin) || !domain.RoleCanMarkPicking(domain.RoleAlmacen) {
		t.Fatal("admin/almacen mark despachos")
	}
}
