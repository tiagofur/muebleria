package storage_test

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"github.com/tiagofur/muebles-backend/internal/domain"
)

// #1895 over real PostgreSQL + real HTTP under the runtime role: an obra with
// a canonical release dispatches its frozen quantities, and its material stays
// reserved until it leaves the warehouse.

const otherObra1895 = "50000000-0000-0000-0000-0000000018f5"

type canonicalPicking struct {
	*gateSetup
	t    *testing.T
	line domain.MaterialRequirementLine
	keys int
}

// newCanonicalPicking derives the release and stocks EXACTLY what it needs. A
// second obra without canonical release needs the same material.
func newCanonicalPicking(t *testing.T) *canonicalPicking {
	t.Helper()
	c := &canonicalPicking{gateSetup: gateSetupFixture(t), t: t}
	var view struct{ Planning domain.MaterialPlanning }
	c.decode(c.materials(c.fx.projectID, "derive", c.release(), 200), &view)
	if len(view.Planning.Requirements.Lines) != 1 {
		t.Fatalf("fixture requirements changed: %+v", view.Planning.Requirements.Lines)
	}
	c.line = view.Planning.Requirements.Lines[0]
	multiOrgExec(t, c.fx.admin, fmt.Sprintf(`INSERT INTO material_stock (kind, material_id, quantity, min_stock, organization_id) VALUES ('%s','%s',%v,0,'%s')`,
		c.line.Kind, c.line.MaterialID, c.line.Quantity, rlsOrgA))
	multiOrgExec(t, c.fx.admin, `INSERT INTO projects (id, name, customer_id, status, organization_id, production_release)
	  SELECT '`+otherObra1895+`', 'Otra obra', customer_id, 'accepted', organization_id,
	  '{"id":"legacy-2","project_id":"`+otherObra1895+`","project_version":1,"design_revision_id":"x","bom_fingerprint":"fp2","released_by":"u","released_at":"2026-01-01T00:00:00Z"}'::jsonb
	  FROM projects WHERE id='`+c.fx.projectID+`'`)
	c.materials(otherObra1895, "derive", fmt.Sprintf(`{"lines":[{"kind":%q,"material_id":%q,"quantity":%v}]}`, c.line.Kind, c.line.MaterialID, c.line.Quantity), 200)
	return c
}

func (c *canonicalPicking) decode(rr *httptest.ResponseRecorder, into any) {
	c.t.Helper()
	if err := json.Unmarshal(rr.Body.Bytes(), into); err != nil {
		c.t.Fatal(err)
	}
}

func (c *canonicalPicking) release() string {
	return fmt.Sprintf(`{"production_release_id":%q}`, c.p1.Release.ID)
}

func (c *canonicalPicking) want(rr *httptest.ResponseRecorder, code int, what string) *httptest.ResponseRecorder {
	c.t.Helper()
	if rr.Code != code {
		c.t.Fatalf("%s=%d want %d: %s", what, rr.Code, code, rr.Body.String())
	}
	return rr
}

func (c *canonicalPicking) materials(project, action, body string, code int) *httptest.ResponseRecorder {
	c.t.Helper()
	return c.want(c.call(http.MethodPost, "/api/projects/"+project+"/materials/"+action, c.h.tokenA, body, "", ""), code, action)
}

func (c *canonicalPicking) key() string {
	c.keys++
	return fmt.Sprintf("canonical-picking-key-%04d", c.keys)
}

func (c *canonicalPicking) picking(action, extra string, code int) *httptest.ResponseRecorder {
	c.t.Helper()
	body := fmt.Sprintf(`{"project_id":%q,"material":%q%s}`, c.fx.projectID, c.line.Kind, extra)
	return c.want(c.call(http.MethodPost, "/api/picking/"+action, c.h.tokenA, body, "", c.key()), code, "picking "+action)
}

func (c *canonicalPicking) exact() string {
	return fmt.Sprintf(`,"production_release_id":%q`, c.p1.Release.ID)
}

// state is everything a refused command must leave untouched.
func (c *canonicalPicking) state() string {
	c.t.Helper()
	var out string
	if err := c.fx.admin.QueryRow(context.Background(), `
		SELECT concat_ws(' | ',
		  (SELECT string_agg(material_id || '=' || quantity::float8, ',' ORDER BY material_id) FROM material_stock WHERE organization_id = $2),
		  (SELECT count(*) FROM stock_movements),
		  (SELECT string_agg(material || '=' || status, ',' ORDER BY material) FROM project_picking WHERE project_id = $1),
		  (SELECT material_planning::text FROM projects WHERE id = $1))
	`, c.fx.projectID, rlsOrgA).Scan(&out); err != nil {
		c.t.Fatal(err)
	}
	return out
}

func (c *canonicalPicking) expect(balance float64, reservations string) {
	c.t.Helper()
	var gotBalance float64
	var gotReservations string
	if err := c.fx.admin.QueryRow(context.Background(), `
		SELECT (SELECT quantity::float8 FROM material_stock WHERE organization_id = $2 AND material_id = $3),
		       (SELECT COALESCE(string_agg(r->>'status', ',' ORDER BY r->>'reserved_at'), '')
		        FROM projects, jsonb_array_elements(COALESCE(NULLIF(material_planning->'reservations', 'null'), '[]')) r WHERE id = $1)
	`, c.fx.projectID, rlsOrgA, c.line.MaterialID).Scan(&gotBalance, &gotReservations); err != nil {
		c.t.Fatal(err)
	}
	if gotBalance != balance || gotReservations != reservations {
		c.t.Fatalf("balance=%v reservations=%q, want %v %q", gotBalance, gotReservations, balance, reservations)
	}
}

// otherReserves returns how much the second obra could reserve right now.
func (c *canonicalPicking) otherReserves() float64 {
	c.t.Helper()
	var out struct {
		Reserved []domain.ReserveLine `json:"reserved_lines"`
	}
	c.decode(c.materials(otherObra1895, "reserve", `{}`, 200), &out)
	total := 0.0
	for _, l := range out.Reserved {
		total += l.Quantity
	}
	return total
}

func (c *canonicalPicking) coverage() domain.ProjectLineCoverage {
	c.t.Helper()
	var view struct{ Coverage []domain.ProjectLineCoverage }
	c.decode(c.want(c.call(http.MethodGet, "/api/projects/"+c.fx.projectID+"/materials", c.h.tokenA, "", "", ""), 200, "materials"), &view)
	return view.Coverage[0]
}

func TestCanonicalPicking_1895_ReleaseThenDispatch(t *testing.T) {
	c := newCanonicalPicking(t)
	need := c.line.Quantity
	c.materials(c.fx.projectID, "reserve", c.release(), 200)
	c.materials(c.fx.projectID, "release", c.release(), 200)
	c.expect(need, "active")
	if got := c.otherReserves(); got != 0 {
		t.Fatalf("another obra took %v of the authorized material", got)
	}
	// The live project drifts: what leaves is still what was released.
	multiOrgExec(t, c.fx.admin, `UPDATE project_items SET quantity = quantity + 5 WHERE project_id='`+c.fx.projectID+`'`)
	c.picking("dispatch", c.exact(), 200)
	c.expect(0, "consumed")
	if got := c.coverage(); got.Dispatched != need || got.PendingReserve != 0 || got.Shortage != 0 || !got.Covered {
		t.Fatalf("delivered material shown as missing: %+v", got)
	}
	var stored bool
	if err := c.fx.admin.QueryRow(context.Background(), `SELECT material_planning ? 'dispatched_kinds' FROM projects WHERE id=$1`, c.fx.projectID).Scan(&stored); err != nil || stored {
		t.Fatalf("list state copied into the planning: %v %v", stored, err)
	}
	costing := c.want(c.call(http.MethodGet, "/api/projects/"+c.fx.projectID+"/costing", c.h.tokenA, "", "", ""), 200, "costing")
	if !strings.Contains(costing.Body.String(), c.line.MaterialID) {
		t.Fatalf("costing misses the dispatched material: %s", costing.Body.String())
	}
}

func TestCanonicalPicking_1895_DispatchBeforeRelease(t *testing.T) {
	for _, reserved := range []bool{true, false} {
		t.Run(fmt.Sprintf("reserved=%v", reserved), func(t *testing.T) {
			c := newCanonicalPicking(t)
			history := ""
			if reserved {
				c.materials(c.fx.projectID, "reserve", c.release(), 200)
				history = "consumed"
			}
			c.picking("dispatch", c.exact(), 200)
			c.expect(0, history)
			// The material arrives again: reserving must not take it twice.
			multiOrgExec(t, c.fx.admin, `UPDATE material_stock SET quantity = 50 WHERE organization_id='`+rlsOrgA+`'`)
			c.materials(c.fx.projectID, "reserve", c.release(), 200)
			c.materials(c.fx.projectID, "release", c.release(), 200) // no override
			c.expect(50, history)
		})
	}
}

func TestCanonicalPicking_1895_Unmark(t *testing.T) {
	c := newCanonicalPicking(t)
	need := c.line.Quantity
	c.materials(c.fx.projectID, "reserve", c.release(), 200)
	c.materials(c.fx.projectID, "release", c.release(), 200)
	c.picking("dispatch", c.exact(), 200)
	c.picking("revert", "", 200)
	c.expect(need, "consumed")
	if got := c.coverage(); got.PendingReserve != need || got.Covered {
		t.Fatalf("an unmarked list must be pending: %+v", got)
	}
	c.materials(c.fx.projectID, "reserve", c.release(), 200)
	c.expect(need, "consumed,active")
	if got := c.otherReserves(); got != 0 {
		t.Fatalf("another obra took %v", got)
	}
	c.picking("dispatch", c.exact(), 200)
	c.expect(0, "consumed,consumed")
}

func TestCanonicalPicking_1895_Refusals(t *testing.T) {
	c := newCanonicalPicking(t)
	c.materials(c.fx.projectID, "reserve", c.release(), 200)
	before := c.state()
	lines := fmt.Sprintf(`,"lines":[{"material_id":%q,"quantity":7}]`, c.line.MaterialID)
	for name, tc := range map[string]struct {
		extra string
		code  int
	}{
		"client lines with the release": {c.exact() + lines, 400},
		"client lines alone":            {lines, 400},
		"no release":                    {"", 409},
		"foreign release":               {`,"production_release_id":"70000000-0000-4000-8000-000000000099"`, 409},
	} {
		t.Run(name, func(t *testing.T) {
			c.picking("dispatch", tc.extra, tc.code)
			if after := c.state(); after != before {
				t.Fatalf("state changed\n%s\n%s", before, after)
			}
		})
	}
	t.Run("malformed release", func(t *testing.T) {
		rr := c.call(http.MethodPost, "/api/picking/dispatch", c.h.tokenA, fmt.Sprintf(`{"project_id":%q,"material":%q,"production_release_id":"no-uuid"}`, c.fx.projectID, c.line.Kind), "", c.key())
		if rr.Code != 409 || c.state() != before {
			t.Fatalf("%d %s", rr.Code, rr.Body.String())
		}
	})
	t.Run("list the release does not ask for", func(t *testing.T) {
		rr := c.call(http.MethodPost, "/api/picking/dispatch", c.h.tokenA, fmt.Sprintf(`{"project_id":%q,"material":"cintillas"%s}`, c.fx.projectID, c.exact()), "", c.key())
		if rr.Code != 409 || c.state() != before {
			t.Fatalf("%d %s", rr.Code, rr.Body.String())
		}
	})
	t.Run("short balance", func(t *testing.T) {
		multiOrgExec(t, c.fx.admin, `UPDATE material_stock SET quantity = quantity - 0.5 WHERE organization_id='`+rlsOrgA+`'`)
		short := c.state()
		if rr := c.picking("dispatch", c.exact(), 409); !strings.Contains(rr.Body.String(), "faltan") {
			t.Fatalf("the shortage is not named: %s", rr.Body.String())
		}
		if c.state() != short {
			t.Fatal("a refused dispatch changed the state")
		}
	})
	t.Run("without derived requirements", func(t *testing.T) {
		multiOrgExec(t, c.fx.admin, `UPDATE projects SET material_planning = NULL WHERE id='`+c.fx.projectID+`'`)
		empty := c.state()
		c.picking("dispatch", c.exact(), 409)
		if c.state() != empty {
			t.Fatal("a refused dispatch changed the state")
		}
	})
}

func TestCanonicalPicking_1895_RebindAndReplay(t *testing.T) {
	c := newCanonicalPicking(t)
	body := fmt.Sprintf(`{"project_id":%q,"material":%q%s}`, c.fx.projectID, c.line.Kind, c.exact())
	key := c.key()
	first := c.want(c.call(http.MethodPost, "/api/picking/dispatch", c.h.tokenA, body, "", key), 200, "dispatch")
	after := c.state()
	again := c.want(c.call(http.MethodPost, "/api/picking/dispatch", c.h.tokenA, body, "", key), 200, "replay")
	if first.Body.String() != again.Body.String() || c.state() != after {
		t.Fatal("the replay is not the receipt")
	}
	// Same requirements: harmless. Any other release: refused, nothing moves.
	c.materials(c.fx.projectID, "derive", c.release(), 200)
	multiOrgExec(t, c.fx.admin, `UPDATE projects SET material_planning=jsonb_set(material_planning,'{requirements,release_id}','"old-release"') WHERE id='`+c.fx.projectID+`'`)
	stale := c.state()
	if rr := c.materials(c.fx.projectID, "derive", c.release(), 409); !strings.Contains(rr.Body.String(), "listas despachadas") {
		t.Fatalf("unhelpful refusal: %s", rr.Body.String())
	}
	if c.state() != stale {
		t.Fatal("a refused derivation changed the state")
	}
}

func TestCanonicalPicking_1895_FaultAtEveryWrite(t *testing.T) {
	c := newCanonicalPicking(t)
	c.materials(c.fx.projectID, "reserve", c.release(), 200)
	c.materials(c.fx.projectID, "release", c.release(), 200)
	multiOrgExec(t, c.fx.admin, `CREATE FUNCTION fail_1895() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'fault 1895'; END; $$`)
	before := c.state()
	for table, event := range map[string]string{
		"material_stock": "UPDATE", "stock_movements": "INSERT", "projects": "UPDATE", "project_picking": "INSERT",
	} {
		multiOrgExec(t, c.fx.admin, `CREATE TRIGGER fail_1895 BEFORE `+event+` ON `+table+` FOR EACH ROW EXECUTE FUNCTION fail_1895()`)
		c.picking("dispatch", c.exact(), 500)
		multiOrgExec(t, c.fx.admin, `DROP TRIGGER fail_1895 ON `+table)
		if after := c.state(); after != before {
			t.Fatalf("%s: partial effects survived\n%s\n%s", table, before, after)
		}
	}
	c.picking("dispatch", c.exact(), 200)
	c.expect(0, "consumed")
}

// The release of one obra races the reservation of another for the only board.
func TestCanonicalPicking_1895_ConcurrentReservation(t *testing.T) {
	c := newCanonicalPicking(t)
	c.materials(c.fx.projectID, "reserve", c.release(), 200)
	var wg sync.WaitGroup
	codes := make([]int, 8)
	for i := range codes {
		wg.Add(1)
		go func() {
			defer wg.Done()
			project, action, body := otherObra1895, "reserve", `{}`
			if i == 0 {
				project, action, body = c.fx.projectID, "release", c.release()
			}
			codes[i] = c.call(http.MethodPost, "/api/projects/"+project+"/materials/"+action, c.h.tokenA, body, "", "").Code
		}()
	}
	wg.Wait()
	for i, code := range codes {
		if code != 200 {
			t.Fatalf("command %d=%d", i, code)
		}
	}
	var held float64
	if err := c.fx.admin.QueryRow(context.Background(), `
		SELECT COALESCE(sum((r->>'quantity')::float8), 0) FROM projects, jsonb_array_elements(material_planning->'reservations') r
		WHERE r->>'status' = 'active'`).Scan(&held); err != nil || held != c.line.Quantity {
		t.Fatalf("reserved %v of %v (%v)", held, c.line.Quantity, err)
	}
}

func TestCanonicalPicking_1895_Access(t *testing.T) {
	c := newCanonicalPicking(t)
	c.materials(c.fx.projectID, "reserve", c.release(), 200)
	before := c.state()
	body := fmt.Sprintf(`{"project_id":%q,"material":%q%s}`, c.fx.projectID, c.line.Kind, c.exact())
	c.want(c.call(http.MethodPost, "/api/picking/dispatch", c.h.tokenSeller, body, "", c.key()), 403, "seller dispatch")
	if c.state() != before {
		t.Fatal("a refused role changed the state")
	}
	// Another workshop manufactures it: for this one the obra does not exist.
	multiOrgExec(t, c.fx.admin, `ALTER TABLE projects DISABLE TRIGGER protect_project_organization_ownership;
	 UPDATE projects SET manufacturing_organization_id='`+rlsOrgB+`' WHERE id='`+c.fx.projectID+`';
	 ALTER TABLE projects ENABLE TRIGGER protect_project_organization_ownership;`)
	c.picking("dispatch", c.exact(), 404)
	if c.state() != before {
		t.Fatal("a foreign workshop changed the state")
	}
	// Nor does its reservation occupy this workshop's balance any more.
	if got := c.otherReserves(); got != c.line.Quantity {
		t.Fatalf("material of another workshop's obra still held here: %v", got)
	}
}

// An obra released before this rule keeps its balance and its reservation does
// not start holding material nobody can locate; dispatching it still works.
func TestCanonicalPicking_1895_ReleasedBeforeTheRule(t *testing.T) {
	c := newCanonicalPicking(t)
	c.materials(c.fx.projectID, "reserve", c.release(), 200)
	c.materials(c.fx.projectID, "release", c.release(), 200)
	multiOrgExec(t, c.fx.admin, `UPDATE projects SET material_planning=jsonb_set(material_planning,'{reservations,0,status}','"released"') WHERE id='`+c.fx.projectID+`'`)
	c.expect(c.line.Quantity, "released")
	if got := c.coverage(); got.Available != c.line.Quantity || !got.Covered {
		t.Fatalf("historical release changed the availability: %+v", got)
	}
	c.picking("dispatch", c.exact(), 200)
	c.expect(0, "consumed")
}
