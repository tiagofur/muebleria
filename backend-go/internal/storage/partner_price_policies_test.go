package storage_test

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"github.com/tiagofur/muebles-backend/internal/application"
	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/storage"
)

// Precios de compra de cada tienda (#455) con PostgreSQL real y el rol de la aplicación.

type partnerPriceFixture struct {
	*priceBookFixture
	partner      *application.PartnerPriceService
	catalogs     *subscriptionFixture
	relationship *domain.OrganizationRelationship
	book         *domain.FactoryPriceBook
	subscription *domain.StoreCatalogSubscription
}

// The store B uses the catalog of the factory A. The list says 230 for the
// first product and 555 for the second; both cost 130.
func newPartnerPriceFixture(t *testing.T) *partnerPriceFixture {
	t.Helper()
	fx := &partnerPriceFixture{priceBookFixture: newPriceBookFixture(t)}
	fx.partner = application.NewPartnerPriceService(fx.store)
	fx.book = fx.activatePrices(t, fx.terms())
	fx.relationship = fx.activate(t)
	fx.catalogs = &subscriptionFixture{publicationFixture: fx.publicationFixture, subscriptions: application.NewCatalogSubscriptionService(fx.store), relationship: fx.relationship}
	fx.catalogs.allow(t, "catalog:consume,catalog:receive_updates")
	fx.subscription = fx.catalogs.subscribe(t, fx.published.ID)
	return fx
}

func (fx *partnerPriceFixture) give(version int64, terms domain.PartnerPriceTerms) application.PartnerPriceCommand {
	return application.PartnerPriceCommand{RelationshipActor: fx.actor(rlsOrgA), RelationshipID: fx.relationship.ID, ExpectedVersion: version, Terms: terms}
}

func (fx *partnerPriceFixture) assign(t *testing.T, version int64, terms domain.PartnerPriceTerms) *domain.PartnerPricePolicy {
	t.Helper()
	out, err := fx.partner.Assign(fx.ctx, fx.give(version, terms))
	if err != nil {
		t.Fatalf("assign: %v", err)
	}
	return out
}

// paid is what an organization reads as a store: "version currency price…".
func (fx *partnerPriceFixture) paid(t *testing.T, organizationID string, manager bool) string {
	t.Helper()
	out := []string{}
	fx.in(t, organizationID, func(ctx context.Context) {
		lists, err := fx.partner.StorePrices(ctx, manager)
		if err != nil {
			t.Fatalf("store prices: %v", err)
		}
		for _, list := range lists {
			out = append(out, fmt.Sprintf("v%d %s", list.Version, list.Currency))
			for _, price := range list.Prices {
				out = append(out, fmt.Sprintf("%s=%v", price.Code, price.Price))
			}
		}
	})
	return strings.Join(out, " ")
}

func (fx *partnerPriceFixture) states(t *testing.T) string {
	t.Helper()
	out := []string{}
	fx.in(t, rlsOrgA, func(ctx context.Context) {
		page, err := fx.partner.List(ctx, storage.PartnerPricePolicyQuery{RelationshipID: fx.relationship.ID, Limit: 10})
		if err != nil {
			t.Fatal(err)
		}
		for _, item := range page.Items {
			out = append(out, fmt.Sprintf("%d:%s", item.Version, item.State))
		}
	})
	return strings.Join(out, " ")
}

func (fx *partnerPriceFixture) wantPaid(t *testing.T, moment, want string) {
	t.Helper()
	if got := fx.paid(t, rlsOrgB, true); got != want {
		t.Fatalf("%s: the store pays %q want %q", moment, got, want)
	}
}

func TestPartnerPricesLifecycle(t *testing.T) {
	fx := newPartnerPriceFixture(t)
	fx.wantPaid(t, "before", "")
	terms := domain.PartnerPriceTerms{PriceBookID: fx.book.ID, DiscountPercent: 50, MinimumMarkupPercent: pesos(10), PaymentTerms: "30 días"}
	preview, err := fx.partner.Preview(fx.ctx, fx.give(0, terms))
	if err != nil || len(preview.Examples) != 2 || preview.Examples[0].StorePrice != 143 || !preview.Examples[0].Raised || preview.Examples[1].StorePrice != 277.5 || preview.Examples[1].Raised {
		t.Fatalf("preview = %+v %v", preview, err)
	}
	fx.wantPaid(t, "after a preview", "")
	first := fx.assign(t, 0, terms)
	if first.Version != 1 || first.State != domain.PartnerPriceInForce || first.PriceBookVersion != 1 || first.ProductCount != 2 || first.Relationship.ID != fx.relationship.ID {
		t.Fatalf("first = %+v", first)
	}
	fx.wantPaid(t, "first", "v1 MXN BJ-60=143 BJ-80=277.5")
	if got := fx.paid(t, rlsOrgB, false); got != "" {
		t.Fatalf("a seller sees %q", got)
	}
	fx.in(t, rlsOrgB, func(ctx context.Context) {
		if _, err := fx.partner.StorePriceList(ctx, fx.relationship.ID, false); !errors.Is(err, application.ErrStorePricesNotForSellers) {
			t.Errorf("a seller opens the prices: %v", err)
		}
		if list, err := fx.partner.StorePriceList(ctx, fx.relationship.ID, true); err != nil || list.PaymentTerms != "30 días" || list.ValidTo != nil {
			t.Errorf("list = %+v %v", list, err)
		}
	})

	// A change for later rules nothing yet; a newer decision replaces it.
	later := time.Now().Add(48 * time.Hour)
	fx.assign(t, 1, domain.PartnerPriceTerms{PriceBookID: fx.book.ID, DiscountPercent: 20, EffectiveFrom: &later})
	if got := fx.states(t); got != "2:scheduled 1:in_force" {
		t.Fatalf("states = %s", got)
	}
	fx.wantPaid(t, "with a later change", "v1 MXN BJ-60=143 BJ-80=277.5")
	if _, err := fx.partner.Assign(fx.ctx, fx.give(1, terms)); !errors.Is(err, storage.ErrVersionConflict) {
		t.Fatalf("an old view changed the prices: %v", err)
	}
	fx.assign(t, 2, domain.PartnerPriceTerms{PriceBookID: fx.book.ID, DiscountPercent: 10, VisibleToSellers: true})
	if got := fx.states(t); got != "3:in_force 2:replaced 1:replaced" {
		t.Fatalf("states = %s", got)
	}
	fx.wantPaid(t, "third", "v3 MXN BJ-60=207 BJ-80=499.5")
	if got := fx.paid(t, rlsOrgB, false); got != "v3 MXN BJ-60=207 BJ-80=499.5" {
		t.Fatalf("a seller sees %q", got)
	}

	// The factory changes a product: its price waits, the other one stays.
	fx.exec(t, `UPDATE board_parts SET quantity=2 WHERE module_id=$1`, publicationModule)
	changed := fx.publish(t, publicationModule, publicationSecond)
	fx.wantPaid(t, "before the store moves", "v3 MXN BJ-60=207 BJ-80=499.5")
	if _, err := fx.catalogs.subscriptions.ApplyUpdate(fx.ctx, fx.catalogs.by(rlsOrgB, fx.subscription, changed.ID)); err != nil {
		t.Fatal(err)
	}
	fx.wantPaid(t, "after the store moves", "v3 MXN BJ-80=499.5")
	next := fx.terms()
	next.PublicationID = changed.ID
	second := fx.activatePrices(t, next)
	fx.assign(t, 3, domain.PartnerPriceTerms{PriceBookID: second.ID})
	fx.wantPaid(t, "with the new list", "v4 MXN BJ-60=430 BJ-80=555")

	// Without an active list or relationship there is no price to quote with.
	if _, err := fx.prices.Retire(fx.ctx, fx.order(second, domain.FactoryPriceTerms{})); err != nil {
		t.Fatal(err)
	}
	fx.wantPaid(t, "with a retired list", "")
	if _, err := fx.partner.Assign(fx.ctx, fx.give(4, domain.PartnerPriceTerms{PriceBookID: second.ID})); !errors.Is(err, storage.ErrPartnerPriceBookUnavailable) {
		t.Fatalf("assigned a retired list: %v", err)
	}
	fx.assign(t, 4, domain.PartnerPriceTerms{PriceBookID: fx.book.ID})
	fx.wantPaid(t, "back to the first list", "v5 MXN BJ-80=555")
	if _, err := fx.service.SuspendRelationship(fx.ctx, fx.catalogs.latest(rlsOrgA)); err != nil {
		t.Fatal(err)
	}
	fx.wantPaid(t, "suspended", "")
	if _, err := fx.partner.Assign(fx.ctx, fx.give(5, domain.PartnerPriceTerms{PriceBookID: fx.book.ID})); !errors.Is(err, application.ErrRelationshipNotActive) {
		t.Fatalf("assigned to a suspended store: %v", err)
	}
	if out := fx.assign(t, 5, domain.PartnerPriceTerms{}); out.PriceBookID != "" || out.State != domain.PartnerPriceInForce || out.ProductCount != 0 {
		t.Fatalf("withdrawn = %+v", out)
	}

	// Both workshops keep the events, and neither copy has a private term.
	var events int
	var details string
	if err := fx.admin.QueryRow(fx.ctx, `SELECT count(*), string_agg(details::text, ' ') FROM security_audit_events
		WHERE event_type LIKE 'relationship_prices_%' AND organization_id = $1`, rlsOrgB).Scan(&events, &details); err != nil || events != 6 {
		t.Fatalf("the store keeps %d events: %v", events, err)
	}
	for _, private := range []string{"discount", "minimum", "markup", "factor", "Distribuidores", fx.book.ID} {
		if strings.Contains(details, private) {
			t.Errorf("the store learns %s: %s", private, details)
		}
	}
}

func TestPartnerPricesBelongToTheirParties(t *testing.T) {
	fx := newPartnerPriceFixture(t)
	fx.assign(t, 0, domain.PartnerPriceTerms{PriceBookID: fx.book.ID, DiscountPercent: 5})
	if got := fx.paid(t, rlsOrgC, true); got != "" {
		t.Fatalf("a stranger pays %q", got)
	}
	for organization, want := range map[string]error{rlsOrgB: application.ErrPartnerPricesNotOfFactory, rlsOrgC: storage.ErrRelationshipNotFound} {
		cmd := fx.give(1, domain.PartnerPriceTerms{PriceBookID: fx.book.ID, DiscountPercent: 90})
		cmd.RelationshipActor = fx.actor(organization)
		if _, err := fx.partner.Assign(fx.ctx, cmd); !errors.Is(err, want) {
			t.Errorf("%s changed the prices: %v", organization, err)
		}
		if out, err := fx.partner.Preview(fx.ctx, cmd); out != nil || !errors.Is(err, want) {
			t.Errorf("%s previewed the prices: %v", organization, err)
		}
		fx.in(t, organization, func(ctx context.Context) {
			if page, err := fx.partner.List(ctx, storage.PartnerPricePolicyQuery{Limit: 10}); err != nil || len(page.Items) != 0 {
				t.Errorf("%s reads the terms: %+v %v", organization, page, err)
			}
		})
	}
	// Everything the store may read of the database about its prices.
	withRLSActor(t, fx.app, rlsOrgB, rlsUserB, func(tx pgx.Tx) {
		var visible string
		if err := tx.QueryRow(fx.ctx, `SELECT string_agg(row_to_json(p)::text, '') FROM store_partner_prices() p`).Scan(&visible); err != nil {
			t.Fatal(err)
		}
		var row map[string]any
		if err := json.Unmarshal([]byte(visible), &row); err != nil {
			t.Fatal(err)
		}
		for key := range row {
			if !strings.Contains(" relationship_id policy_id version effective_from valid_to currency tax_included payment_terms visible_to_sellers prices ", " "+key+" ") {
				t.Errorf("the store reads %s", key)
			}
		}
		if strings.Contains(visible, "130") || !strings.Contains(visible, "218.5") {
			t.Errorf("the store reads %s", visible)
		}
	})
}

// The rules hold for statements written by hand under the application's role.
func TestPartnerPricesDirectSQL(t *testing.T) {
	fx := newPartnerPriceFixture(t)
	first := fx.assign(t, 0, domain.PartnerPriceTerms{PriceBookID: fx.book.ID})
	insert := func(factory, store string, version int, book, prices string) string {
		return fmt.Sprintf(`INSERT INTO partner_price_policies (factory_organization_id, store_organization_id, relationship_id, version, price_book_id, prices)
			VALUES ('%s', '%s', '%s', %d, %s, '%s')`, factory, store, fx.relationship.ID, version, book, prices)
	}
	book, price := "'"+fx.book.ID+"'", `[{"product_id":"`+publicationModule+`","price":1}]`
	for name, tc := range map[string]struct{ organization, user, sql, code string }{
		"edit":                 {rlsOrgA, rlsUserA, `UPDATE partner_price_policies SET discount_percent=9`, "42501"},
		"delete":               {rlsOrgA, rlsUserA, `DELETE FROM partner_price_policies`, "42501"},
		"repeat a version":     {rlsOrgA, rlsUserA, insert(rlsOrgA, rlsOrgB, 1, book, price), "23505"},
		"skip a version":       {rlsOrgA, rlsUserA, insert(rlsOrgA, rlsOrgB, 3, book, price), "23505"},
		"another store":        {rlsOrgA, rlsUserA, insert(rlsOrgA, rlsOrgC, 2, book, price), "42501"},
		"the store gives":      {rlsOrgB, rlsUserB, insert(rlsOrgA, rlsOrgB, 2, book, price), "42501"},
		"the store as factory": {rlsOrgB, rlsUserB, insert(rlsOrgB, rlsOrgA, 2, "NULL", "[]"), "42501"},
		"unknown list":         {rlsOrgA, rlsUserA, insert(rlsOrgA, rlsOrgB, 2, "'"+rlsOrgC+"'", price), "23514"},
		"a price twice":        {rlsOrgA, rlsUserA, insert(rlsOrgA, rlsOrgB, 2, book, `[{"product_id":"`+publicationModule+`","price":1},{"product_id":"`+publicationModule+`","price":2}]`), "23514"},
		"a price of zero":      {rlsOrgA, rlsUserA, insert(rlsOrgA, rlsOrgB, 2, book, `[{"product_id":"`+publicationModule+`","price":0}]`), "23514"},
		"unpublished product":  {rlsOrgA, rlsUserA, insert(rlsOrgA, rlsOrgB, 2, book, `[{"product_id":"`+rlsOrgC+`","price":1}]`), "23514"},
		"a cost with it":       {rlsOrgA, rlsUserA, insert(rlsOrgA, rlsOrgB, 2, book, `[{"product_id":"`+publicationModule+`","price":1,"cost":1}]`), "23514"},
		"a list with nothing":  {rlsOrgA, rlsUserA, insert(rlsOrgA, rlsOrgB, 2, book, `[]`), "23514"},
		"prices without list":  {rlsOrgA, rlsUserA, insert(rlsOrgA, rlsOrgB, 2, "NULL", price), "23514"},
	} {
		withRLSActor(t, fx.app, tc.organization, tc.user, func(tx pgx.Tx) {
			_, err := tx.Exec(fx.ctx, tc.sql)
			var pgErr *pgconn.PgError
			if !errors.As(err, &pgErr) || pgErr.Code != tc.code {
				t.Errorf("%s = %v want %s", name, err, tc.code)
			}
		})
	}
	withRLSActor(t, fx.app, rlsOrgA, rlsUserA, func(tx pgx.Tx) {
		// A date in the past starts now.
		var past bool
		if err := tx.QueryRow(fx.ctx, strings.Replace(strings.Replace(insert(rlsOrgA, rlsOrgB, 2, book, price), "prices)", "prices, effective_from)", 1),
			"]')", "]', NOW() - interval '1 year') RETURNING effective_from < NOW()", 1)).Scan(&past); err != nil || past {
			t.Errorf("a price for the past: %v %v", past, err)
		}
	})
	if first.Version != 1 || fx.states(t) != "1:in_force" {
		t.Fatalf("states = %s", fx.states(t))
	}
}

func TestPartnerPricesConcurrencyAndRollback(t *testing.T) {
	fx := newPartnerPriceFixture(t)
	cmd := fx.give(0, domain.PartnerPriceTerms{PriceBookID: fx.book.ID})
	fx.exec(t, `CREATE FUNCTION refuse_partner_audit() RETURNS TRIGGER LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'no audit'; END $$`)
	fx.exec(t, `CREATE TRIGGER refuse_partner_audit BEFORE INSERT ON security_audit_events FOR EACH ROW EXECUTE FUNCTION refuse_partner_audit()`)
	if _, err := fx.partner.Assign(fx.ctx, cmd); err == nil || fx.states(t) != "" {
		t.Fatalf("prices without evidence: %v %s", err, fx.states(t))
	}
	fx.exec(t, `DROP TRIGGER refuse_partner_audit ON security_audit_events`)
	var wg sync.WaitGroup
	results := make([]error, 6)
	for i := range results {
		wg.Add(1)
		go func() { defer wg.Done(); _, results[i] = fx.partner.Assign(fx.ctx, cmd) }()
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
	if won != 1 || fx.states(t) != "1:in_force" {
		t.Fatalf("won=%d states=%s", won, fx.states(t))
	}
}

func TestPartnerPricesMigration(t *testing.T) {
	pool := multiOrgFreshMigrationDB(t)
	ctx := context.Background()
	identityApplyThrough(t, pool, 225)
	up, down := "000226_partner_price_policies.up.sql", "000226_partner_price_policies.down.sql"
	applyMigrationFile(t, pool, up)
	applyMigrationFile(t, pool, down)
	var left int
	if err := pool.QueryRow(ctx, `SELECT (SELECT count(*) FROM pg_class WHERE relname LIKE 'partner_price%')
		+ (SELECT count(*) FROM pg_proc WHERE proname IN ('guard_partner_price_policy', 'store_partner_prices'))
		+ (SELECT count(*) FROM rls_policy_inventory WHERE table_name = 'partner_price_policies')`).Scan(&left); err != nil || left != 0 {
		t.Fatalf("the way back left %d objects, err=%v", left, err)
	}
	applyMigrationFile(t, pool, up)
	for _, sql := range []string{
		`INSERT INTO organizations (id, name, slug, type, status) VALUES ('a0000000-0000-0000-0000-000000000001', 'F', 'f', 'factory', 'provisioning'),
			('a0000000-0000-0000-0000-000000000002', 'T', 't', 'store', 'provisioning')`,
		`ALTER TABLE organization_relationships DISABLE TRIGGER USER`,
		`INSERT INTO organization_relationships (source_organization_id, target_organization_id, type, status, capabilities, origin)
			VALUES ('a0000000-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000002', 'sales_channel', 'draft', '{catalog:consume}', 'proposal')`,
		`INSERT INTO partner_price_policies (factory_organization_id, store_organization_id, relationship_id, version)
			SELECT source_organization_id, target_organization_id, id, 1 FROM organization_relationships`,
	} {
		if _, err := pool.Exec(ctx, sql); err != nil {
			t.Fatalf("%s: %v", sql, err)
		}
	}
	raw, err := os.ReadFile("../../db/migration/" + down)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, string(raw)); err == nil || !strings.Contains(err.Error(), "cannot roll back 000226") {
		t.Fatalf("rolled back over facts: %v", err)
	}
}
