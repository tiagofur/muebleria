// Discounts of a store on what it quoted, over HTTP (#455).

package pilotreadiness

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"testing"
)

type quoteDiscountDTO struct {
	ID     string `json:"id"`
	State  string `json:"state"`
	Mine   bool   `json:"mine"`
	Result string `json:"resultQuoteRevisionId"`
}

// provesQuoteDiscounts runs in the store of the partner prices: one piece sells
// at 210, sellers give up to 5 % and sales management up to 15 %.
func provesQuoteDiscounts(t *testing.T, subscription, publication, store, manager, seller string) {
	t.Helper()
	var copies struct {
		Items []struct {
			ModuleID string `json:"module_id"`
			Linkable bool   `json:"linkable"`
			Code     string `json:"code"`
		} `json:"items"`
	}
	fx.decode(t, http.MethodGet, "/api/catalog-subscriptions/"+subscription+"/copies?limit=100", store, nil, http.StatusOK, &copies)
	module := ""
	for _, item := range copies.Items {
		if item.Code == "P455-0" && item.Linkable {
			module = item.ModuleID
		}
	}
	if module == "" {
		t.Fatalf("copies = %+v", copies)
	}
	catalogSubscriptionCommand(t, store, "/"+subscription+":decide-copies", map[string]any{"publication_id": publication,
		"decisions": []map[string]any{{"module_id": module, "decision": "linked", "expected_version": 0}}}, 0, "discount-link-copy", http.StatusOK)
	var customer, project struct {
		ID string `json:"id"`
	}
	fx.decode(t, http.MethodPost, "/api/customers", seller, map[string]any{"name": "Cliente con descuento"}, http.StatusCreated, &customer)
	fx.decode(t, http.MethodPost, "/api/projects", seller, map[string]any{"name": "Obra con descuento", "customer_id": customer.ID,
		"margin_factor": 1.35, "currency": "MXN"}, http.StatusCreated, &project)
	const line = "45500000-0000-0000-0000-000000000009"
	fx.exec(t, `INSERT INTO project_items (id, project_id, module_id, quantity, organization_id) SELECT $1, $2, id, 1, organization_id FROM modules WHERE id=$3`, line, project.ID, module)
	fx.exec(t, `INSERT INTO project_item_choices (project_item_id, option_group_code, choice_entity_id, organization_id)
		SELECT $1, 'CUERPO_455', b.id, b.organization_id FROM material_boards b JOIN modules m ON m.organization_id=b.organization_id WHERE m.id=$2 AND b.code='PRECIO-455'`, line, module)

	post := func(token, path string, body map[string]any, key string, want int) []byte {
		t.Helper()
		status, raw, _ := fx.doWithHeaders(t, http.MethodPost, path, token, body, map[string]string{"Idempotency-Key": "quote-discount-" + key})
		if status != want {
			t.Fatalf("POST %s = %d want %d: %s", path, status, want, raw)
		}
		return raw
	}
	quotes := "/api/projects/" + project.ID + "/quote-revisions"
	raw := post(seller, quotes, map[string]any{}, "quote", http.StatusCreated)
	var quoted struct {
		ID string `json:"id"`
	}
	if err := json.Unmarshal(raw, &quoted); err != nil || quoted.ID == "" {
		t.Fatalf("quote = %s %v", raw, err)
	}
	path := quotes + "/" + quoted.ID + ":discount"
	percent := func(value any, reason string) map[string]any {
		out := map[string]any{"discountPercent": value}
		if reason != "" {
			out["reason"] = reason
		}
		return out
	}
	if raw := string(post(seller, path+"-preview", percent(20, ""), "preview", http.StatusOK)); !strings.Contains(raw, `"currentTotal":210,"fullTotal":210,"total":168,"limitPercent":5,"needsApproval":true`) {
		t.Fatalf("preview = %s", raw)
	}
	for i, wrong := range []map[string]any{percent(100, "x"), percent(-1, "x"), percent(1.234, "x"), percent("5", "x"), {}, {"discountPercent": 5, "limitPercent": 100}, percent(20, "")} {
		post(seller, path, wrong, fmt.Sprintf("wrong-%d", i), http.StatusBadRequest)
	}
	post(fx.a.admin.token, path, percent(5, "x"), "factory", http.StatusForbidden)
	post(fx.b.admin.token, path, percent(5, "x"), "stranger", http.StatusForbidden)

	ask := func(key string) quoteDiscountDTO {
		t.Helper()
		var out struct {
			Outcome string           `json:"outcome"`
			Request quoteDiscountDTO `json:"request"`
		}
		raw := post(seller, path, percent(20, "Cliente frecuente"), key, http.StatusCreated)
		if again := post(seller, path, percent(20, "Cliente frecuente"), key, http.StatusCreated); string(again) != string(raw) {
			t.Fatalf("replay = %s", again)
		}
		if err := json.Unmarshal(raw, &out); err != nil || out.Outcome != "approval_requested" || out.Request.State != "pending" || !out.Request.Mine {
			t.Fatalf("ask = %s", raw)
		}
		return out.Request
	}
	list := func(token string) int {
		t.Helper()
		var page struct {
			Items []quoteDiscountDTO `json:"items"`
		}
		fx.decode(t, http.MethodGet, "/api/quote-discounts?state=pending&projectId="+project.ID, token, nil, http.StatusOK, &page)
		return len(page.Items)
	}
	first := ask("ask-1")
	if list(store) != 1 || list(manager) != 1 || list(seller) != 1 {
		t.Fatalf("lists = %d %d %d", list(store), list(manager), list(seller))
	}
	for _, token := range []string{fx.a.admin.token, fx.platform.token} {
		fx.want(t, http.MethodGet, "/api/quote-discounts", token, nil, http.StatusForbidden)
	}
	fx.want(t, http.MethodGet, "/api/quote-discounts?state=otro", store, nil, http.StatusBadRequest)
	fx.want(t, http.MethodGet, "/api/quote-discounts?cursor=nope", store, nil, http.StatusBadRequest)
	request := "/api/quote-discounts/" + first.ID
	post(seller, request+"/approve", map[string]any{}, "own", http.StatusForbidden)
	post(manager, request+"/approve", map[string]any{}, "over", http.StatusForbidden)
	post(fx.a.admin.token, request+"/approve", map[string]any{}, "factory-ok", http.StatusForbidden)
	post(manager, request+"/reject", map[string]any{}, "mute", http.StatusBadRequest)
	post(store, "/api/quote-discounts/nope/approve", map[string]any{}, "nope", http.StatusNotFound)
	post(store, request+"/cancel", map[string]any{}, "cancel-other", http.StatusNotFound)
	post(manager, request+"/reject", map[string]any{"note": "Probemos con menos"}, "reject", http.StatusOK)
	second := ask("ask-2")
	raw = post(store, "/api/quote-discounts/"+second.ID+"/approve", map[string]any{"note": "Sólo esta vez"}, "approve", http.StatusOK)
	var approved quoteDiscountDTO
	if err := json.Unmarshal(raw, &approved); err != nil || approved.State != "approved" || approved.Result == "" || approved.Mine {
		t.Fatalf("approved = %s", raw)
	}
	wantErrorCode(t, post(store, "/api/quote-discounts/"+second.ID+"/approve", map[string]any{}, "approve-again", http.StatusConflict), "CONFLICT")
	wantErrorCode(t, post(seller, path, percent(5, ""), "stale", http.StatusConflict), "VERSION_CONFLICT")

	mine := string(fx.want(t, http.MethodGet, quotes, seller, nil, http.StatusOK))
	if !strings.Contains(mine, `"discountPercent":20,"discountAmount":42`) || !strings.Contains(mine, `"sourceType":"discount"`) {
		t.Fatalf("quotes = %s", mine)
	}
	if theirs := string(fx.want(t, http.MethodGet, quotes, fx.a.admin.token, nil, http.StatusOK)); strings.Contains(theirs, "discountPercent") || strings.Contains(theirs, "discountAmount") {
		t.Fatalf("the factory reads the discount: %s", theirs)
	}
	provesManufacturingOrders(t, project.ID, approved.Result, store, manager, seller)
}
