package pilotreadiness

import (
	"encoding/json"
	"math"
	"net/http"
	"testing"

	"github.com/google/uuid"
)

// #1898 through the real router: seven dispatched sheets cost seven sheets,
// and the variance and margin of the obra follow that amount.
func TestJobCostingValuesBoardsPerSheetOverHTTP(t *testing.T) {
	token, project, board := fx.a.admin.token, uuid.NewString(), uuid.NewString()
	fx.exec(t, `
		INSERT INTO projects (id, name, customer_id, status, organization_id, costing)
		SELECT $1, 'Obra 1898', customer_id, 'draft', organization_id, '{"baseline":{"revenue":10000,"estimated_direct_cost":5339.70}}'::jsonb
		FROM projects WHERE id = $2`, project, fx.a.project.id)
	fx.exec(t, `
		INSERT INTO material_boards (id, code, name, width_mm, length_mm, thickness_mm, board_price, waste_percent, organization_id)
		VALUES ($1, 'T-1898-HTTP', 'Tablero 1898', 1220, 2440, 18, 850, 10, $2)`, board, fx.a.id)

	post := func(path, key string, body map[string]any) {
		t.Helper()
		status, raw, _ := fx.doWithHeaders(t, http.MethodPost, path, token, body, map[string]string{"Idempotency-Key": "pilot-costing-1898-" + key})
		if status >= http.StatusMultipleChoices {
			t.Fatalf("%s: %d %s", path, status, raw)
		}
	}
	post("/api/stock/movements", "stock", map[string]any{"kind": "tableros", "material_id": board, "type": "entrada", "quantity": 7})
	post("/api/picking/dispatch", "dispatch", map[string]any{"project_id": project, "material": "tableros", "lines": []map[string]any{{"material_id": board, "quantity": 7}}})

	raw := fx.want(t, http.MethodGet, "/api/projects/"+project+"/costing", token, nil, http.StatusOK)
	var view struct {
		Material struct {
			Lines []struct {
				UnitCost float64 `json:"unit_cost"`
				Amount   float64 `json:"amount"`
				Truth    string  `json:"truth"`
			} `json:"lines"`
		} `json:"material"`
		Summary struct {
			Direct   *float64 `json:"actual_direct_cost"`
			Variance *float64 `json:"variance"`
			Margin   *float64 `json:"actual_gross_margin"`
		} `json:"summary"`
	}
	if err := json.Unmarshal(raw, &view); err != nil {
		t.Fatal(err)
	}
	near := func(got *float64, want float64) bool { return got != nil && math.Abs(*got-want) < 0.01 }
	lines, sum := view.Material.Lines, view.Summary
	if len(lines) != 1 || lines[0].UnitCost != 850 || lines[0].Amount != 5950 || lines[0].Truth != "proxy" ||
		!near(sum.Direct, 5950) || !near(sum.Variance, 610.30) || !near(sum.Margin, 4050) {
		t.Fatalf("7 sheets at 850 against 5339.70 estimated: %s", raw)
	}
}
