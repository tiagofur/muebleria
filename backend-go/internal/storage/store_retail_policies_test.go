package storage_test

import (
	"context"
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

// Precios al público de la tienda (#455) con PostgreSQL real y el rol de la aplicación.

type retailFixture struct {
	*partnerPriceFixture
	retail *application.StoreRetailService
}

// The store B pays 230 for BJ-60 and 555 for BJ-80.
func newRetailFixture(t *testing.T) *retailFixture {
	t.Helper()
	fx := &retailFixture{partnerPriceFixture: newPartnerPriceFixture(t)}
	fx.retail = application.NewStoreRetailService(fx.store)
	fx.assign(t, 0, domain.PartnerPriceTerms{PriceBookID: fx.book.ID})
	return fx
}

func (fx *retailFixture) set(version int64, terms domain.StoreRetailTerms) application.StoreRetailCommand {
	return application.StoreRetailCommand{RelationshipActor: fx.actor(rlsOrgB), RelationshipID: fx.relationship.ID, ExpectedVersion: version, Terms: terms}
}

func (fx *retailFixture) change(t *testing.T, version int64, terms domain.StoreRetailTerms) *domain.StoreRetailPolicy {
	t.Helper()
	out, err := fx.retail.Change(fx.ctx, fx.set(version, terms))
	if err != nil {
		t.Fatalf("change: %v", err)
	}
	return out
}

func (fx *retailFixture) charges(t *testing.T, moment string, manager bool, want string) {
	t.Helper()
	var got string
	fx.in(t, rlsOrgB, func(ctx context.Context) {
		list, err := fx.retail.Prices(ctx, rlsOrgB, fx.relationship.ID, manager)
		if err != nil {
			got = err.Error()
			return
		}
		out := []string{fmt.Sprintf("v%d", list.Policy.Version)}
		for _, line := range list.Products {
			if line.Retail.Gap != "" {
				out = append(out, line.Code+":"+string(line.Retail.Gap))
			} else {
				out = append(out, fmt.Sprintf("%s=%v", line.Code, line.Retail.Price))
			}
		}
		got = strings.Join(out, " ")
	})
	if got != want {
		t.Fatalf("%s: the store charges %q want %q", moment, got, want)
	}
}

func (fx *retailFixture) retailStates(t *testing.T) string {
	t.Helper()
	out := []string{}
	fx.in(t, rlsOrgB, func(ctx context.Context) {
		page, err := fx.retail.List(ctx, rlsOrgB, fx.relationship.ID, storage.StoreRetailPolicyQuery{Limit: 10})
		if err != nil {
			t.Fatal(err)
		}
		for _, item := range page.Items {
			out = append(out, fmt.Sprintf("%d:%s", item.Version, item.State))
		}
	})
	return strings.Join(out, " ")
}

func (fx *retailFixture) present(t *testing.T, version int64, overlay domain.StoreCatalogOverlay) {
	t.Helper()
	if _, err := fx.catalogs.subscriptions.SetProduct(fx.ctx, application.StoreCatalogProductCommand{RelationshipActor: fx.actor(rlsOrgB),
		SubscriptionID: fx.subscription.ID, ExpectedVersion: version, Overlay: overlay}); err != nil {
		t.Fatal(err)
	}
}

func TestStoreRetailLifecycle(t *testing.T) {
	fx := newRetailFixture(t)
	fx.charges(t, "before", true, application.ErrStoreRetailNotDefined.Error())
	terms := domain.StoreRetailTerms{Currency: "MXN", MarkupPercent: 50, Rounding: 10, Products: []domain.StoreRetailMarkup{{ProductID: publicationSecond, MarkupPercent: 20}}}
	preview, err := fx.retail.Preview(fx.ctx, fx.set(0, terms))
	if err != nil || len(preview) != 2 || *preview[0].Purchase != 230 || preview[0].Retail.Price != 350 || *preview[0].Retail.Gain != 120 || preview[1].Retail.Price != 670 {
		t.Fatalf("preview = %+v %v", preview, err)
	}
	fx.charges(t, "after a preview", true, application.ErrStoreRetailNotDefined.Error())
	if first := fx.change(t, 0, terms); first.Version != 1 || first.State != domain.PartnerPriceInForce || len(first.Products) != 1 || first.Rounding != 10 {
		t.Fatalf("first = %+v", first)
	}
	fx.charges(t, "first", false, "v1 BJ-60=350 BJ-80=670")

	// The price the store wrote for a product wins; what it hides, sellers do not see.
	fx.present(t, 0, domain.StoreCatalogOverlay{ProductID: publicationModule, RetailPrice: pesos(399.9), RetailCurrency: "MXN"})
	fx.present(t, 0, domain.StoreCatalogOverlay{ProductID: publicationSecond, Hidden: true})
	fx.charges(t, "fixed, for a seller", false, "v1 BJ-60=399.9")
	fx.charges(t, "fixed, for a manager", true, "v1 BJ-60=399.9 BJ-80=670")
	fx.present(t, 1, domain.StoreCatalogOverlay{ProductID: publicationModule, RetailPrice: pesos(20), RetailCurrency: "USD"})
	fx.charges(t, "in dollars", false, "v1 BJ-60:other_currency")
	fx.present(t, 2, domain.StoreCatalogOverlay{ProductID: publicationModule})

	later := time.Now().Add(48 * time.Hour)
	next := terms
	next.MarkupPercent, next.EffectiveFrom = 100, &later
	fx.change(t, 1, next)
	fx.charges(t, "with a later change", true, "v1 BJ-60=350 BJ-80=670")
	if got := fx.retailStates(t); got != "2:scheduled 1:in_force" {
		t.Fatalf("states = %s", got)
	}
	if _, err := fx.retail.Change(fx.ctx, fx.set(1, terms)); !errors.Is(err, storage.ErrVersionConflict) {
		t.Fatalf("an old view changed the prices: %v", err)
	}
	terms.Promotions = []domain.StorePromotion{{Name: "Verano", DiscountPercent: 10, StartsAt: time.Now().Add(-time.Hour), EndsAt: later, ProductIDs: []string{publicationModule}}}
	fx.change(t, 2, terms)
	fx.charges(t, "promotion", true, "v3 BJ-60=315 BJ-80=670")
	if got := fx.retailStates(t); got != "3:in_force 2:replaced 1:replaced" {
		t.Fatalf("states = %s", got)
	}

	// The factory raises what the store pays: the store charges from there.
	fx.assign(t, 1, domain.PartnerPriceTerms{PriceBookID: fx.book.ID, DiscountPercent: 50})
	fx.charges(t, "cheaper purchase", true, "v3 BJ-60=162 BJ-80=340")
	fx.assign(t, 2, domain.PartnerPriceTerms{})
	fx.charges(t, "no purchase price", true, "v3 BJ-60:no_purchase_price BJ-80:no_purchase_price")

	if _, err := fx.service.SuspendRelationship(fx.ctx, fx.catalogs.latest(rlsOrgA)); err != nil {
		t.Fatal(err)
	}
	fx.charges(t, "suspended", true, application.ErrRelationshipNotActive.Error())
	if _, err := fx.retail.Change(fx.ctx, fx.set(3, terms)); !errors.Is(err, application.ErrRelationshipNotActive) {
		t.Fatalf("changed with a stopped relationship: %v", err)
	}
	if got := fx.retailStates(t); got != "3:in_force 2:replaced 1:replaced" {
		t.Fatalf("the history is lost: %s", got)
	}

	// Only the store keeps the event.
	var own, others int
	if err := fx.admin.QueryRow(fx.ctx, `SELECT count(*) FILTER (WHERE organization_id = $1), count(*) FILTER (WHERE organization_id IS DISTINCT FROM $1)
		FROM security_audit_events WHERE event_type = 'store_retail_prices_changed'`, rlsOrgB).Scan(&own, &others); err != nil || own != 3 || others != 0 {
		t.Fatalf("events = %d and %d, %v", own, others, err)
	}
}

func TestStoreRetailBelongsToTheStore(t *testing.T) {
	fx := newRetailFixture(t)
	terms := domain.StoreRetailTerms{Currency: "MXN", MarkupPercent: 50}
	fx.change(t, 0, terms)
	for organization, want := range map[string]error{rlsOrgA: application.ErrCatalogSubscriptionNotOfStore, rlsOrgC: storage.ErrCatalogSubscriptionNotFound} {
		cmd := fx.set(1, terms)
		cmd.RelationshipActor = fx.actor(organization)
		if _, err := fx.retail.Change(fx.ctx, cmd); !errors.Is(err, want) {
			t.Errorf("%s changed the prices: %v", organization, err)
		}
		fx.in(t, organization, func(ctx context.Context) {
			if out, err := fx.retail.Prices(ctx, organization, fx.relationship.ID, true); out != nil || !errors.Is(err, want) {
				t.Errorf("%s reads the prices: %v", organization, err)
			}
			if out, err := fx.retail.Preview(ctx, cmd); out != nil || !errors.Is(err, want) {
				t.Errorf("%s previews the prices: %v", organization, err)
			}
			if out, err := fx.retail.List(ctx, organization, fx.relationship.ID, storage.StoreRetailPolicyQuery{Limit: 10}); out != nil || err == nil {
				t.Errorf("%s reads the history: %v", organization, err)
			}
		})
	}
}

// The rules hold for statements written by hand under the application's role.
func TestStoreRetailDirectSQL(t *testing.T) {
	fx := newRetailFixture(t)
	fx.change(t, 0, domain.StoreRetailTerms{Currency: "MXN", MarkupPercent: 50})
	insert := func(store, factory string, version int, products, promotions string) string {
		return fmt.Sprintf(`INSERT INTO store_retail_policies (store_organization_id, factory_organization_id, version, currency, markup_percent, products, promotions)
			VALUES ('%s', '%s', %d, 'MXN', 10, '%s', '%s')`, store, factory, version, products, promotions)
	}
	own := func(id, markup string) string {
		return `{"product_id":"` + id + `","markup_percent":` + markup + `}`
	}
	promotion := func(discount, ends, ids string) string {
		return `[{"name":"x","discount_percent":` + discount + `,"starts_at":"2026-01-01T00:00:00Z","ends_at":"` + ends + `","product_ids":[` + ids + `]}]`
	}
	for name, tc := range map[string]struct{ organization, user, sql, code string }{
		"edit":                  {rlsOrgB, rlsUserB, `UPDATE store_retail_policies SET markup_percent=9`, "42501"},
		"delete":                {rlsOrgB, rlsUserB, `DELETE FROM store_retail_policies`, "42501"},
		"repeat a version":      {rlsOrgB, rlsUserB, insert(rlsOrgB, rlsOrgA, 1, "[]", "[]"), "23505"},
		"skip a version":        {rlsOrgB, rlsUserB, insert(rlsOrgB, rlsOrgA, 3, "[]", "[]"), "23505"},
		"the factory sets":      {rlsOrgA, rlsUserA, insert(rlsOrgB, rlsOrgA, 2, "[]", "[]"), "42501"},
		"without its catalog":   {rlsOrgB, rlsUserB, insert(rlsOrgB, rlsOrgC, 1, "[]", "[]"), "23514"},
		"unknown product":       {rlsOrgB, rlsUserB, insert(rlsOrgB, rlsOrgA, 2, "["+own(rlsOrgC, "1")+"]", "[]"), "23514"},
		"a product twice":       {rlsOrgB, rlsUserB, insert(rlsOrgB, rlsOrgA, 2, "["+own(publicationModule, "1")+","+own(publicationModule, "2")+"]", "[]"), "23514"},
		"a negative markup":     {rlsOrgB, rlsUserB, insert(rlsOrgB, rlsOrgA, 2, "["+own(publicationModule, "-1")+"]", "[]"), "23514"},
		"a gift":                {rlsOrgB, rlsUserB, insert(rlsOrgB, rlsOrgA, 2, "[]", promotion("100", "2027-01-01T00:00:00Z", "")), "23514"},
		"a promotion backwards": {rlsOrgB, rlsUserB, insert(rlsOrgB, rlsOrgA, 2, "[]", promotion("10", "2025-01-01T00:00:00Z", "")), "23514"},
		"a promotion of others": {rlsOrgB, rlsUserB, insert(rlsOrgB, rlsOrgA, 2, "[]", promotion("10", "2027-01-01T00:00:00Z", `"`+rlsOrgC+`"`)), "23514"},
	} {
		withRLSActor(t, fx.app, tc.organization, tc.user, func(tx pgx.Tx) {
			_, err := tx.Exec(fx.ctx, tc.sql)
			var pgErr *pgconn.PgError
			if !errors.As(err, &pgErr) || pgErr.Code != tc.code {
				t.Errorf("%s = %v want %s", name, err, tc.code)
			}
		})
	}
	for organization, tc := range map[string]struct {
		user string
		rows int
	}{rlsOrgA: {rlsUserA, 0}, rlsOrgB: {rlsUserB, 1}} {
		withRLSActor(t, fx.app, organization, tc.user, func(tx pgx.Tx) {
			var rows int
			if err := tx.QueryRow(fx.ctx, `SELECT count(*) FROM store_retail_policies`).Scan(&rows); err != nil || rows != tc.rows {
				t.Errorf("%s reads %d rows, %v", organization, rows, err)
			}
		})
	}
	withRLSActor(t, fx.app, rlsOrgB, rlsUserB, func(tx pgx.Tx) {
		var past bool
		if err := tx.QueryRow(fx.ctx, strings.Replace(strings.Replace(insert(rlsOrgB, rlsOrgA, 2, "[]", "[]"), "promotions)", "promotions, effective_from)", 1),
			"'[]', '[]')", "'[]', '[]', NOW() - interval '1 year') RETURNING effective_from < NOW()", 1)).Scan(&past); err != nil || past {
			t.Errorf("a price for the past: %v %v", past, err)
		}
	})
}

func TestStoreRetailConcurrencyAndRollback(t *testing.T) {
	fx := newRetailFixture(t)
	cmd := fx.set(0, domain.StoreRetailTerms{Currency: "MXN", MarkupPercent: 50})
	fx.exec(t, `CREATE FUNCTION refuse_retail_audit() RETURNS TRIGGER LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'no audit'; END $$`)
	fx.exec(t, `CREATE TRIGGER refuse_retail_audit BEFORE INSERT ON security_audit_events FOR EACH ROW EXECUTE FUNCTION refuse_retail_audit()`)
	if _, err := fx.retail.Change(fx.ctx, cmd); err == nil || fx.retailStates(t) != "" {
		t.Fatalf("prices without evidence: %v %s", err, fx.retailStates(t))
	}
	fx.exec(t, `DROP TRIGGER refuse_retail_audit ON security_audit_events`)
	var wg sync.WaitGroup
	results := make([]error, 6)
	for i := range results {
		wg.Add(1)
		go func() { defer wg.Done(); _, results[i] = fx.retail.Change(fx.ctx, cmd) }()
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
	if won != 1 || fx.retailStates(t) != "1:in_force" {
		t.Fatalf("won=%d states=%s", won, fx.retailStates(t))
	}
}

func TestStoreRetailMigration(t *testing.T) {
	pool := multiOrgFreshMigrationDB(t)
	ctx := context.Background()
	identityApplyThrough(t, pool, 226)
	up, down := "000227_store_retail_policies.up.sql", "000227_store_retail_policies.down.sql"
	applyMigrationFile(t, pool, up)
	applyMigrationFile(t, pool, down)
	var left int
	if err := pool.QueryRow(ctx, `SELECT (SELECT count(*) FROM pg_class WHERE relname LIKE 'store_retail%')
		+ (SELECT count(*) FROM pg_proc WHERE proname = 'guard_store_retail_policy')
		+ (SELECT count(*) FROM rls_policy_inventory WHERE table_name = 'store_retail_policies')`).Scan(&left); err != nil || left != 0 {
		t.Fatalf("the way back left %d objects, err=%v", left, err)
	}
	applyMigrationFile(t, pool, up)
	for _, sql := range []string{
		`INSERT INTO organizations (id, name, slug, type, status) VALUES ('a0000000-0000-0000-0000-000000000001', 'F', 'f', 'factory', 'provisioning'),
			('a0000000-0000-0000-0000-000000000002', 'T', 't', 'store', 'provisioning')`,
		`ALTER TABLE store_retail_policies DISABLE TRIGGER USER`,
		`INSERT INTO store_retail_policies (store_organization_id, factory_organization_id, version, currency, markup_percent)
			VALUES ('a0000000-0000-0000-0000-000000000002', 'a0000000-0000-0000-0000-000000000001', 1, 'MXN', 10)`,
	} {
		if _, err := pool.Exec(ctx, sql); err != nil {
			t.Fatalf("%s: %v", sql, err)
		}
	}
	raw, err := os.ReadFile("../../db/migration/" + down)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, string(raw)); err == nil || !strings.Contains(err.Error(), "cannot roll back 000227") {
		t.Fatalf("rolled back over facts: %v", err)
	}
}
