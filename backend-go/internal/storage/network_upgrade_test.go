package storage_test

import (
	"context"
	"encoding/json"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/tiagofur/muebles-backend/db"
	"github.com/tiagofur/muebles-backend/internal/storage"
)

// TestSalesNetworkUpgrade (#462) takes a base of before the network, with a
// factory, the store it had created and a workshop on its own, through every
// migration since. The real runner does it, as in a deployment.
func TestSalesNetworkUpgrade(t *testing.T) {
	admin, runtime := multiOrgFreshMigrationAndRuntimeDB(t)
	ctx := context.Background()
	const before = 215
	identityApplyThrough(t, admin, before)
	run := func(sql string, args ...any) {
		t.Helper()
		if _, err := admin.Exec(ctx, sql, args...); err != nil {
			t.Fatalf("%s: %v", sql, err)
		}
	}
	migrations, err := db.EmbeddedMigrations()
	if err != nil {
		t.Fatal(err)
	}
	for _, migration := range migrations {
		if migration.Version <= before {
			run(`INSERT INTO schema_migrations (version, name) VALUES ($1, $2) ON CONFLICT DO NOTHING`, migration.Version, migration.Name)
		}
	}

	const (
		factory, store, other       = "71000000-0000-0000-0000-000000000001", "71000000-0000-0000-0000-000000000002", "71000000-0000-0000-0000-000000000003"
		factoryUser, storeUser      = "72000000-0000-0000-0000-000000000001", "72000000-0000-0000-0000-000000000002"
		otherUser                   = "72000000-0000-0000-0000-000000000003"
		ownWork, storeWork          = "73000000-0000-0000-0000-000000000001", "73000000-0000-0000-0000-000000000002"
		installing, otherWork       = "73000000-0000-0000-0000-000000000003", "73000000-0000-0000-0000-000000000004"
		customerOfFactory, ofStore  = "74000000-0000-0000-0000-000000000001", "74000000-0000-0000-0000-000000000002"
		customerOfOther, quote      = "74000000-0000-0000-0000-000000000003", "75000000-0000-0000-0000-000000000001"
		moduleOfFactory, ofTheStore = "76000000-0000-0000-0000-000000000001", "76000000-0000-0000-0000-000000000002"
	)
	run(`INSERT INTO organizations (id, name, slug, type, status, parent_organization_id) VALUES
		($1, 'Fábrica', 'up-factory', 'factory', 'provisioning', NULL), ($2, 'Tienda', 'up-store', 'store', 'provisioning', $1), ($3, 'Otro taller', 'up-other', 'factory', 'provisioning', NULL)`, factory, store, other)
	run(`INSERT INTO users (id, email, normalized_email, password_hash, name, account_status) SELECT id, name || '@up.test', name || '@up.test', 'x', name, 'active'
		FROM unnest(ARRAY[$1, $2, $3]::uuid[], ARRAY['factory', 'store', 'other']) u(id, name)`, factoryUser, storeUser, otherUser)
	run(`INSERT INTO memberships (organization_id, user_id, roles) VALUES ($1, $2, '{admin}'), ($3, $4, '{admin}'), ($5, $6, '{admin}'), ($3, $2, '{admin}')`,
		factory, factoryUser, store, storeUser, other, otherUser)
	run(`UPDATE organizations SET status='active', status_reason=NULL WHERE id = ANY($1)`, []string{factory, store, other})
	run(`INSERT INTO customers (id, name, organization_id) VALUES ($1, 'De la fábrica', $4), ($2, 'De la tienda', $5), ($3, 'Del otro', $6)`, customerOfFactory, ofStore, customerOfOther, factory, store, other)
	run(`INSERT INTO modules (id, code, name, organization_id) VALUES ($1, 'BAJO', 'Bajo', $3), ($2, 'BAJO', 'Bajo', $4)`, moduleOfFactory, ofTheStore, factory, store)
	for _, project := range []struct{ id, name, customer, seller, maker, status, installation string }{
		{ownWork, "Propia", customerOfFactory, factory, factory, "draft", ""},
		{storeWork, "De la tienda", ofStore, store, factory, "quoted", ""},
		{installing, "Instalándose", ofStore, store, factory, "quoted", `{"visits": []}`},
		{otherWork, "Del otro", customerOfOther, other, other, "draft", ""},
	} {
		run(`INSERT INTO projects (id, name, customer_id, status, organization_id, sales_organization_id, manufacturing_organization_id, installation)
			VALUES ($1, $2, $3, $4, $5, $5, $6, NULLIF($7, '')::jsonb)`, project.id, project.name, project.customer, project.status, project.seller, project.maker, project.installation)
	}
	run(`INSERT INTO project_items (id, project_id, module_id, quantity, organization_id) VALUES (uuid_generate_v4(), $1, $2, 2, $3)`, storeWork, ofTheStore, store)
	// A quote as old as the ones that kept no copy of their prices.
	run(`ALTER TABLE quote_revisions DISABLE TRIGGER USER`)
	run(`INSERT INTO quote_revisions (id, project_id, organization_id, revision_number, created_by) VALUES ($1, $2, $3, 1, $4)`, quote, storeWork, store, storeUser)
	run(`ALTER TABLE quote_revisions ENABLE TRIGGER USER`)

	read := func(table string) map[string]map[string]any {
		t.Helper()
		rows, err := admin.Query(ctx, `SELECT t.id::text, to_jsonb(t)::text FROM `+table+` t`)
		if err != nil {
			t.Fatal(err)
		}
		defer rows.Close()
		out := map[string]map[string]any{}
		for rows.Next() {
			var id, raw string
			if err := rows.Scan(&id, &raw); err != nil {
				t.Fatal(err)
			}
			row := map[string]any{}
			if err := json.Unmarshal([]byte(raw), &row); err != nil {
				t.Fatal(err)
			}
			out[id] = row
		}
		if err := rows.Err(); err != nil {
			t.Fatal(err)
		}
		return out
	}
	tables := []string{"organizations", "users", "memberships", "customers", "modules", "projects", "project_items", "quote_revisions"}
	was := map[string]map[string]map[string]any{}
	for _, table := range tables {
		if was[table] = read(table); len(was[table]) == 0 {
			t.Fatalf("%s is empty: the comparison proves nothing", table)
		}
	}

	upgrade := &storage.PostgresStore{Pool: admin}
	for range 2 { // the second deployment has nothing to do
		if err := upgrade.RunMigrations(ctx); err != nil {
			t.Fatal(err)
		}
	}
	for _, table := range tables {
		is := read(table)
		if len(is) != len(was[table]) {
			t.Errorf("%s had %d rows and has %d", table, len(was[table]), len(is))
		}
		for id, row := range was[table] {
			for column, value := range row {
				old, _ := json.Marshal(value)
				current, kept := is[id][column]
				if now, _ := json.Marshal(current); !kept || string(now) != string(old) {
					t.Errorf("%s %s: %s was %s and is %s", table, id, column, old, now)
				}
			}
		}
	}

	app := &storage.PostgresStore{Pool: runtime}
	if err := app.VerifyRLSReadiness(ctx); err != nil {
		t.Error(err)
	}
	for _, person := range []struct {
		name, organization, user                                string
		projects, relationships, installations, orders, clients int
	}{
		{"factory", factory, factoryUser, 3, 1, 1, 0, 1},
		{"store", store, storeUser, 2, 1, 1, 0, 1},
		{"other", other, otherUser, 1, 0, 0, 0, 1},
	} {
		withRLSActor(t, runtime, person.organization, person.user, func(tx pgx.Tx) {
			for table, want := range map[string]int{"projects": person.projects, "organization_relationships": person.relationships,
				"installation_orders": person.installations, "manufacturing_orders": person.orders, "customers": person.clients} {
				var n int
				if err := tx.QueryRow(ctx, `SELECT count(*) FROM `+table).Scan(&n); err != nil || n != want {
					t.Errorf("%s reads %d %s want %d (%v)", person.name, n, table, want, err)
				}
			}
		})
	}
	counts := func(user, organization string) int {
		t.Helper()
		var n int
		err := app.WithinTenantTx(ctx, storage.TenantActor{UserID: user, OrganizationID: organization}, func(ctx context.Context) error {
			members, err := app.CountOrganizationMembers(ctx, "")
			for _, count := range members {
				n += count
			}
			return err
		})
		if err != nil {
			t.Fatal(err)
		}
		return n
	}
	// Only the platform, out of any workshop, counts the people of others.
	if own, nobody := counts(storeUser, store), counts(storeUser, ""); own != 2 || nobody != 0 {
		t.Errorf("a store counts %d people in its workshop and %d out of it", own, nobody)
	}
	run(`UPDATE users SET platform_admin=TRUE WHERE id=$1`, factoryUser)
	if all, own := counts(factoryUser, ""), counts(factoryUser, factory); all != 4 || own != 1 {
		t.Errorf("the platform counts %d people, and %d from a workshop", all, own)
	}
	// The store it had created is connected. A project of before the relationships
	// keeps its factory and names none: nobody says now what was agreed then.
	var connected, named int
	if err := admin.QueryRow(ctx, `SELECT (SELECT count(*) FROM organization_relationships WHERE source_organization_id=$1 AND target_organization_id=$2 AND status='active' AND origin='parent_backfill'),
		(SELECT count(manufacturing_relationship_id) FROM projects)`, factory, store).Scan(&connected, &named); err != nil || connected != 1 || named != 0 {
		t.Errorf("relationships of the store = %d, projects that name one = %d (%v)", connected, named, err)
	}
}
