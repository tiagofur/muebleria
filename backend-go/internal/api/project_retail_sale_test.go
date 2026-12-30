package api

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/tiagofur/muebles-backend/internal/domain"
)

// El precio de una obra de tienda lo pone el servidor (#455): el de la pantalla
// y el que queda guardado al cerrarla.

func calculated(t *testing.T, srv *Server, role string) (map[string]any, string) {
	t.Helper()
	req := withClaims(httptest.NewRequest(http.MethodPost, "/api/projects/"+integrityProjectID+"/calculate", nil), "v1", role)
	req.SetPathValue("id", integrityProjectID)
	rr := httptest.NewRecorder()
	srv.HandleProjectCalculate(rr, req)
	if rr.Code != http.StatusOK {
		t.Fatalf("calculate as %s: %d %s", role, rr.Code, rr.Body.String())
	}
	var out map[string]any
	if err := json.Unmarshal(rr.Body.Bytes(), &out); err != nil {
		t.Fatal(err)
	}
	return out, rr.Body.String()
}

func TestProjectCalculate_RetailSale(t *testing.T) {
	store := &stubStore{projectReturnedByID: integrityProject()}
	srv := &Server{Store: store}
	before, raw := calculated(t, srv, "admin")
	if strings.Contains(raw, "retail_lines") {
		t.Fatalf("a factory has no retail lines: %s", raw)
	}
	total := 907.6
	store.retailSale = &domain.ProjectRetailSale{Total: &total, Lines: map[string]float64{"line": 107.6}}
	for role, labor := range map[string]float64{"admin": 800, "vendedor": 0} {
		got, raw := calculated(t, srv, role)
		if got["sale_price"] != total || got["labor_fixed_cost"] != labor || !strings.Contains(raw, `"retail_lines":{"line":107.6}`) {
			t.Errorf("%s reads %s", role, raw)
		}
	}
	// Without a price for everything the calculation stays, as in the quote.
	store.retailSale = &domain.ProjectRetailSale{}
	if got, raw := calculated(t, srv, "admin"); got["sale_price"] != before["sale_price"] || strings.Contains(raw, "retail_lines") {
		t.Errorf("incomplete = %s", raw)
	}
}

func TestProjectSave_ClosesAtTheRetailPrice(t *testing.T) {
	total := 907.6
	theirs := map[string]any{"captured_at": "2026-12-10T10:00:00Z", "breakdown": map[string]any{"sale_price": 1, "margin_factor": 1}}
	closing := func(project *domain.Project, sale *domain.ProjectRetailSale, role string) *domain.QuotePriceSnapshot {
		t.Helper()
		store := &snapshotCaptureStore{}
		store.projectReturnedByID, store.retailSale = project, sale
		srv := &Server{Store: store}
		body := withJSONField(t, withJSONField(t, integrityGet(t, srv, role), "status", "quoted"), "price_snapshot", theirs)
		if rr := integrityPut(srv, role, body); rr.Code != http.StatusOK {
			t.Fatalf("PUT: %d %s", rr.Code, rr.Body.String())
		}
		return store.saved
	}
	sale := &domain.ProjectRetailSale{Total: &total}
	for _, role := range []string{"admin", "vendedor"} {
		if got := closing(integrityProject(), sale, role); got == nil || got.Breakdown.SalePrice != total || got.Breakdown.LaborFixedCost != 800 {
			t.Errorf("closed by %s = %+v", role, got)
		}
	}
	if got := closing(integrityProject(), nil, "admin"); got == nil || got.Breakdown.SalePrice != 1 {
		t.Errorf("a factory keeps the price of its browser: %+v", got)
	}
	// Once closed, neither a new price of the store nor a browser moves it.
	closed := integrityProject()
	closed.Status = domain.StatusQuoted
	closed.PriceSnapshot = &domain.QuotePriceSnapshot{Breakdown: domain.QuoteBreakdown{SalePrice: 500}}
	if got := closing(closed, sale, "admin"); got == nil || got.Breakdown.SalePrice != 500 {
		t.Errorf("already closed = %+v", got)
	}
}

// A store without the costs of its factory has a retail price or none: neither
// the zeros of its catalog nor the browser's number is one.
func TestStoreWithoutCosts_NoInventedPrice(t *testing.T) {
	store := &snapshotCaptureStore{}
	store.projectReturnedByID, store.costsWithheld = integrityProject(), true
	srv := &Server{Store: store}
	store.retailSale = &domain.ProjectRetailSale{Missing: domain.MissingRetailPrices([]string{"Bajo"}, "MXN", "MXN")}
	if got, raw := calculated(t, srv, "vendedor"); got["sale_price"] != 0.0 || !strings.Contains(raw, "Falta el precio al público de Bajo") {
		t.Errorf("calculated = %s", raw)
	}
	store.retailSale = nil
	if _, raw := calculated(t, srv, "admin"); !strings.Contains(raw, "todavía no tiene precios al público") {
		t.Errorf("without prices = %s", raw)
	}
	theirs := map[string]any{"captured_at": "2026-12-10T10:00:00Z", "breakdown": map[string]any{"sale_price": 1, "margin_factor": 1}}
	for _, role := range []string{"admin", "vendedor"} {
		body := withJSONField(t, withJSONField(t, integrityGet(t, srv, role), "status", "quoted"), "price_snapshot", theirs)
		if rr := integrityPut(srv, role, body); rr.Code != http.StatusUnprocessableEntity || store.saved != nil {
			t.Errorf("closed by %s: %d %s", role, rr.Code, rr.Body.String())
		}
	}
	total := 907.6
	store.retailSale = &domain.ProjectRetailSale{Total: &total}
	body := withJSONField(t, withJSONField(t, integrityGet(t, srv, "admin"), "status", "quoted"), "price_snapshot", theirs)
	if rr := integrityPut(srv, "admin", body); rr.Code != http.StatusOK || store.saved.Breakdown.SalePrice != total {
		t.Errorf("with a price: %d %+v", rr.Code, store.saved)
	}
}
