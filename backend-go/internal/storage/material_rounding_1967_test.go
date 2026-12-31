package storage_test

import (
	"fmt"
	"net/http"
	"testing"
)

// #1967 over real PostgreSQL + HTTP: a requirement with three decimals is
// reserved, released, dispatched and unmarked without an override or residue.
func TestMaterialRounding_1967_ReserveReleaseDispatchRevert(t *testing.T) {
	c := newCanonicalPicking(t)
	balance := func(want float64) {
		t.Helper()
		var got float64
		if err := c.fx.admin.QueryRow(c.ctx, `SELECT quantity::float8 FROM material_stock WHERE organization_id=$1 AND material_id=$2`, rlsOrgA, c.line.MaterialID).Scan(&got); err != nil {
			t.Fatal(err)
		}
		if got != want {
			t.Fatalf("balance = %v, want %v", got, want)
		}
	}
	stock := func(quantity string) {
		multiOrgExec(t, c.fx.admin, `UPDATE material_stock SET quantity=`+quantity+` WHERE organization_id='`+rlsOrgA+`'`)
	}
	c.materials(otherObra1895, "derive", fmt.Sprintf(`{"lines":[{"kind":%q,"material_id":%q,"quantity":83.102}]}`, c.line.Kind, c.line.MaterialID), 200)

	stock("83.10") // really 0.01 short
	c.materials(otherObra1895, "reserve", `{}`, 200)
	if rr := c.call(http.MethodPost, "/api/projects/"+otherObra1895+"/materials/release", c.h.tokenA, `{}`, "", ""); rr.Code < 400 {
		t.Fatalf("a real shortage was released: %d %s", rr.Code, rr.Body.String())
	}

	stock("83.11")
	c.materials(otherObra1895, "reserve", `{}`, 200)
	c.materials(otherObra1895, "release", `{}`, 200) // no override

	body := func(lines string) string {
		return fmt.Sprintf(`{"project_id":%q,"material":%q%s}`, otherObra1895, c.line.Kind, lines)
	}
	lines := fmt.Sprintf(`,"lines":[{"material_id":%q,"quantity":83.11}]`, c.line.MaterialID)
	c.want(c.call(http.MethodPost, "/api/picking/dispatch", c.h.tokenA, body(lines), "", c.key()), 200, "dispatch")
	balance(0)
	c.want(c.call(http.MethodPost, "/api/picking/revert", c.h.tokenA, body(""), "", c.key()), 200, "revert")
	balance(83.11)
}
