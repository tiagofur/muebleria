package pilotreadiness

import (
	"context"
	"net/http"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
)

// statementCounter counts what the server asks PostgreSQL.
type statementCounter struct{ n atomic.Int64 }

func (c *statementCounter) TraceQueryStart(ctx context.Context, _ *pgx.Conn, _ pgx.TraceQueryStartData) context.Context {
	c.n.Add(1)
	return ctx
}

func (*statementCounter) TraceQueryEnd(context.Context, *pgx.Conn, pgx.TraceQueryEndData) {}

// networkGenericSave: saving the project from its form changes neither who
// makes it nor its order.
func networkGenericSave(t *testing.T, g *networkGate) {
	const read = `SELECT jsonb_build_object('factory', manufacturing_organization_id, 'relationship', manufacturing_relationship_id,
		'sales', sales_organization_id, 'order', (SELECT to_jsonb(o) FROM manufacturing_orders o WHERE o.project_id=p.id))::text AS state,
		customer_id::text AS customer FROM projects p WHERE id=$1`
	before := fx.queryRow(t, read, g.project)
	fx.do(t, http.MethodPut, "/api/projects/"+g.project, g.admin.token, map[string]any{"name": "Obra guardada", "customer_id": before["customer"],
		"margin_factor": 1.35, "currency": "MXN", "status": "accepted", "sales_organization_id": g.stranger.id,
		"manufacturing_organization_id": g.second.id, "manufacturing_relationship_id": g.installerRelationship.ID, "manufacturing_order": map[string]any{"status": "completed"}})
	if after := fx.queryRow(t, read, g.project); after["state"] != before["state"] {
		t.Fatalf("saving the project changed\n%v\n%v", before["state"], after["state"])
	}
}

// networkCopies is how many rows each list gets. The limits below are for them;
// docs/pilot-readiness.md says what was measured.
const (
	networkCopies = 2000
	networkP95    = time.Second
)

// networkVolume measures the lists with one order and with thousands: the same
// number of statements, and an answer in time.
func networkVolume(t *testing.T, g *networkGate) {
	requests := []struct {
		name, method, path string
		token              string
		body               any
	}{
		{"cambiar de taller", http.MethodPost, "/api/auth/select-org", fx.scopedToken(t, fx.a.admin.email, g.storeSlug), map[string]any{"organization_id": fx.a.id}},
		{"equipo", http.MethodGet, "/api/org/memberships", fx.a.admin.token, nil},
		{"talleres de la plataforma", http.MethodGet, "/api/platform/organizations", fx.platform.token, nil},
		{"tiendas de la fábrica", http.MethodGet, "/api/factory/organizations", fx.a.admin.token, nil},
		{"vínculos", http.MethodGet, "/api/organization-relationships", fx.a.admin.token, nil},
		{"pedidos, fábrica", http.MethodGet, "/api/manufacturing-orders", fx.a.admin.token, nil},
		{"pedidos, tienda", http.MethodGet, "/api/manufacturing-orders", g.admin.token, nil},
		{"instalaciones", http.MethodGet, "/api/installation-orders", g.admin.token, nil},
	}
	ask := func(i int) {
		r := &requests[i]
		raw := fx.want(t, r.method, r.path, r.token, r.body, http.StatusOK)
		if r.method == http.MethodPost { // the old token ends with the change
			var next struct {
				Token string `json:"token"`
			}
			networkDecode(t, raw, &next)
			r.token = next.Token
		}
	}
	statements := func(i int) int64 {
		ask(i)
		before := fx.statements.n.Load()
		ask(i)
		return fx.statements.n.Load() - before
	}
	few := make([]int64, len(requests))
	for i := range requests {
		few[i] = statements(i)
	}
	networkFill(t, g)
	var organizations []struct {
		ID      string `json:"id"`
		Members int64  `json:"member_count"`
	}
	fx.decode(t, http.MethodGet, "/api/platform/organizations", fx.platform.token, nil, http.StatusOK, &organizations)
	for _, organization := range organizations {
		if !slices.Contains([]string{fx.a.id, fx.b.id, g.storeID}, organization.ID) {
			continue
		}
		if want := networkCount(t, `SELECT count(*) AS n FROM memberships WHERE organization_id=$1`, organization.ID); organization.Members != want {
			t.Errorf("%s has %d members and the list says %d", organization.ID, want, organization.Members)
		}
	}
	for i, r := range requests {
		many := statements(i)
		times := make([]time.Duration, 40)
		for n := range times {
			start := time.Now()
			ask(i)
			times[n] = time.Since(start)
		}
		slices.Sort(times)
		p95 := times[len(times)*95/100-1]
		t.Logf("%-26s %2d consultas, p50 %s, p95 %s", r.name, many, times[len(times)/2].Round(time.Millisecond), p95.Round(time.Millisecond))
		if few[i] == 0 || many > few[i] {
			t.Errorf("%s: %d statements with few rows and %d with many", r.name, few[i], many)
		}
		if p95 > networkP95 {
			t.Errorf("%s: p95 %s, the limit is %s", r.name, p95, networkP95)
		}
	}
}

// networkFill copies the finished work of the store: the triggers that keep an
// order as it was sent are not what is measured here.
func networkFill(t *testing.T, g *networkGate) {
	t.Helper()
	ctx := t.Context()
	err := pgx.BeginFunc(ctx, fx.pool, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `SET LOCAL session_replication_role = replica`); err != nil {
			return err
		}
		copyOf := func(table, where, changes, id string) error {
			_, err := tx.Exec(ctx, `INSERT INTO `+table+` SELECT (jsonb_populate_record(t, jsonb_build_object(`+changes+`))).* FROM `+table+` t, generate_series(1, $2::int) i WHERE `+where, id, networkCopies)
			return err
		}
		const project, order = `'project_id', md5(t.project_id::text||i)::uuid`, `'order_id', md5(t.order_id::text||i)::uuid`
		for _, c := range [][4]string{
			{"projects", "t.id=$1", `'id', md5(t.id::text||i)::uuid`, g.project},
			{"manufacturing_orders", "t.id=$1", `'id', md5(t.id::text||i)::uuid, 'created_at', t.created_at - i * interval '1 minute', ` + project, g.order},
			{"manufacturing_order_submissions", "t.order_id=$1", order + `, ` + project, g.order},
			{"manufacturing_order_items", "t.order_id=$1", order, g.order},
			{"manufacturing_order_events", "t.order_id=$1", order + `, ` + project, g.order},
			{"installation_orders", "t.id=$1", `'id', md5(t.id::text||i)::uuid, 'created_at', t.created_at - i * interval '1 minute', ` + project, g.installation},
			{"installation_order_events", "t.order_id=$1", order, g.installation},
			{"organizations", "t.id=$1", `'id', md5(t.id::text||i)::uuid, 'slug', t.slug || '-' || i, 'name', t.name || ' ' || i`, g.storeID},
			{"organization_relationships", "t.id=$1", `'id', md5(t.id::text||i)::uuid, 'target_organization_id', md5(t.target_organization_id::text||i)::uuid`, g.relationship},
			{"users", "t.id=$1", `'id', md5(t.id::text||i)::uuid, 'email', i || t.email, 'normalized_email', i || t.normalized_email`, g.seller.id},
		} {
			if err := copyOf(c[0], c[1], c[2], c[3]); err != nil {
				t.Errorf("copy %s: %v", c[0], err)
				return err
			}
		}
		_, err := tx.Exec(ctx, `INSERT INTO memberships (organization_id, user_id, roles) SELECT $1, md5($2::text||i)::uuid, '{vendedor}' FROM generate_series(1, $3::int) i`, fx.a.id, g.seller.id, networkCopies)
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	for _, table := range strings.Fields("projects manufacturing_orders manufacturing_order_submissions manufacturing_order_items manufacturing_order_events organizations organization_relationships memberships users installation_orders") {
		fx.exec(t, `ANALYZE `+table)
	}
}
