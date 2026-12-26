package pilotreadiness

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"
)

// #680 through the real router: receipt replay, key conflict, tenant scope and
// the retirement of the routes that moved only part of a dispatch.
func TestPickingDispatchCommandOverHTTP(t *testing.T) {
	const material = "hw-pilot-680"
	owner, other := fx.a.admin.token, fx.b.admin.token
	project := fx.a.project.id
	post := func(t *testing.T, path, token, key string, body any) (int, string) {
		t.Helper()
		status, raw, _ := fx.doWithHeaders(t, http.MethodPost, path, token, body, map[string]string{"Idempotency-Key": key})
		return status, string(raw)
	}
	balance := func(t *testing.T) float64 {
		t.Helper()
		status, raw := fx.do(t, http.MethodGet, "/api/stock", owner, nil)
		var rows []struct {
			MaterialID string  `json:"material_id"`
			Quantity   float64 `json:"quantity"`
		}
		if status != http.StatusOK || json.Unmarshal(raw, &rows) != nil {
			t.Fatalf("stock: %d %s", status, raw)
		}
		for _, row := range rows {
			if row.MaterialID == material {
				return row.Quantity
			}
		}
		t.Fatalf("%s is not tracked", material)
		return 0
	}
	if status, raw := post(t, "/api/stock/movements", owner, "pilot-picking-680-seed", map[string]any{"kind": "herrajes", "material_id": material, "type": "entrada", "quantity": 10}); status != http.StatusCreated {
		t.Fatalf("entrada: %d %s", status, raw)
	}
	list := func(qty float64) map[string]any {
		return map[string]any{"project_id": project, "material": "herrajes", "lines": []map[string]any{{"material_id": material, "quantity": qty}}}
	}
	target := map[string]any{"project_id": project, "material": "herrajes"}

	if status, raw := post(t, "/api/picking/dispatch", other, "pilot-picking-680-foreign", list(4)); status != http.StatusNotFound {
		t.Fatalf("another workshop: %d %s", status, raw)
	}
	status, first := post(t, "/api/picking/dispatch", owner, "pilot-picking-680-dispatch", list(4))
	if status != http.StatusOK {
		t.Fatalf("dispatch: %d %s", status, first)
	}
	if status, replay := post(t, "/api/picking/dispatch", owner, "pilot-picking-680-dispatch", list(4)); status != http.StatusOK || replay != first {
		t.Fatalf("replay: %d %s, want the receipt %s", status, replay, first)
	}
	if status, raw := post(t, "/api/picking/dispatch", owner, "pilot-picking-680-dispatch", list(5)); status != http.StatusConflict || !strings.Contains(raw, "IDEMPOTENCY_CONFLICT") {
		t.Fatalf("same key, other payload: %d %s", status, raw)
	}
	if status, raw := post(t, "/api/picking/dispatch", owner, "pilot-picking-680-again", list(4)); status != http.StatusConflict || strings.Contains(raw, "IDEMPOTENCY") {
		t.Fatalf("second dispatch: %d %s", status, raw)
	}
	if got := balance(t); got != 6 {
		t.Fatalf("balance after one dispatch: %v", got)
	}
	if status, raw := post(t, "/api/picking/revert", other, "pilot-picking-680-foreign-revert", target); status != http.StatusNotFound {
		t.Fatalf("another workshop reverting: %d %s", status, raw)
	}
	for range 2 {
		if status, raw := post(t, "/api/picking/revert", owner, "pilot-picking-680-revert", target); status != http.StatusOK {
			t.Fatalf("revert: %d %s", status, raw)
		}
	}
	if got := balance(t); got != 10 {
		t.Fatalf("balance after the revert: %v", got)
	}

	// A tab opened before the release cannot move half a dispatch.
	if status, _ := fx.do(t, http.MethodPut, "/api/picking", owner, map[string]any{"project_id": project, "material": "herrajes", "status": "despachado"}); status == http.StatusOK {
		t.Fatal("PUT /api/picking still marks a list without moving stock")
	}
	if status, _ := post(t, "/api/stock/movements", owner, "pilot-picking-680-old-tab", map[string]any{"kind": "herrajes", "material_id": material, "type": "despacho", "quantity": 1, "project_id": project}); status != http.StatusBadRequest {
		t.Fatalf("a loose despacho was accepted: %d", status)
	}
	if got := balance(t); got != 10 {
		t.Fatalf("an old route moved stock: %v", got)
	}
}
