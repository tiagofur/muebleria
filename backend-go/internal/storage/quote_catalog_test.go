package storage_test

import (
	"context"
	"errors"
	"fmt"
	"os"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/storage"
)

// Cotizaciones de una tienda atadas a la versión del catálogo de su fábrica
// (#454), con PostgreSQL real y el rol de la aplicación.

const quoteCatalogCustomer = "54000000-0000-0000-0000-0000000000c1"

type quoteCatalogFixture struct{ *copyFixture }

func newQuoteCatalogFixture(t *testing.T) *quoteCatalogFixture {
	t.Helper()
	fx := &quoteCatalogFixture{newCopyFixture(t)}
	fx.exec(t, `INSERT INTO customers (id, name, organization_id) VALUES ($1, 'Clienta', $2)`, quoteCatalogCustomer, rlsOrgC)
	return fx
}

// project is work that C sells with these pieces, one line each.
func (fx *quoteCatalogFixture) project(t *testing.T, number int, factory string, codes ...string) string {
	t.Helper()
	id := fmt.Sprintf("54000000-0000-0000-0000-0000000001%02d", number)
	fx.exec(t, `INSERT INTO projects (id, name, customer_id, status, organization_id, sales_organization_id, manufacturing_organization_id) VALUES ($1, 'Obra', $2, 'draft', $3, $3, $4)`,
		id, quoteCatalogCustomer, rlsOrgC, factory)
	for i, code := range codes {
		line := fmt.Sprintf("54000000-0000-0000-0000-00000002%02d%02d", number, i)
		fx.exec(t, `INSERT INTO project_items (id, project_id, module_id, quantity, measure_preset_id, organization_id)
			SELECT $1, $2, id, 1, (SELECT p.id FROM module_presets p WHERE p.module_id=modules.id AND p.name='60'), organization_id FROM modules WHERE organization_id=$3 AND code=$4`, line, id, rlsOrgC, code)
		fx.exec(t, `INSERT INTO project_item_choices (project_item_id, option_group_code, choice_entity_id, organization_id)
			SELECT $1, 'CUERPO', id, organization_id FROM material_boards WHERE organization_id=$2 AND code='BLANCO'`, line, rlsOrgC)
	}
	return id
}

func (fx *quoteCatalogFixture) quote(projectID string) (string, error) {
	var id string
	err := fx.store.WithinTenantTx(fx.ctx, storage.TenantActor{UserID: rlsUserC, OrganizationID: rlsOrgC}, func(ctx context.Context) error {
		out, err := fx.store.CreateInitialQuoteRevision(ctx, storage.CreateInitialQuoteRevisionCommand{ProjectID: projectID, ActorUserID: rlsUserC})
		if err == nil {
			id = out.Revision.ID
		}
		return err
	})
	return id, err
}

func (fx *quoteCatalogFixture) mustQuote(t *testing.T, projectID string) string {
	t.Helper()
	id, err := fx.quote(projectID)
	if err != nil {
		t.Fatalf("quote: %v", err)
	}
	return id
}

func (fx *quoteCatalogFixture) revisions(t *testing.T, organizationID, projectID string) []domain.QuoteRevisionDetail {
	t.Helper()
	var out []domain.QuoteRevisionDetail
	var err error
	fx.in(t, organizationID, func(ctx context.Context) { out, err = fx.store.ListQuoteRevisionsByProject(ctx, projectID) })
	if err != nil {
		t.Fatal(err)
	}
	return out
}

// written is everything the database keeps of the catalog of a quote.
func (fx *quoteCatalogFixture) written(t *testing.T, revisionID string) string {
	t.Helper()
	var out string
	if err := fx.admin.QueryRow(fx.ctx, `SELECT (SELECT row_to_json(c)::text FROM quote_revision_catalogs c WHERE quote_revision_id=$1)
		|| (SELECT string_agg(row_to_json(i)::text, '|' ORDER BY furniture_instance_id) FROM quote_revision_catalog_items i WHERE quote_revision_id=$1)`, revisionID).Scan(&out); err != nil {
		t.Fatal(err)
	}
	return out
}

// reasons counts the units of a quote by why they are not a product.
func reasons(catalog *domain.QuoteCatalog) map[domain.QuoteCatalogReason]int {
	out := map[domain.QuoteCatalogReason]int{}
	for _, unit := range catalog.Units {
		out[unit.Reason]++
	}
	return out
}

func (fx *quoteCatalogFixture) changeStatus(t *testing.T, revisionID, status string) {
	t.Helper()
	fx.in(t, rlsOrgC, func(ctx context.Context) {
		if _, err := fx.store.UpdateQuoteRevisionStatus(ctx, storage.UpdateQuoteRevisionStatusCommand{QuoteRevisionID: revisionID, Status: status}); err != nil {
			t.Errorf("%s: %v", status, err)
		}
	})
}

func TestStoreQuoteKeepsTheCatalogItWasMadeWith(t *testing.T) {
	fx := newQuoteCatalogFixture(t)
	if err := fx.decide(rlsOrgC, link(fx.copies(t)["BJ-60"])); err != nil {
		t.Fatal(err)
	}
	fx.exec(t, `UPDATE modules SET structure_id=(SELECT id FROM structures WHERE organization_id=$1) WHERE organization_id=$1 AND code='BJ-80'`, rlsOrgC)
	fx.exec(t, `INSERT INTO module_presets (module_id, name, width_mm, height_mm, depth_mm, organization_id) SELECT id, '60', 800, 720, 560, $1 FROM modules WHERE organization_id=$1 AND code='BJ-80'`, rlsOrgC)
	projectID := fx.project(t, 1, rlsOrgA, "BJ-60", "BJ-60", "BJ-80")
	quoteID := fx.mustQuote(t, projectID)
	catalog := fx.revisions(t, rlsOrgC, projectID)[0].Catalog
	if catalog == nil || catalog.PublicationID != fx.published.ID || catalog.CatalogVersion != 1 || catalog.SubscriptionID != fx.subscription.ID ||
		catalog.RelationshipID != fx.subscription.Relationship.ID || catalog.FactoryOrganizationID != rlsOrgA || catalog.Complete() || len(catalog.Units) != 3 {
		t.Fatalf("catalog = %+v", catalog)
	}
	if got := reasons(catalog); got[""] != 2 || got[domain.QuoteCatalogNotLinked] != 1 {
		t.Fatalf("units = %+v", catalog.Units)
	}
	var published *domain.CatalogPublicationContent
	readFirst := func() {
		var err error
		fx.in(t, rlsOrgC, func(ctx context.Context) {
			published, err = fx.store.GetStoreCatalogContent(ctx, catalog.PublicationID)
		})
		if err != nil {
			t.Fatalf("the version of the quote: %v", err)
		}
	}
	readFirst()
	checksum := ""
	for _, item := range published.Items {
		if item.Product.ProductID == publicationModule {
			checksum = item.Checksum
		}
	}
	for _, unit := range catalog.Units {
		if unit.Reason == "" && (unit.ProductID != publicationModule || unit.Checksum != checksum || checksum == "" || unit.SourceVersion < 1 ||
			!slices.Equal(unit.Options, []domain.QuoteCatalogOption{{Role: "CUERPO", OptionID: publicationBoard}})) {
			t.Fatalf("unit = %+v", unit)
		}
	}
	// The factory reads the same, with the ids of its own catalog.
	if theirs := fx.revisions(t, rlsOrgA, projectID)[0].Catalog; theirs == nil || theirs.PublicationID != fx.published.ID || len(theirs.Units) != 3 {
		t.Fatalf("the factory reads %+v", theirs)
	}

	// The factory changes the product, publishes, retires what was quoted, and
	// the store moves on. The sent quote still is what it was.
	fx.changeStatus(t, quoteID, "published")
	before := fx.written(t, quoteID)
	fx.exec(t, `UPDATE modules SET width_mm=610, version=version+1 WHERE id=$1`, publicationModule)
	second := fx.publish(t, publicationModule)
	cmd := fx.command(fx.published)
	if _, err := fx.catalog.Retire(fx.ctx, cmd); err != nil {
		t.Fatalf("retire: %v", err)
	}
	update := fx.by(rlsOrgC, fx.subscription, second.ID)
	if _, err := fx.subscriptions.ApplyUpdate(fx.ctx, update); err != nil {
		t.Fatalf("apply: %v", err)
	}
	if err := fx.decide(rlsOrgC, domain.StoreCatalogCopyDecision{ModuleID: fx.copies(t)["BJ-60"].ModuleID, Decision: domain.CatalogCopyPending, Version: 1}); err == nil {
		t.Fatal("decided over the old version")
	}
	fx.changeStatus(t, quoteID, "accepted")
	if after := fx.written(t, quoteID); after != before {
		t.Fatalf("the quote moved:\n%s\n%s", before, after)
	}
	readFirst()
	for _, item := range published.Items {
		if item.Product.ProductID == publicationModule && (item.Checksum != checksum || item.Product.WidthMm != 600) {
			t.Fatalf("the first version changed: %+v", item)
		}
	}

	// The next revision is of the version in use, and says that the copy is no
	// longer the product.
	fx.exec(t, `UPDATE material_boards SET board_price=board_price*2 WHERE organization_id=$1`, rlsOrgC)
	var refreshed *storage.PriceRefreshQuoteResult
	if err := fx.store.WithinTenantTx(fx.ctx, storage.TenantActor{UserID: rlsUserC, OrganizationID: rlsOrgC}, func(ctx context.Context) error {
		var err error
		refreshed, err = fx.store.PriceRefreshQuoteRevision(ctx, storage.PriceRefreshQuoteCommand{ProjectID: projectID, BaseQuoteRevisionID: quoteID, ActorUserID: rlsUserC})
		return err
	}); err != nil {
		t.Fatalf("next revision: %v", err)
	}
	all := fx.revisions(t, rlsOrgC, projectID)
	next := all[1].Catalog
	if all[1].ID != refreshed.Revision.ID || next.PublicationID != second.ID || next.CatalogVersion != 2 || reasons(next)[domain.QuoteCatalogCopyChanged] != 2 ||
		all[0].Catalog.CatalogVersion != 1 {
		t.Fatalf("next = %+v", next)
	}
}

func TestStoreQuoteSaysWhyAUnitIsNotAProduct(t *testing.T) {
	fx := newQuoteCatalogFixture(t)
	copies := fx.copies(t)
	one, two := copies["BJ-60"], copies["BJ-80"]
	if err := fx.decide(rlsOrgC, link(one), domain.StoreCatalogCopyDecision{ModuleID: two.ModuleID, Decision: domain.CatalogCopyOwn}); err != nil {
		t.Fatal(err)
	}
	number := 0
	expect := func(name, code string, want domain.QuoteCatalogReason) {
		t.Helper()
		number++
		projectID := fx.project(t, number, rlsOrgA, code)
		fx.mustQuote(t, projectID)
		got := fx.revisions(t, rlsOrgC, projectID)[0].Catalog
		if got == nil || len(got.Units) != 1 || got.Units[0].Reason != want || (want == "") != (got.Units[0].ProductID != "") || got.Complete() != (want == "") {
			t.Errorf("%s = %+v want %q", name, got, want)
		}
	}
	expect("the product", "BJ-60", "")
	expect("its own", "BJ-80", domain.QuoteCatalogOwnProduct)
	fx.exec(t, `UPDATE components SET width_mm=500 WHERE organization_id=$1`, rlsOrgC)
	expect("built in another way", "BJ-60", domain.QuoteCatalogCopyChanged)
	fx.exec(t, `UPDATE components SET width_mm=560 WHERE organization_id=$1`, rlsOrgC)

	// A board that only the store offers.
	fx.exec(t, `WITH board AS (INSERT INTO material_boards (code, name, width_mm, length_mm, thickness_mm, board_price, organization_id) VALUES ('OTRO', 'Otro', 1830, 2440, 18, 1, $1) RETURNING id)
		INSERT INTO option_group_members (option_group_id, entity_id, organization_id) SELECT g.id, board.id, $1 FROM option_groups g, board WHERE g.organization_id=$1 AND g.code='CUERPO'`, rlsOrgC)
	expect("a published board", "BJ-60", "")
	projectID := fx.project(t, 50, rlsOrgA, "BJ-60")
	fx.exec(t, `UPDATE project_item_choices SET choice_entity_id=(SELECT id FROM material_boards WHERE organization_id=$2 AND code='OTRO')
		WHERE project_item_id IN (SELECT id FROM project_items WHERE project_id=$1)`, projectID, rlsOrgC)
	fx.mustQuote(t, projectID)
	if got := fx.revisions(t, rlsOrgC, projectID)[0].Catalog; got.Units[0].Reason != domain.QuoteCatalogOptionNotPublished {
		t.Errorf("a board of the store = %+v", got)
	}

	// What the store manufactures by itself has no factory.
	own := fx.project(t, 51, rlsOrgC, "BJ-60")
	fx.mustQuote(t, own)
	if got := fx.revisions(t, rlsOrgC, own)[0].Catalog; got != nil {
		t.Errorf("own work = %+v", got)
	}
	// The next version leaves the product out.
	second := fx.publish(t, publicationSecond)
	subscription, err := fx.subscriptions.ApplyUpdate(fx.ctx, fx.by(rlsOrgC, fx.subscription, second.ID))
	if err != nil {
		t.Fatal(err)
	}
	expect("no longer published", "BJ-60", domain.QuoteCatalogProductNotPublished)
	end := fx.by(rlsOrgC, subscription, "")
	if _, err := fx.subscriptions.End(fx.ctx, end); err != nil {
		t.Fatal(err)
	}
	after := fx.project(t, 52, rlsOrgA, "BJ-60")
	fx.mustQuote(t, after)
	if got := fx.revisions(t, rlsOrgC, after)[0].Catalog; got != nil {
		t.Errorf("without a subscription = %+v", got)
	}
}

// The rules hold for statements written by hand under the application's role.
func TestStoreQuoteCatalogDirectSQL(t *testing.T) {
	fx := newQuoteCatalogFixture(t)
	copies := fx.copies(t)
	if err := fx.decide(rlsOrgC, link(copies["BJ-60"])); err != nil {
		t.Fatal(err)
	}
	projectID := fx.project(t, 1, rlsOrgA, "BJ-60")
	fx.mustQuote(t, projectID)
	late := fx.project(t, 2, rlsOrgC, "BJ-60")
	lateID := fx.mustQuote(t, late)
	fx.exec(t, `ALTER TABLE projects DISABLE TRIGGER USER`)
	fx.exec(t, `UPDATE projects SET manufacturing_organization_id=$2 WHERE id=$1`, late, rlsOrgA)
	fx.exec(t, `ALTER TABLE projects ENABLE TRIGGER USER`)
	header := `INSERT INTO quote_revision_catalogs (quote_revision_id, project_id, organization_id, factory_organization_id, relationship_id, subscription_id, publication_id)
		VALUES ('` + lateID + `', '` + late + `', '` + rlsOrgC + `', '` + rlsOrgA + `', '` + fx.subscription.Relationship.ID + `', '` + fx.subscription.ID + `', '` + fx.published.ID + `')`
	for name, tc := range map[string]struct{ organization, user, sql, code string }{
		"a version for an older quote": {rlsOrgC, rlsUserC, header, "23514"},
		"the factory writes it":        {rlsOrgA, rlsUserA, header, "42501"},
		"choose the number":            {rlsOrgC, rlsUserC, `INSERT INTO quote_revision_catalogs (catalog_version) VALUES (9)`, "42501"},
		"move the version":             {rlsOrgC, rlsUserC, `UPDATE quote_revision_catalogs SET publication_id=publication_id`, "42501"},
		"change a unit":                {rlsOrgC, rlsUserC, `UPDATE quote_revision_catalog_items SET unpinned_reason=unpinned_reason`, "42501"},
		"delete the version":           {rlsOrgC, rlsUserC, `DELETE FROM quote_revision_catalogs`, "42501"},
		"delete a unit":                {rlsOrgC, rlsUserC, `DELETE FROM quote_revision_catalog_items`, "42501"},
	} {
		withRLSActor(t, fx.app, tc.organization, tc.user, func(tx pgx.Tx) {
			_, err := tx.Exec(fx.ctx, tc.sql)
			var pgErr *pgconn.PgError
			if !errors.As(err, &pgErr) || pgErr.Code != tc.code {
				t.Errorf("%s = %v want %s", name, err, tc.code)
			}
		})
	}
	for _, sql := range []string{`UPDATE quote_revision_catalogs SET catalog_version=9`, `UPDATE quote_revision_catalog_items SET options='[]'`, `DELETE FROM quote_revision_catalogs`} {
		if _, err := fx.admin.Exec(fx.ctx, sql); err == nil || !strings.Contains(err.Error(), "immutable") {
			t.Errorf("%s as the owner: %v", sql, err)
		}
	}
	for organization, want := range map[string]int{rlsOrgA: 2, rlsOrgB: 0, rlsOrgC: 2} {
		withRLSActor(t, fx.app, organization, map[string]string{rlsOrgA: rlsUserA, rlsOrgB: rlsUserB, rlsOrgC: rlsUserC}[organization], func(tx pgx.Tx) {
			var visible int
			if err := tx.QueryRow(fx.ctx, `SELECT (SELECT count(*) FROM quote_revision_catalogs) + (SELECT count(*) FROM quote_revision_catalog_items)`).Scan(&visible); err != nil || visible != want {
				t.Errorf("%s sees %d want %d, err=%v", organization, visible, want, err)
			}
		})
	}
	// It leaves with the whole project, and only so.
	fx.exec(t, `INSERT INTO memberships (id, user_id, organization_id, roles, status) SELECT '54000000-0000-0000-0000-0000000000d1', $1, $2, '{admin}', 'active'
		WHERE NOT EXISTS (SELECT 1 FROM memberships WHERE user_id=$1 AND organization_id=$2)`, rlsUserC, rlsOrgC)
	var membership string
	if err := fx.admin.QueryRow(fx.ctx, `SELECT id FROM memberships WHERE user_id=$1 AND organization_id=$2`, rlsUserC, rlsOrgC).Scan(&membership); err != nil {
		t.Fatal(err)
	}
	if err := fx.store.WithinTenantTx(fx.ctx, storage.TenantActor{UserID: rlsUserC, OrganizationID: rlsOrgC, MembershipID: membership}, func(ctx context.Context) error {
		return fx.store.DeleteProject(ctx, projectID)
	}); err != nil {
		t.Fatalf("delete the project: %v", err)
	}
	var left int
	if err := fx.admin.QueryRow(fx.ctx, `SELECT (SELECT count(*) FROM quote_revision_catalogs) + (SELECT count(*) FROM quote_revision_catalog_items)`).Scan(&left); err != nil || left != 0 {
		t.Fatalf("left %d, err=%v", left, err)
	}
}

func TestStoreQuoteCatalogConcurrencyAndRollback(t *testing.T) {
	fx := newQuoteCatalogFixture(t)
	if err := fx.decide(rlsOrgC, link(fx.copies(t)["BJ-60"])); err != nil {
		t.Fatal(err)
	}
	second := fx.publish(t, publicationModule)
	// Quotes while the store moves to another version: each one is whole, of
	// one version or of the other.
	const quotes = 4
	projects := make([]string, quotes)
	for i := range projects {
		projects[i] = fx.project(t, i+1, rlsOrgA, "BJ-60")
	}
	var wg sync.WaitGroup
	errs := make([]error, quotes+1)
	for i, id := range projects {
		wg.Add(1)
		go func() { defer wg.Done(); _, errs[i] = fx.quote(id) }()
	}
	wg.Add(1)
	go func() {
		defer wg.Done()
		_, errs[quotes] = fx.subscriptions.ApplyUpdate(fx.ctx, fx.by(rlsOrgC, fx.subscription, second.ID))
	}()
	wg.Wait()
	for i, err := range errs {
		if err != nil {
			t.Errorf("race %d: %v", i, err)
		}
	}
	for _, id := range projects {
		catalog := fx.revisions(t, rlsOrgC, id)[0].Catalog
		if catalog == nil || !catalog.Complete() || (catalog.PublicationID == second.ID) != (catalog.CatalogVersion == 2) {
			t.Errorf("a mixed quote: %+v", catalog)
		}
	}

	// Without the catalog there is no quote either.
	fx.exec(t, `CREATE FUNCTION refuse_quote_catalog() RETURNS TRIGGER LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'no catalog'; END $$`)
	fx.exec(t, `CREATE TRIGGER refuse_quote_catalog BEFORE INSERT ON quote_revision_catalog_items FOR EACH ROW EXECUTE FUNCTION refuse_quote_catalog()`)
	last := fx.project(t, 9, rlsOrgA, "BJ-60")
	if _, err := fx.quote(last); err == nil {
		t.Fatal("quoted without the catalog")
	}
	if got := fx.revisions(t, rlsOrgC, last); len(got) != 0 {
		t.Fatalf("half a quote: %+v", got)
	}
	raw, err := os.ReadFile("../../db/migration/000223_quote_revision_catalogs.down.sql")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := fx.admin.Exec(fx.ctx, string(raw)); err == nil || !strings.Contains(err.Error(), "cannot roll back 000223") {
		t.Fatalf("rolled back over facts: %v", err)
	}
}

func TestQuoteRevisionCatalogsMigration(t *testing.T) {
	pool := multiOrgFreshMigrationDB(t)
	identityApplyThrough(t, pool, 222)
	up, down := "000223_quote_revision_catalogs.up.sql", "000223_quote_revision_catalogs.down.sql"
	applyMigrationFile(t, pool, up)
	applyMigrationFile(t, pool, down)
	var left int
	if err := pool.QueryRow(context.Background(), `SELECT (SELECT count(*) FROM pg_class WHERE relname LIKE 'quote_revision_catalog%')
		+ (SELECT count(*) FROM pg_proc WHERE proname LIKE '%quote_revision_catalog%')
		+ (SELECT count(*) FROM rls_policy_inventory WHERE table_name LIKE 'quote_revision_catalog%')`).Scan(&left); err != nil || left != 0 {
		t.Fatalf("the way back left %d objects, err=%v", left, err)
	}
	applyMigrationFile(t, pool, up)
}
