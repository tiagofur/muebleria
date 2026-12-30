package storage_test

import (
	"context"
	"errors"
	"os"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"github.com/tiagofur/muebles-backend/internal/application"
	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/storage"
)

// Muebles copiados de una tienda comparados con los de su fábrica (#454).

type copyFixture struct {
	*subscriptionFixture
	published    *domain.CatalogPublication
	subscription *domain.StoreCatalogSubscription
}

// newCopyFixture makes C a store with a real copy of the catalog of A: the one
// that creating a store makes.
// Its store was created before 000231: it kept the costs of the copy.
func newCopyFixture(t *testing.T) *copyFixture {
	t.Helper()
	fx := newStoreCopyFixture(t)
	fx.exec(t, `ALTER TABLE workshop_settings DISABLE TRIGGER guard_catalog_costs_withheld`)
	fx.exec(t, `UPDATE workshop_settings SET catalog_costs_withheld=FALSE WHERE organization_id=$1`, rlsOrgC)
	fx.exec(t, `ALTER TABLE workshop_settings ENABLE TRIGGER guard_catalog_costs_withheld`)
	for table, cost := range map[string]string{"material_boards": "board_price", "edge_bands": "cost_per_ml", "hardwares": "cost_per_unit", "modules": "base_labor_cost"} {
		fx.exec(t, `UPDATE `+table+` mine SET `+cost+`=theirs.`+cost+` FROM `+table+` theirs WHERE mine.organization_id=$1 AND theirs.organization_id=$2 AND theirs.code=mine.code`, rlsOrgC, rlsOrgA)
	}
	return fx
}

// newStoreCopyFixture is the store as it is created now.
func newStoreCopyFixture(t *testing.T, before ...string) *copyFixture {
	t.Helper()
	fx := &copyFixture{subscriptionFixture: newSubscriptionFixture(t)}
	const component, structure = "54000000-0000-0000-0000-000000000011", "54000000-0000-0000-0000-000000000012"
	fx.exec(t, `INSERT INTO components (id, code, name, placement, geometry_kind, length_mm, width_mm, thickness_mm, option_roles, organization_id)
		VALUES ($1, 'LAT', 'Lateral', 'lateral', 'board', 700, 560, 18, '{CUERPO}', $2)`, component, rlsOrgA)
	fx.exec(t, `INSERT INTO structures (id, code, name, width_mm, height_mm, depth_mm, organization_id) VALUES ($1, 'CUE', 'Cuerpo', 600, 720, 560, $2)`, structure, rlsOrgA)
	fx.exec(t, `INSERT INTO structure_components (structure_id, component_id, quantity, organization_id) VALUES ($1, $2, 2, $3)`, structure, component, rlsOrgA)
	fx.exec(t, `UPDATE modules SET structure_id=$2 WHERE id=$1`, publicationModule, structure)
	fx.exec(t, `INSERT INTO module_presets (module_id, name, width_mm, height_mm, depth_mm, organization_id) VALUES ($1, '60', 600, 720, 560, $2), ($1, '45', 450, 720, 560, $2)`, publicationModule, rlsOrgA)
	fx.published = fx.publish(t, publicationModule, publicationSecond)
	fx.subscription = fx.secondStore(t, fx.published.ID)
	for _, sql := range before {
		fx.exec(t, sql, rlsOrgA)
	}
	fx.exec(t, `INSERT INTO workshop_settings (organization_id) VALUES ($1) ON CONFLICT DO NOTHING`, rlsOrgC)
	cloner := &storage.PostgresStore{Pool: fx.admin}
	if err := cloner.CloneCatalog(fx.ctx, rlsOrgA, rlsOrgC); err != nil {
		t.Fatalf("clone: %v", err)
	}
	return fx
}

func (fx *copyFixture) copies(t *testing.T) map[string]domain.StoreCatalogCopy {
	t.Helper()
	report, err := fx.subscriptions.Copies(fx.ctx, fx.actor(rlsOrgC), fx.subscription.ID)
	if err != nil {
		t.Fatalf("copies: %v", err)
	}
	out := map[string]domain.StoreCatalogCopy{}
	for _, item := range report.Copies {
		out[item.Code] = item
	}
	return out
}

func (fx *copyFixture) decide(organizationID string, decisions ...domain.StoreCatalogCopyDecision) error {
	_, err := fx.subscriptions.DecideCopies(fx.ctx, application.CatalogCopyCommand{RelationshipActor: fx.actor(organizationID),
		SubscriptionID: fx.subscription.ID, PublicationID: fx.published.ID, Decisions: decisions})
	return err
}

func link(item domain.StoreCatalogCopy) domain.StoreCatalogCopyDecision {
	return domain.StoreCatalogCopyDecision{ModuleID: item.ModuleID, Decision: domain.CatalogCopyLinked, Version: item.Version}
}

func (fx *copyFixture) storeCatalog(t *testing.T) string {
	t.Helper()
	var out string
	if err := fx.admin.QueryRow(fx.ctx, `SELECT (SELECT string_agg(row_to_json(m)::text, '|' ORDER BY id) FROM modules m WHERE organization_id=$1)
		|| (SELECT string_agg(row_to_json(c)::text, '|' ORDER BY id) FROM components c WHERE organization_id=$1)`, rlsOrgC).Scan(&out); err != nil {
		t.Fatal(err)
	}
	return out
}

func TestCatalogCopiesAreClassified(t *testing.T) {
	fx := newCopyFixture(t)
	// The copy used to lose what each group offers.
	var offered int
	if err := fx.admin.QueryRow(fx.ctx, `SELECT count(*) FROM option_group_members m JOIN material_boards b ON b.id=m.entity_id AND b.organization_id=m.organization_id
		WHERE m.organization_id=$1`, rlsOrgC).Scan(&offered); err != nil || offered != 1 {
		t.Fatalf("the copy offers %d options, err=%v", offered, err)
	}
	copies := fx.copies(t)
	one, two := copies["BJ-60"], copies["BJ-80"]
	if one.Class != domain.CatalogCopyEquivalent || one.ProductID != publicationModule || one.ModuleID == publicationModule ||
		two.Class != domain.CatalogCopyEquivalent || one.Decision != domain.CatalogCopyPending {
		t.Fatalf("a faithful copy = %+v", copies)
	}

	change := func(sql, undo string, want domain.CatalogCopyClass, areas ...domain.CatalogPublicationArea) {
		t.Helper()
		fx.exec(t, sql, rlsOrgC)
		if got := fx.copies(t)["BJ-60"]; got.Class != want || !slices.Equal(got.Areas, areas) {
			t.Errorf("%s = %s %v want %s %v", sql, got.Class, got.Areas, want, areas)
		}
		fx.exec(t, undo, rlsOrgC)
	}
	const mine = ` WHERE organization_id=$1 AND code='BJ-60'`
	change(`UPDATE modules SET name='Roma'`+mine, `UPDATE modules SET name='Bajo 60'`+mine, domain.CatalogCopyCommercial, domain.CatalogAreaName)
	change(`UPDATE modules SET base_labor_cost=1, notes='x'`+mine, `UPDATE modules SET notes='SECRETO'`+mine, domain.CatalogCopyEquivalent)
	change(`UPDATE modules SET width_mm=610`+mine, `UPDATE modules SET width_mm=600`+mine, domain.CatalogCopyManufacturing, domain.CatalogAreaMeasures, domain.CatalogAreaManufacturing)
	// What the store sees is the same and the piece is built in another way.
	change(`UPDATE components SET width_mm=500 WHERE organization_id=$1`, `UPDATE components SET width_mm=560 WHERE organization_id=$1`, domain.CatalogCopyManufacturing, domain.CatalogAreaManufacturing)
	// A board of its own is offered, and no sale has to choose it.
	change(`WITH board AS (INSERT INTO material_boards (code, name, width_mm, length_mm, thickness_mm, board_price, organization_id) VALUES ('PROPIO', 'Propio', 1830, 2440, 18, 1, $1) RETURNING id)
		INSERT INTO option_group_members (option_group_id, entity_id, organization_id) SELECT g.id, board.id, $1 FROM option_groups g, board WHERE g.organization_id=$1 AND g.code='CUERPO'`,
		`DELETE FROM option_group_members m USING material_boards b WHERE b.id=m.entity_id AND b.organization_id=$1 AND b.code='PROPIO'`, domain.CatalogCopyCommercial, domain.CatalogAreaChoices)
	change(`UPDATE material_boards SET thickness_mm=15 WHERE organization_id=$1 AND code='BLANCO'`, `UPDATE material_boards SET thickness_mm=18 WHERE organization_id=$1 AND code='BLANCO'`,
		domain.CatalogCopyManufacturing, domain.CatalogAreaThickness)

	// A version from before says nothing of its recipes, and that is not a yes.
	fx.exec(t, `ALTER TABLE catalog_publication_items DISABLE TRIGGER USER`)
	fx.exec(t, `UPDATE catalog_publication_items SET recipe_fingerprint=NULL`)
	if got := fx.copies(t)["BJ-60"]; got.Class != domain.CatalogCopyUnverified {
		t.Errorf("without a recipe = %+v", got)
	}
}

func TestCatalogCopiesAreDecidedByTheStore(t *testing.T) {
	fx := newCopyFixture(t)
	fx.exec(t, `UPDATE modules SET width_mm=810 WHERE organization_id=$1 AND code='BJ-80'`, rlsOrgC)
	fx.exec(t, `INSERT INTO modules (code, name, width_mm, height_mm, depth_mm, organization_id) VALUES ('PROPIO', 'Mueble propio', 1, 1, 1, $1)`, rlsOrgC)
	before, copies := fx.storeCatalog(t), fx.copies(t)
	one, two, three := copies["BJ-60"], copies["BJ-80"], copies["PROPIO"]
	if three.Class != domain.CatalogCopyUnmatched || three.ProductID != "" {
		t.Fatalf("a product of its own = %+v", three)
	}
	var notEquivalent *application.CatalogCopyNotEquivalentError
	if err := fx.decide(rlsOrgC, link(one), link(two)); !errors.As(err, &notEquivalent) || len(notEquivalent.Copies) != 1 || notEquivalent.Copies[0].Code != "BJ-80" {
		t.Fatalf("linked a divergent copy: %v", err)
	}
	if got := fx.copies(t)["BJ-60"]; got.Version != 0 {
		t.Fatalf("half a command: %+v", got)
	}
	for name, tc := range map[string]struct {
		err  error
		want error
	}{
		"nothing":           {fx.decide(rlsOrgC), application.ErrInvalidCatalogCopyDecision},
		"twice the same":    {fx.decide(rlsOrgC, link(one), link(one)), application.ErrInvalidCatalogCopyDecision},
		"a copy of nobody":  {fx.decide(rlsOrgC, domain.StoreCatalogCopyDecision{ModuleID: publicationModule, Decision: domain.CatalogCopyOwn}), storage.ErrStoreCatalogProductNotFound},
		"the factory":       {fx.decide(rlsOrgA, link(one)), application.ErrCatalogSubscriptionNotOfStore},
		"another store":     {fx.decide(rlsOrgB, link(one)), storage.ErrCatalogSubscriptionNotFound},
		"an unread version": {fx.decide(rlsOrgC, domain.StoreCatalogCopyDecision{ModuleID: one.ModuleID, Decision: domain.CatalogCopyOwn, Version: 4}), storage.ErrVersionConflict},
	} {
		if !errors.Is(tc.err, tc.want) {
			t.Errorf("%s = %v want %v", name, tc.err, tc.want)
		}
	}
	own := domain.StoreCatalogCopyDecision{ModuleID: three.ModuleID, Decision: domain.CatalogCopyOwn}
	if err := fx.decide(rlsOrgC, link(one), own); err != nil {
		t.Fatal(err)
	}
	copies = fx.copies(t)
	if copies["BJ-60"].Decision != domain.CatalogCopyLinked || copies["PROPIO"].Decision != domain.CatalogCopyOwn || copies["BJ-80"].Decision != domain.CatalogCopyPending {
		t.Fatalf("decided = %+v", copies)
	}
	if fx.storeCatalog(t) != before {
		t.Fatal("deciding changed the copied catalog")
	}

	// The link stays with another code, and a product is one copy only.
	fx.exec(t, `UPDATE modules SET code='ROMA' WHERE id=$1`, one.ModuleID)
	if got := fx.copies(t)["ROMA"]; got.ProductID != publicationModule || got.Class != domain.CatalogCopyCommercial {
		t.Fatalf("renamed = %+v", got)
	}
	fx.exec(t, `UPDATE modules SET code='BJ-60', width_mm=600, structure_id=(SELECT structure_id FROM modules WHERE id=$2) WHERE id=$1`, two.ModuleID, one.ModuleID)
	fx.exec(t, `INSERT INTO module_presets (module_id, name, width_mm, height_mm, depth_mm, organization_id) SELECT $1, name, width_mm, height_mm, depth_mm, organization_id FROM module_presets WHERE module_id=$2`, two.ModuleID, one.ModuleID)
	twin := fx.copies(t)["BJ-60"]
	if !twin.Class.Linkable() {
		t.Fatalf("twin = %+v", twin)
	}
	if err := fx.decide(rlsOrgC, link(twin)); !errors.Is(err, storage.ErrCatalogCopyProductTaken) {
		t.Fatalf("one product, two copies: %v", err)
	}
	// One command moves it.
	if err := fx.decide(rlsOrgC, link(twin), domain.StoreCatalogCopyDecision{ModuleID: one.ModuleID, Decision: domain.CatalogCopyPending, Version: 1}); err != nil {
		t.Fatal(err)
	}
	if copies = fx.copies(t); copies["ROMA"].Decision != domain.CatalogCopyPending || copies["BJ-60"].Decision != domain.CatalogCopyLinked {
		t.Fatalf("moved = %+v", copies)
	}
	var events int
	if err := fx.admin.QueryRow(fx.ctx, `SELECT count(*) FROM security_audit_events WHERE event_type='store_catalog_copies_decided' AND organization_id=$1`, rlsOrgC).Scan(&events); err != nil || events != 2 {
		t.Fatalf("events = %d %v", events, err)
	}
}

// The rules hold for statements written by hand under the application's role.
func TestCatalogCopiesDirectSQL(t *testing.T) {
	fx := newCopyFixture(t)
	one := fx.copies(t)["BJ-60"]
	if err := fx.decide(rlsOrgC, link(one)); err != nil {
		t.Fatal(err)
	}
	insert := func(store, module, product, publication string) string {
		return `INSERT INTO store_catalog_copies (store_organization_id, module_id, factory_organization_id, decision, product_id, publication_id)
			VALUES ('` + store + `', '` + module + `', '` + rlsOrgA + `', 'linked', '` + product + `', '` + publication + `')`
	}
	two := fx.copies(t)["BJ-80"].ModuleID
	for name, tc := range map[string]struct{ organization, user, sql, code string }{
		"furniture of the factory":     {rlsOrgC, rlsUserC, insert(rlsOrgC, publicationSecond, publicationSecond, fx.published.ID), "23514"},
		"a product that is not there":  {rlsOrgC, rlsUserC, insert(rlsOrgC, two, rlsOrgC, fx.published.ID), "23514"},
		"a version it does not use":    {rlsOrgC, rlsUserC, insert(rlsOrgC, two, publicationSecond, rlsOrgA), "23514"},
		"the factory decides for it":   {rlsOrgA, rlsUserA, insert(rlsOrgC, two, publicationSecond, fx.published.ID), "42501"},
		"skip the version":             {rlsOrgC, rlsUserC, `UPDATE store_catalog_copies SET decision='own', product_id=NULL`, "23514"},
		"linked without a product":     {rlsOrgC, rlsUserC, `UPDATE store_catalog_copies SET product_id=NULL, version=version+1`, "23514"},
		"delete it":                    {rlsOrgC, rlsUserC, `DELETE FROM store_catalog_copies`, "42501"},
		"read the recipe of a product": {rlsOrgC, rlsUserC, `UPDATE catalog_publication_items SET recipe_fingerprint='x'`, "42501"},
	} {
		withRLSActor(t, fx.app, tc.organization, tc.user, func(tx pgx.Tx) {
			_, err := tx.Exec(fx.ctx, tc.sql)
			var pgErr *pgconn.PgError
			if !errors.As(err, &pgErr) || pgErr.Code != tc.code {
				t.Errorf("%s = %v want %s", name, err, tc.code)
			}
		})
	}
	// B sells for A too, and never subscribed.
	for organization, user := range map[string]string{rlsOrgA: rlsUserA, rlsOrgB: rlsUserB} {
		withRLSActor(t, fx.app, organization, user, func(tx pgx.Tx) {
			var visible int
			if err := tx.QueryRow(fx.ctx, `SELECT (SELECT count(*) FROM store_catalog_copies)
				+ (SELECT count(*) FROM store_catalog_recipe_matches($1, ARRAY[$2]::uuid[], ARRAY['x']))`, fx.published.ID, publicationModule).Scan(&visible); err != nil || visible != 0 {
				t.Errorf("%s sees %d rows, err=%v", organization, visible, err)
			}
		})
	}
}

func TestCatalogCopiesConcurrencyAndRollback(t *testing.T) {
	fx := newCopyFixture(t)
	one := fx.copies(t)["BJ-60"]
	for range 2 { // the first decision, and a change
		var wg sync.WaitGroup
		results := make([]error, 6)
		for i := range results {
			wg.Add(1)
			go func() { defer wg.Done(); results[i] = fx.decide(rlsOrgC, link(one)) }()
		}
		wg.Wait()
		won := 0
		for _, err := range results {
			if err == nil {
				won++
			} else if !errors.Is(err, storage.ErrVersionConflict) {
				t.Errorf("race: %v", err)
			}
		}
		if won != 1 {
			t.Fatalf("%d won from version %d", won, one.Version)
		}
		one = fx.copies(t)["BJ-60"]
	}
	fx.exec(t, `CREATE FUNCTION refuse_copy_audit() RETURNS TRIGGER LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'no audit'; END $$`)
	fx.exec(t, `CREATE TRIGGER refuse_copy_audit BEFORE INSERT ON security_audit_events FOR EACH ROW EXECUTE FUNCTION refuse_copy_audit()`)
	if err := fx.decide(rlsOrgC, domain.StoreCatalogCopyDecision{ModuleID: one.ModuleID, Decision: domain.CatalogCopyOwn, Version: one.Version}); err == nil {
		t.Fatal("decided without evidence")
	}
	if got := fx.copies(t)["BJ-60"]; got.Decision != domain.CatalogCopyLinked || got.Version != 2 {
		t.Fatalf("half a decision: %+v", got)
	}
	raw, err := os.ReadFile("../../db/migration/000222_store_catalog_copies.down.sql")
	if err != nil {
		t.Fatal(err)
	}
	for _, reason := range []string{"stores decided", "published versions"} {
		if _, err := fx.admin.Exec(fx.ctx, string(raw)); err == nil || !strings.Contains(err.Error(), reason) {
			t.Fatalf("rolled back over facts: %v", err)
		}
		fx.exec(t, `DELETE FROM store_catalog_copies`)
	}
}

func TestStoreCatalogCopiesMigration(t *testing.T) {
	pool := multiOrgFreshMigrationDB(t)
	identityApplyThrough(t, pool, 221)
	up, down := "000222_store_catalog_copies.up.sql", "000222_store_catalog_copies.down.sql"
	applyMigrationFile(t, pool, up)
	applyMigrationFile(t, pool, down)
	var left int
	if err := pool.QueryRow(context.Background(), `SELECT (SELECT count(*) FROM pg_class WHERE relname LIKE 'store_catalog_copies%')
		+ (SELECT count(*) FROM pg_proc WHERE proname IN ('guard_store_catalog_copy', 'store_catalog_recipe_matches'))
		+ (SELECT count(*) FROM information_schema.columns WHERE table_name = 'catalog_publication_items' AND column_name = 'recipe_fingerprint')
		+ (SELECT count(*) FROM rls_policy_inventory WHERE table_name = 'store_catalog_copies')`).Scan(&left); err != nil || left != 0 {
		t.Fatalf("the way back left %d objects, err=%v", left, err)
	}
	applyMigrationFile(t, pool, up)
}
