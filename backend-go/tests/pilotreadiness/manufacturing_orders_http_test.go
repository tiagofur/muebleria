// The order of a store to its factory, over HTTP (#456).

package pilotreadiness

import (
	"encoding/json"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"testing"
)

type manufacturingOrderDTO struct {
	ID      string   `json:"id"`
	Side    string   `json:"side"`
	Status  string   `json:"status"`
	Version int64    `json:"version"`
	Actions []string `json:"actions"`
	Current struct {
		Number  int      `json:"number"`
		QuoteID string   `json:"quote_revision_id"`
		Total   *float64 `json:"total"`
	} `json:"current"`
	Submissions []json.RawMessage `json:"submissions"`
	Events      []struct {
		To string `json:"to_status"`
		By string `json:"by"`
	} `json:"events"`
}

// provesManufacturingOrders runs in the store of the discounts: its people have
// no membership in the factory A.
func provesManufacturingOrders(t *testing.T, projectID, quoteID, store, manager, seller string) {
	t.Helper()
	post := func(token, path string, body map[string]any, version int64, key string, want int) ([]byte, manufacturingOrderDTO) {
		t.Helper()
		headers := map[string]string{"Idempotency-Key": "manufacturing-order-" + key}
		if version > 0 {
			headers["If-Match"] = fmt.Sprintf(`"v%d"`, version)
		}
		status, raw, _ := fx.doWithHeaders(t, http.MethodPost, path, token, body, headers)
		if status != want {
			t.Fatalf("POST %s = %d want %d: %s", path, status, want, raw)
		}
		var out manufacturingOrderDTO
		if err := json.Unmarshal(raw, &out); err != nil {
			t.Fatal(err)
		}
		return raw, out
	}
	var relationships struct {
		Items []relationshipDTO `json:"items"`
	}
	fx.decode(t, http.MethodGet, "/api/organization-relationships", store, nil, http.StatusOK, &relationships)
	if len(relationships.Items) != 1 {
		t.Fatalf("relationships = %+v", relationships)
	}
	const orders = "/api/manufacturing-orders"
	order := map[string]any{"relationship_id": relationships.Items[0].ID, "quote_revision_id": quoteID, "requested_date": "2027-03-04", "note": "Para marzo"}
	with := func(field string, value any) map[string]any {
		out := map[string]any{}
		for k, v := range order {
			out[k] = v
		}
		out[field] = value
		return out
	}
	raw, _ := post(seller, orders, order, 0, "draft", http.StatusConflict)
	wantErrorCode(t, raw, "MANUFACTURING_ORDER_QUOTE_NOT_ACCEPTED")
	for _, step := range []string{"publish", "accept"} {
		status, raw, _ := fx.doWithHeaders(t, http.MethodPost, "/api/projects/"+projectID+"/quote-revisions/"+quoteID+":"+step, manager, map[string]any{},
			map[string]string{"Idempotency-Key": "manufacturing-order-quote-" + step})
		if status != http.StatusOK {
			t.Fatalf("%s = %d %s", step, status, raw)
		}
	}
	// Knowing the id of a factory is not enough, and the request does not say
	// who manufactures nor at what price.
	raw, _ = post(seller, orders, with("relationship_id", fx.a.id), 0, "factory-id", http.StatusForbidden)
	wantErrorCode(t, raw, "FACTORY_NOT_AUTHORIZED")
	raw, _ = post(fx.b.admin.token, orders, order, 0, "stranger", http.StatusForbidden)
	wantErrorCode(t, raw, "FACTORY_NOT_AUTHORIZED")
	for i, wrong := range []map[string]any{with("manufacturing_organization_id", fx.a.id), with("total", 1), with("requested_date", "marzo"), with("quote_revision_id", "x"), {}} {
		post(seller, orders, wrong, 0, fmt.Sprintf("wrong-%d", i), http.StatusBadRequest)
	}
	post(fx.platform.token, orders, order, 0, "platform", http.StatusForbidden)

	// Sold and not ordered: only the factory reads it, until the order arrives.
	missing := func(token string, want int) string {
		t.Helper()
		status, raw := fx.do(t, http.MethodGet, orders+"/missing", token, nil)
		if status != want {
			t.Fatalf("missing = %d want %d: %s", status, want, raw)
		}
		return string(raw)
	}
	if body := missing(fx.a.admin.token, http.StatusOK); !strings.Contains(body, projectID) || !strings.Contains(body, `"evidence":"ready_to_send"`) {
		t.Fatalf("sold without an order = %s", body)
	}
	if body := missing(store, http.StatusOK); strings.Contains(body, projectID) {
		t.Fatalf("the store reads the report of the factory: %s", body)
	}
	missing(seller, http.StatusForbidden)

	first, sent := post(seller, orders, order, 0, "send", http.StatusCreated)
	if body := missing(fx.a.admin.token, http.StatusOK); strings.Contains(body, projectID) {
		t.Fatalf("ordered and still in the report: %s", body)
	}
	if again, _ := post(seller, orders, order, 0, "send", http.StatusCreated); string(again) != string(first) {
		t.Fatalf("replay = %s", again)
	}
	raw, _ = post(seller, orders, with("note", "Otra"), 0, "send", http.StatusConflict)
	wantErrorCode(t, raw, "IDEMPOTENCY_CONFLICT")
	raw, _ = post(manager, orders, order, 0, "send-again", http.StatusConflict)
	wantErrorCode(t, raw, "MANUFACTURING_ORDER_EXISTS")

	path := orders + "/" + sent.ID
	read := func(token string) (string, manufacturingOrderDTO) {
		t.Helper()
		raw := fx.want(t, http.MethodGet, path, token, nil, http.StatusOK)
		var out manufacturingOrderDTO
		if err := json.Unmarshal(raw, &out); err != nil {
			t.Fatal(err)
		}
		return string(raw), out
	}
	// The factory reads the order without a trace of what the store charges.
	theirs, factory := read(fx.a.admin.token)
	_, mine := read(store)
	if factory.Side != "factory" || mine.Side != "store" || factory.Current.Total == nil || mine.Current.Total == nil || *factory.Current.Total != *mine.Current.Total ||
		!slices.Equal(factory.Actions, []string{"start_review"}) || !slices.Equal(mine.Actions, []string{"cancel"}) {
		t.Fatalf("store %+v factory %+v", mine, factory)
	}
	for _, private := range []string{"retail", "margin", "discount", "list_price", "customer", "cost", `":168`, `":210`} {
		if strings.Contains(strings.ToLower(strings.ReplaceAll(theirs, "Obra con descuento", "")), private) {
			t.Errorf("the factory receives %q: %s", private, theirs)
		}
	}
	fx.want(t, http.MethodGet, path, fx.b.admin.token, nil, http.StatusNotFound)
	fx.want(t, http.MethodGet, path, fx.platform.token, nil, http.StatusForbidden)
	list := func(token, query string) int {
		t.Helper()
		var page struct {
			Items []manufacturingOrderDTO `json:"items"`
		}
		fx.decode(t, http.MethodGet, orders+query, token, nil, http.StatusOK, &page)
		return len(page.Items)
	}
	if list(seller, "?state=open&project_id="+projectID) != 1 || list(fx.a.admin.token, "?side=factory&state=open") != 1 || list(fx.a.admin.token, "?side=store") != 0 || list(fx.b.admin.token, "") != 0 {
		t.Fatal("lists")
	}
	for _, query := range []string{"?side=x", "?state=x", "?project_id=x", "?cursor=x"} {
		fx.want(t, http.MethodGet, orders+query, store, nil, http.StatusBadRequest)
	}

	post(fx.a.admin.token, path+"/start-review", map[string]any{}, 0, "no-version", http.StatusPreconditionRequired)
	post(store, path+"/start-review", map[string]any{}, 1, "store-reviews", http.StatusForbidden)
	raw, _ = post(fx.a.admin.token, path+"/accept", map[string]any{}, 1, "too-soon", http.StatusConflict)
	wantErrorCode(t, raw, "MANUFACTURING_ORDER_STATUS_CONFLICT")
	post(fx.a.admin.token, path+"/start-review", map[string]any{}, 1, "review", http.StatusOK)
	raw, _ = post(store, path+"/cancel", map[string]any{"note": "x"}, 1, "stale", http.StatusConflict)
	wantErrorCode(t, raw, "VERSION_CONFLICT")
	post(fx.a.admin.token, path+"/request-clarification", map[string]any{}, 2, "mute", http.StatusBadRequest)
	post(fx.a.admin.token, path+"/request-clarification", map[string]any{"note": "¿Con zócalo?"}, 2, "ask", http.StatusOK)
	post(fx.a.admin.token, path+"/respond", map[string]any{"quote_revision_id": quoteID}, 3, "factory-answers", http.StatusForbidden)
	_, answered := post(seller, path+"/respond", map[string]any{"quote_revision_id": quoteID, "note": "Sí"}, 3, "answer", http.StatusOK)
	if answered.Status != "resubmitted" || answered.Current.Number != 2 || len(answered.Submissions) != 2 {
		t.Fatalf("answered = %+v", answered)
	}
	post(fx.a.admin.token, path+"/start-review", map[string]any{}, 4, "review-2", http.StatusOK)
	_, accepted := post(fx.a.admin.token, path+"/accept", map[string]any{"note": "Tres semanas"}, 5, "accept", http.StatusOK)
	if accepted.Status != "accepted" || !slices.Equal(accepted.Actions, []string{"cancel", "schedule"}) || len(accepted.Events) != 6 || accepted.Events[5].By != "factory" {
		t.Fatalf("accepted = %+v", accepted)
	}
	if releases := string(fx.want(t, http.MethodGet, "/api/projects/"+projectID+"/production-releases", fx.a.admin.token, nil, http.StatusOK)); strings.Contains(releases, `"releaseNumber"`) {
		t.Fatalf("accepting released: %s", releases)
	}
	raw, _ = post(store, path+"/cancel", map[string]any{"note": "Tarde"}, 6, "late", http.StatusConflict)
	wantErrorCode(t, raw, "MANUFACTURING_ORDER_STATUS_CONFLICT")

	// The factory commits to a day and moves the order; the store follows it.
	for i, wrong := range []map[string]any{{}, {"committed_date": "marzo"}, {"committed_date": "2001-01-01"}, {"requested_date": "2099-03-04"}} {
		post(fx.a.admin.token, path+"/schedule", wrong, 6, fmt.Sprintf("wrong-day-%d", i), http.StatusBadRequest)
	}
	post(store, path+"/schedule", map[string]any{"committed_date": "2099-03-04"}, 6, "store-schedules", http.StatusForbidden)
	post(fx.a.admin.token, path+"/schedule", map[string]any{"committed_date": "2099-03-04"}, 6, "schedule", http.StatusOK)
	post(fx.a.admin.token, path+"/reschedule", map[string]any{"committed_date": "2099-03-11", "note": "Falta material"}, 7, "reschedule", http.StatusOK)
	for i, step := range []string{"start-production", "mark-ready", "complete"} {
		post(fx.a.admin.token, path+"/"+step, map[string]any{}, int64(8+i), step, http.StatusOK)
	}
	if text, done := read(seller); done.Status != "completed" || !strings.Contains(text, `"committed_date":"2099-03-11","progress_shared":true`) || len(done.Actions) != 0 {
		t.Fatalf("the store follows %s", text)
	}
	if list(store, "?state=closed") != 1 || list(store, "?state=open") != 0 {
		t.Fatal("a completed order is closed")
	}
	provesInstallationOrders(t, projectID, store, seller)
}
