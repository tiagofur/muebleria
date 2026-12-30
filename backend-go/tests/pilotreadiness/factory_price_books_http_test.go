// Wholesale price lists of a factory, over HTTP (#455).

package pilotreadiness

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"testing"
)

type priceBookDTO struct {
	Summary struct {
		ID           string   `json:"id"`
		Status       string   `json:"status"`
		Version      *int64   `json:"version"`
		Revision     int64    `json:"revision"`
		Factor       *float64 `json:"factor"`
		LineCount    int      `json:"line_count"`
		RetireReason *string  `json:"retire_reason"`
	} `json:"summary"`
	Lines []struct {
		ProductID string   `json:"product_id"`
		Factor    *float64 `json:"factor"`
		Price     *float64 `json:"price"`
	} `json:"lines"`
}

type priceReviewDTO struct {
	BasisFingerprint string `json:"basis_fingerprint"`
	Products         []struct {
		ProductID string  `json:"product_id"`
		Cost      float64 `json:"cost"`
		Price     float64 `json:"price"`
		BelowCost bool    `json:"below_cost"`
	} `json:"products"`
	Issues []struct {
		Code      string  `json:"code"`
		ProductID *string `json:"product_id"`
	} `json:"issues"`
}

func priceBookCommand(t *testing.T, method, token, path string, body any, revision int64, key string, want int) (priceBookDTO, *http.Response, []byte) {
	t.Helper()
	headers := map[string]string{"Idempotency-Key": key}
	if revision > 0 {
		headers["If-Match"] = fmt.Sprintf(`"v%d"`, revision)
	}
	status, raw, response := fx.doWithHeaders(t, method, "/api/factory-price-books"+path, token, body, headers)
	if status != want {
		t.Fatalf("%s %s = %d want %d: %s", method, path, status, want, raw)
	}
	var out priceBookDTO
	if err := json.Unmarshal(raw, &out); err != nil {
		t.Fatal(err)
	}
	return out, response, raw
}

// seedPricedFurniture adds two pieces of furniture of its own, each with one
// board that costs 100: other tests change the shared catalog.
func seedPricedFurniture(t *testing.T) []string {
	t.Helper()
	const board, group = "45500000-0000-0000-0000-000000000001", "45500000-0000-0000-0000-000000000002"
	modules := []string{"45500000-0000-0000-0000-000000000003", "45500000-0000-0000-0000-000000000004"}
	t.Cleanup(func() {
		fx.exec(t, `DELETE FROM modules WHERE id = ANY($1::uuid[])`, modules)
		fx.exec(t, `DELETE FROM option_group_members WHERE option_group_id = $1`, group)
		fx.exec(t, `DELETE FROM option_groups WHERE id = $1`, group)
		fx.exec(t, `DELETE FROM material_boards WHERE id = $1`, board)
	})
	fx.exec(t, `INSERT INTO material_boards (id, code, name, width_mm, length_mm, thickness_mm, board_price, waste_percent, organization_id)
		VALUES ($1, 'PRECIO-455', 'Tablero 455', 1000, 1000, 18, 100, 0, $2)`, board, fx.a.id)
	fx.exec(t, `INSERT INTO option_groups (id, code, name, kind, required, organization_id) VALUES ($1, 'CUERPO_455', 'Cuerpo 455', 'board', true, $2)`, group, fx.a.id)
	fx.exec(t, `INSERT INTO option_group_members (option_group_id, entity_id, organization_id) VALUES ($1, $2, $3)`, group, board, fx.a.id)
	for i, module := range modules {
		fx.exec(t, `INSERT INTO modules (id, code, name, width_mm, height_mm, depth_mm, organization_id) VALUES ($1, $2, $2, 600, 720, 560, $3)`, module, fmt.Sprintf("P455-%d", i), fx.a.id)
		fx.exec(t, `INSERT INTO board_parts (module_id, code, description, quantity, length_mm, width_mm, option_role, organization_id)
			VALUES ($1, 'LAT', 'Lateral', 1, 1000, 1000, 'CUERPO_455', $2)`, module, fx.a.id)
	}
	return modules
}

func TestFactoryPriceBookHTTPLifecycle(t *testing.T) {
	priced := seedPricedFurniture(t)
	published := publishPilotCatalogOf(t, "price-catalog", priced)
	fx.inviteAndAccept(t, fx.a.admin.token, "prices-sales@pilot-readiness.test", "gerente_ventas")
	manager := fx.scopedToken(t, "prices-sales@pilot-readiness.test", fx.a.slug)
	fx.inviteAndAccept(t, fx.a.admin.token, "prices-seller@pilot-readiness.test", "vendedor")
	seller := fx.scopedToken(t, "prices-seller@pilot-readiness.test", fx.a.slug)

	body := map[string]any{"publication_id": published.ID, "name": "Distribuidores", "currency": "MXN", "factor": 1.4}
	with := func(changes map[string]any) map[string]any {
		out := map[string]any{}
		for key, value := range body {
			out[key] = value
		}
		for key, value := range changes {
			out[key] = value
		}
		return out
	}
	for _, token := range []string{seller, fx.platform.token} {
		fx.want(t, http.MethodGet, "/api/factory-price-books", token, nil, http.StatusForbidden)
		priceBookCommand(t, http.MethodPost, token, "", body, 0, "price-create-0001", http.StatusForbidden)
	}
	// Sales management reads the versions it sets prices over, and changes none.
	fx.want(t, http.MethodGet, "/api/catalog-publications", manager, nil, http.StatusOK)
	fx.want(t, http.MethodGet, "/api/catalog-publications/"+published.ID, manager, nil, http.StatusOK)
	fx.want(t, http.MethodGet, "/api/catalog-publications/"+published.ID+"/products", manager, nil, http.StatusOK)
	fx.want(t, http.MethodGet, "/api/catalog-publications/"+published.ID+"/review", manager, nil, http.StatusForbidden)
	catalogPublicationCommand(t, http.MethodPost, manager, "", map[string]any{"product_ids": published.ProductIDs}, 0, "price-catalog-draft", http.StatusForbidden)
	product := published.ProductIDs[0]
	for i, wrong := range []map[string]any{
		{"publication_id": "x"}, {"currency": "pesos"}, {"factor": -1}, {"effective_from": "mañana"}, {"margin": 1},
		{"lines": []any{map[string]any{"product_id": product, "factor": 1, "price": 1}}},
		{"lines": []any{map[string]any{"product_id": product}}},
	} {
		priceBookCommand(t, http.MethodPost, manager, "", with(wrong), 0, fmt.Sprintf("price-create-wrong-%d", i), http.StatusBadRequest)
	}
	priceBookCommand(t, http.MethodPost, manager, "", with(map[string]any{"publication_id": product}), 0, "price-create-0002", http.StatusNotFound)

	draft, response, _ := priceBookCommand(t, http.MethodPost, manager, "", body, 0, "price-create-0003", http.StatusCreated)
	if draft.Summary.Status != "draft" || draft.Summary.Version != nil || *draft.Summary.Factor != 1.4 || response.Header.Get("ETag") != `"v1"` {
		t.Fatalf("draft = %+v etag=%s", draft, response.Header.Get("ETag"))
	}
	replayed, response, _ := priceBookCommand(t, http.MethodPost, manager, "", body, 0, "price-create-0003", http.StatusCreated)
	if replayed.Summary.ID != draft.Summary.ID || response.Header.Get("Idempotency-Replayed") != "true" {
		t.Fatalf("replay = %+v", replayed)
	}
	_, _, raw := priceBookCommand(t, http.MethodPost, manager, "", body, 0, "price-create-0004", http.StatusConflict)
	wantErrorCode(t, raw, "PRICE_BOOK_DRAFT_EXISTS")

	path := "/" + draft.Summary.ID
	review := func() (out priceReviewDTO) {
		fx.decode(t, http.MethodGet, "/api/factory-price-books"+path+"/review", manager, nil, http.StatusOK, &out)
		return out
	}
	// A price for something that is not published stops the whole list.
	extra := with(map[string]any{"lines": []any{map[string]any{"product_id": fx.a.id, "price": 1}}})
	draft, _, _ = priceBookCommand(t, http.MethodPut, manager, path, extra, 1, "price-update-0000", http.StatusOK)
	first := review()
	if len(first.Issues) != 1 || first.Issues[0].Code != "not_in_catalog" {
		t.Fatalf("review of an unknown product = %+v", first)
	}
	_, _, raw = priceBookCommand(t, http.MethodPost, fx.a.admin.token, path+":activate", map[string]any{"basis_fingerprint": first.BasisFingerprint},
		2, "price-activate-0001", http.StatusUnprocessableEntity)
	wantErrorCode(t, raw, "PRICE_BOOK_DRAFT_NOT_READY")
	lines := map[string]any{"lines": []any{map[string]any{"product_id": priced[0], "price": 0.5}}}
	priceBookCommand(t, http.MethodPut, manager, path, with(lines), 0, "price-update-0001", http.StatusPreconditionRequired)
	draft, _, _ = priceBookCommand(t, http.MethodPut, manager, path, with(lines), 2, "price-update-0002", http.StatusOK)
	_, _, raw = priceBookCommand(t, http.MethodPut, manager, path, with(lines), 1, "price-update-0003", http.StatusConflict)
	wantErrorCode(t, raw, "VERSION_CONFLICT")

	reviewed := review()
	if len(reviewed.Issues) != 0 || len(reviewed.Products) != len(priced) {
		t.Fatalf("review = %+v", reviewed)
	}
	for _, example := range reviewed.Products {
		want := 140.0
		if example.ProductID == priced[0] {
			want = 0.5
		}
		if example.Cost != 100 || example.Price != want || example.BelowCost != (want < 100) {
			t.Errorf("example = %+v", example)
		}
	}
	confirm := map[string]any{"basis_fingerprint": reviewed.BasisFingerprint}
	// Sales management prepares and the administrator commits the workshop.
	priceBookCommand(t, http.MethodPost, manager, path+":activate", confirm, 3, "price-activate-0002", http.StatusForbidden)
	_, _, raw = priceBookCommand(t, http.MethodPost, fx.a.admin.token, path+":activate", map[string]any{"basis_fingerprint": "sha256-otro"}, 3, "price-activate-0003", http.StatusConflict)
	wantErrorCode(t, raw, "PRICE_BOOK_DRAFT_STALE")
	active, _, _ := priceBookCommand(t, http.MethodPost, fx.a.admin.token, path+":activate", confirm, 3, "price-activate-0004", http.StatusOK)
	if active.Summary.Status != "active" || active.Summary.Version == nil || *active.Summary.Version != 1 {
		t.Fatalf("active = %+v", active)
	}
	_, _, raw = priceBookCommand(t, http.MethodPut, manager, path, with(lines), 4, "price-update-0004", http.StatusConflict)
	wantErrorCode(t, raw, "PRICE_BOOK_STATUS_CONFLICT")

	// Nobody else learns that the list exists, and a store has none.
	for _, suffix := range []string{path, path + "/review"} {
		fx.want(t, http.MethodGet, "/api/factory-price-books"+suffix, fx.b.admin.token, nil, http.StatusNotFound)
	}
	priceBookCommand(t, http.MethodPost, fx.b.admin.token, path+":retire", map[string]any{"reason": "x"}, 4, "price-retire-0001", http.StatusNotFound)
	fx.exec(t, `UPDATE organizations SET type='store' WHERE id=$1`, fx.b.id)
	statuses := []int{}
	for _, suffix := range []string{"", path, path + "/review"} {
		status, _ := fx.do(t, http.MethodGet, "/api/factory-price-books"+suffix, fx.b.admin.token, nil)
		statuses = append(statuses, status)
	}
	fx.exec(t, `UPDATE organizations SET type='factory' WHERE id=$1`, fx.b.id)
	if fmt.Sprint(statuses) != "[403 403 403]" {
		t.Fatalf("a store reads wholesale prices: %v", statuses)
	}

	// Support reads and does not commit the workshop. The frozen recipes and
	// costs are in no answer.
	support, sessionID := fx.startSupportSession(t, fx.a.id, "revisar una lista de precios")
	for _, suffix := range []string{path, path + "/review"} {
		raw := string(fx.want(t, http.MethodGet, "/api/factory-price-books"+suffix, support, nil, http.StatusOK))
		for _, private := range []string{"board_price", "cost_per", "materials", "formula", `"basis"`} {
			if strings.Contains(raw, private) {
				t.Errorf("%s carries %s", suffix, private)
			}
		}
	}
	if status, raw := fx.do(t, http.MethodPost, "/api/factory-price-books"+path+":retire", support, map[string]any{"reason": "x"}); status != http.StatusForbidden {
		t.Fatalf("support retired a price list: %d %s", status, raw)
	}
	fx.endSupportSession(t, sessionID)

	priceBookCommand(t, http.MethodPost, fx.a.admin.token, path+":retire", map[string]any{"reason": " "}, 4, "price-retire-0002", http.StatusBadRequest)
	retired, _, _ := priceBookCommand(t, http.MethodPost, fx.a.admin.token, path+":retire", map[string]any{"reason": "subió el tablero"}, 4, "price-retire-0003", http.StatusOK)
	if retired.Summary.Status != "retired" || retired.Summary.RetireReason == nil || *retired.Summary.RetireReason != "subió el tablero" {
		t.Fatalf("retired = %+v", retired)
	}
	var page struct {
		Items []map[string]any `json:"items"`
	}
	fx.decode(t, http.MethodGet, "/api/factory-price-books?status=retired", manager, nil, http.StatusOK, &page)
	if len(page.Items) != 1 || page.Items[0]["id"] != draft.Summary.ID || page.Items[0]["line_count"] != 1.0 {
		t.Fatalf("retired price lists = %+v", page.Items)
	}
	fx.want(t, http.MethodGet, "/api/factory-price-books?status=otro", manager, nil, http.StatusBadRequest)
}
