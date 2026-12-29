// What each store pays its factory, over HTTP (#455).

package pilotreadiness

import (
	"encoding/json"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"testing"
)

func TestPartnerPricesHTTPLifecycle(t *testing.T) {
	products := seedPricedFurniture(t)
	published := publishPilotCatalogOf(t, "partner-catalog", products)
	var created struct {
		Organization struct {
			Slug string `json:"slug"`
		} `json:"organization"`
	}
	fx.decode(t, http.MethodPost, "/api/organizations", fx.a.admin.token, map[string]any{
		"name": "Tienda Con Precios", "slug": "tienda-con-precios", "type": "store", "license_plan": "none",
	}, http.StatusCreated, &created)
	slug := created.Organization.Slug
	store := fx.scopedToken(t, fx.a.admin.email, slug)
	member := func(role string) string {
		email := "partner-" + strings.ReplaceAll(role, "_", "-") + "@pilot-readiness.test"
		fx.inviteAndAccept(t, store, email, role)
		return fx.scopedToken(t, email, slug)
	}
	manager, seller := member("gerente_ventas"), member("vendedor")
	fx.inviteAndAccept(t, fx.a.admin.token, "partner-factory-sales@pilot-readiness.test", "gerente_ventas")
	factoryManager := fx.scopedToken(t, "partner-factory-sales@pilot-readiness.test", fx.a.slug)

	var offers struct {
		Items []struct {
			RelationshipID string `json:"relationship_id"`
		} `json:"items"`
	}
	fx.decode(t, http.MethodGet, "/api/catalog-offers", store, nil, http.StatusOK, &offers)
	if len(offers.Items) != 1 {
		t.Fatalf("offers = %+v", offers)
	}
	relationship := offers.Items[0].RelationshipID
	catalogSubscriptionCommand(t, store, "", map[string]any{"relationship_id": relationship, "publication_id": published.ID}, 0, "partner-subscribe-0001", http.StatusCreated)

	// A list that multiplies the cost, 100, by 1.4.
	draft, _, _ := priceBookCommand(t, http.MethodPost, factoryManager, "", map[string]any{"publication_id": published.ID, "name": "LISTA-PRIVADA", "currency": "MXN", "factor": 1.4}, 0, "partner-price-book-0001", http.StatusCreated)
	var review priceReviewDTO
	fx.decode(t, http.MethodGet, "/api/factory-price-books/"+draft.Summary.ID+"/review", factoryManager, nil, http.StatusOK, &review)
	priceBookCommand(t, http.MethodPost, fx.a.admin.token, "/"+draft.Summary.ID+":activate", map[string]any{"basis_fingerprint": review.BasisFingerprint}, 1, "partner-price-book-0002", http.StatusOK)

	send := func(token, path string, body map[string]any, key string, want int) []byte {
		t.Helper()
		status, raw, _ := fx.doWithHeaders(t, http.MethodPost, "/api/partner-prices"+path, token, body, map[string]string{"Idempotency-Key": "partner-prices-" + key})
		if status != want {
			t.Fatalf("POST %s = %d want %d: %s", path, status, want, raw)
		}
		return raw
	}
	terms := func(version int, changes map[string]any) map[string]any {
		out := map[string]any{"relationship_id": relationship, "expected_version": version, "price_book_id": draft.Summary.ID, "discount_percent": 10,
			"minimum_markup_percent": 30.5, "payment_terms": "30 días"}
		for key, value := range changes {
			out[key] = value
		}
		return out
	}
	// Sales management prepares; the administrator commits. The store decides nothing.
	var preview struct {
		Products []struct {
			Cost   float64 `json:"cost"`
			List   float64 `json:"list_price"`
			Price  float64 `json:"store_price"`
			Raised bool    `json:"raised_to_minimum"`
		} `json:"products"`
	}
	if err := json.Unmarshal(send(factoryManager, "/preview", terms(0, nil), "partner-0", http.StatusOK), &preview); err != nil {
		t.Fatal(err)
	}
	if len(preview.Products) != 2 || preview.Products[0].Cost != 100 || preview.Products[0].List != 140 || preview.Products[0].Price != 130.5 || !preview.Products[0].Raised {
		t.Fatalf("preview = %+v", preview)
	}
	for i, token := range []string{factoryManager, store, manager, seller, fx.platform.token} {
		send(token, "", terms(0, nil), fmt.Sprintf("partner-denied-%d", i), http.StatusForbidden)
	}
	for _, token := range []string{store, manager, seller} {
		fx.want(t, http.MethodGet, "/api/partner-prices", token, nil, http.StatusForbidden)
		send(token, "/preview", terms(0, nil), "partner-denied-p", http.StatusForbidden)
	}
	for i, wrong := range []map[string]any{{"relationship_id": "x"}, {"discount_percent": 100}, {"discount_percent": -1}, {"effective_from": "hoy"}, {"price": 1}, {"price_book_id": nil}} {
		send(fx.a.admin.token, "", terms(0, wrong), fmt.Sprintf("partner-wrong-%d", i), http.StatusBadRequest)
	}
	wantErrorCode(t, send(fx.a.admin.token, "", terms(0, map[string]any{"price_book_id": fx.a.id}), "partner-unknown", http.StatusNotFound), "NOT_FOUND")
	send(fx.b.admin.token, "", terms(0, nil), "partner-stranger", http.StatusNotFound)
	fx.want(t, http.MethodGet, "/api/store-prices/"+relationship, store, nil, http.StatusNotFound)

	first := send(fx.a.admin.token, "", terms(0, nil), "partner-assign-1", http.StatusCreated)
	if again := send(fx.a.admin.token, "", terms(0, nil), "partner-assign-1", http.StatusCreated); string(again) != string(first) {
		t.Fatalf("replay = %s", again)
	}
	wantErrorCode(t, send(fx.a.admin.token, "", terms(0, nil), "partner-assign-2", http.StatusConflict), "VERSION_CONFLICT")

	// The store reads prices and nothing of how they were made.
	for _, token := range []string{store, manager} {
		raw := fx.want(t, http.MethodGet, "/api/store-prices/"+relationship, token, nil, http.StatusOK)
		var document any
		if err := json.Unmarshal(raw, &document); err != nil {
			t.Fatal(err)
		}
		keys := map[string]bool{}
		jsonKeys(document, keys)
		allowed := strings.Fields(`summary products relationship_id factory id name slug type version effective_from valid_to currency tax_included payment_terms
			product_count product_id product_code product_name price`)
		for key := range keys {
			if !slices.Contains(allowed, key) {
				t.Errorf("the store receives %q", key)
			}
		}
		if text := string(raw); strings.Count(text, `"price":130.5`) != 2 || strings.Contains(text, "LISTA-PRIVADA") {
			t.Errorf("prices = %s", text)
		}
	}
	list := func(token string) int {
		t.Helper()
		var page struct {
			Items []json.RawMessage `json:"items"`
		}
		fx.decode(t, http.MethodGet, "/api/store-prices", token, nil, http.StatusOK, &page)
		return len(page.Items)
	}
	if list(store) != 1 || list(manager) != 1 || list(seller) != 0 {
		t.Fatalf("lists = %d %d %d", list(store), list(manager), list(seller))
	}
	fx.want(t, http.MethodGet, "/api/store-prices/"+relationship, seller, nil, http.StatusForbidden)
	fx.want(t, http.MethodGet, "/api/store-prices", fx.a.admin.token, nil, http.StatusForbidden)

	send(fx.a.admin.token, "", terms(1, map[string]any{"visible_to_sellers": true}), "partner-assign-3", http.StatusCreated)
	fx.want(t, http.MethodGet, "/api/store-prices/"+relationship, seller, nil, http.StatusOK)

	// Support reads both sides and commits nobody.
	support, sessionID := fx.startSupportSession(t, fx.a.id, "revisar precios de una tienda")
	var history struct {
		Items []struct {
			Version int    `json:"version"`
			State   string `json:"state"`
			Store   struct {
				Name string `json:"name"`
			} `json:"store"`
		} `json:"items"`
	}
	fx.decode(t, http.MethodGet, "/api/partner-prices?relationship_id="+relationship, support, nil, http.StatusOK, &history)
	if len(history.Items) != 2 || history.Items[0].State != "in_force" || history.Items[1].State != "replaced" || history.Items[0].Store.Name != "Tienda Con Precios" {
		t.Fatalf("history = %+v", history)
	}
	send(support, "", terms(2, nil), "partner-support", http.StatusForbidden)
	fx.endSupportSession(t, sessionID)

	send(fx.a.admin.token, "", map[string]any{"relationship_id": relationship, "expected_version": 2}, "partner-withdraw", http.StatusCreated)
	if list(store) != 0 {
		t.Fatal("a store without prices still has a list")
	}
	fx.want(t, http.MethodGet, "/api/partner-prices?relationship_id=x", factoryManager, nil, http.StatusBadRequest)
}
