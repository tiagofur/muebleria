package pilotreadiness

import (
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"testing"

	"github.com/google/uuid"
)

// #1897 through the real router: the actual cost, variance and margin of an
// obra follow the material that is out, not every dispatch ever made.
func TestJobCostingIgnoresRevertedDispatchesOverHTTP(t *testing.T) {
	const revenue, estimated = 10000.0, 4000.0
	token, project := fx.a.admin.token, uuid.NewString()
	fx.exec(t, `
		INSERT INTO projects (id, name, customer_id, status, organization_id, costing)
		SELECT $1, 'Obra 1897', customer_id, 'draft', organization_id, $3::jsonb FROM projects WHERE id = $2`,
		project, fx.a.project.id, fmt.Sprintf(`{"baseline":{"revenue":%v,"estimated_direct_cost":%v}}`, revenue, estimated))
	row := fx.queryRow(t, `SELECT id::text, board_price::float8 AS cost FROM material_boards WHERE organization_id = $1 AND board_price > 0 ORDER BY id LIMIT 1`, fx.a.id)
	board, unitCost := row["id"].(string), row["cost"].(float64)

	step := 0
	post := func(path string, body map[string]any) {
		t.Helper()
		step++
		status, raw, _ := fx.doWithHeaders(t, http.MethodPost, path, token, body, map[string]string{"Idempotency-Key": fmt.Sprintf("pilot-costing-1897-%02d", step)})
		if status >= http.StatusMultipleChoices {
			t.Fatalf("%s: %d %s", path, status, raw)
		}
	}
	dispatch := func(quantity float64) {
		t.Helper()
		post("/api/picking/dispatch", map[string]any{"project_id": project, "material": "tableros", "lines": []map[string]any{{"material_id": board, "quantity": quantity}}})
	}
	revert := func() {
		t.Helper()
		post("/api/picking/revert", map[string]any{"project_id": project, "material": "tableros"})
	}
	near := func(got *float64, want float64) bool { return got != nil && math.Abs(*got-want) < 0.01 }
	expect := func(quantity float64) {
		t.Helper()
		raw := fx.want(t, http.MethodGet, "/api/projects/"+project+"/costing", token, nil, http.StatusOK)
		var view struct {
			Material struct {
				Lines []struct {
					Quantity float64 `json:"quantity"`
				} `json:"lines"`
			} `json:"material"`
			Summary struct {
				Material *float64 `json:"actual_material_cost"`
				Direct   *float64 `json:"actual_direct_cost"`
				Variance *float64 `json:"variance"`
				Margin   *float64 `json:"actual_gross_margin"`
			} `json:"summary"`
		}
		if err := json.Unmarshal(raw, &view); err != nil {
			t.Fatal(err)
		}
		lines := view.Material.Lines
		if (quantity == 0) != (len(lines) == 0) || (len(lines) > 0 && (len(lines) != 1 || lines[0].Quantity != quantity)) {
			t.Fatalf("material lines, want quantity %v: %s", quantity, raw)
		}
		cost, sum := quantity*unitCost, view.Summary
		if !near(sum.Material, cost) || !near(sum.Direct, cost) || !near(sum.Variance, cost-estimated) || !near(sum.Margin, revenue-cost) {
			t.Fatalf("summary, want material cost %v: %s", cost, raw)
		}
	}

	post("/api/stock/movements", map[string]any{"kind": "tableros", "material_id": board, "type": "entrada", "quantity": 20})
	expect(0)
	dispatch(7)
	expect(7)
	revert()
	expect(0)
	dispatch(1)
	expect(1)
}
