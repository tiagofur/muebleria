package storage_test

import (
	"context"
	"errors"
	"slices"
	"sync"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"github.com/tiagofur/muebles-backend/internal/application"
	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/storage"
)

// La fábrica quita sus costos a una tienda que ya existía (#455), con PostgreSQL
// real y el rol de la aplicación.

type storeCostsFixture struct {
	*quotePriceFixture
	link string
}

// newStoreCostsFixture is a store that A created before 000231, with its costs
// and its recipes.
func newStoreCostsFixture(t *testing.T) *storeCostsFixture {
	t.Helper()
	fx := &storeCostsFixture{quotePriceFixture: newQuotePriceFixture(t)}
	fx.link = fx.subscription.Relationship.ID
	fx.exec(t, `UPDATE organizations SET parent_organization_id=$2 WHERE id=$1`, rlsOrgC, rlsOrgA)
	fx.exec(t, `ALTER TABLE workshop_settings DISABLE TRIGGER guard_catalog_recipes_withheld`)
	fx.exec(t, `UPDATE workshop_settings SET catalog_recipes_withheld=FALSE WHERE organization_id=$1`, rlsOrgC)
	fx.exec(t, `ALTER TABLE workshop_settings ENABLE TRIGGER guard_catalog_recipes_withheld`)
	return fx
}

func (fx *storeCostsFixture) review(t *testing.T) domain.StoreCostsReview {
	t.Helper()
	out, err := fx.partner.ReviewStoreCosts(fx.ctx, fx.actor(rlsOrgA), fx.link)
	if err != nil {
		t.Fatalf("review: %v", err)
	}
	return *out
}

func (fx *storeCostsFixture) remove(unpriced int64) error {
	_, err := fx.partner.RemoveStoreCosts(fx.ctx, fx.actor(rlsOrgA), fx.link, unpriced)
	return err
}

func (fx *storeCostsFixture) linkVersion(t *testing.T) (version int64) {
	t.Helper()
	if err := fx.admin.QueryRow(fx.ctx, `SELECT version FROM organization_relationships WHERE id=$1`, fx.link).Scan(&version); err != nil {
		t.Fatal(err)
	}
	return version
}

func (fx *storeCostsFixture) ready(t *testing.T) {
	t.Helper()
	fx.must(t, fx.buys(0, domain.PartnerPriceTerms{PriceBookID: fx.book.ID}))
	fx.must(t, fx.sells(0, domain.StoreRetailTerms{Currency: "MXN", MarkupPercent: 100}))
}

func TestFactoryRemovesItsCostsFromAStore(t *testing.T) {
	fx := newStoreCostsFixture(t)
	fx.exec(t, `INSERT INTO material_boards (code, name, width_mm, length_mm, thickness_mm, board_price, organization_id) VALUES ('PROPIO', 'Propio', 1000, 1000, 18, 55, $1)`, rlsOrgC)
	// Written with the store and renamed since: still of the factory.
	fx.exec(t, `INSERT INTO hardwares (code, name, unit, cost_per_unit, organization_id, created_at) SELECT 'RENOMBRADO', 'Bisagra', 'piece', 12, id, created_at FROM organizations WHERE id=$1`, rlsOrgC)

	step := func(name string, want ...domain.StoreCostsBlocker) {
		t.Helper()
		got := fx.review(t)
		if !slices.Equal(got.Blockers(), want) || got.Withheld || !got.Copied || got.CostCount == 0 || got.Removable() != (len(want) == 0) {
			t.Fatalf("%s: %+v, blockers %v", name, got, got.Blockers())
		}
		if len(want) > 0 {
			if err := fx.remove(got.Unpriced()); !errors.Is(err, storage.ErrStoreCostsNotReady) {
				t.Fatalf("%s: removed with %v", name, err)
			}
		}
	}
	step("nothing decided", domain.StoreCostsNoPurchase, domain.StoreCostsStoreNotReady)
	fx.must(t, fx.buys(0, domain.PartnerPriceTerms{PriceBookID: fx.book.ID}))
	step("the store has no prices", domain.StoreCostsStoreNotReady)
	fx.must(t, fx.sells(0, domain.StoreRetailTerms{Currency: "MXN", MarkupPercent: 100}))
	step("ready")
	// It also sells for another factory, and that one has no price to the public.
	fx.exec(t, `UPDATE organizations SET type='factory' WHERE id=$1`, rlsOrgB)
	other, err := fx.service.ProposeRelationship(fx.ctx, application.ProposeRelationshipCommand{RelationshipActor: fx.actor(rlsOrgB),
		Type: domain.RelationshipTypeSalesChannel, CounterpartySlug: "rls-c", Capabilities: domain.ConnectedStoreCapabilities()})
	fx.must(t, err)
	other, err = fx.service.AcceptRelationship(fx.ctx, fx.relationshipFixture.command(rlsOrgC, other))
	fx.must(t, err)
	step("another factory", domain.StoreCostsStoreNotReady)
	stop := fx.relationshipFixture.command(rlsOrgC, other)
	stop.Reason = "pausa"
	_, err = fx.service.SuspendRelationship(fx.ctx, stop)
	fx.must(t, err)
	step("without the other")
	stop = application.RelationshipCommand{RelationshipActor: fx.actor(rlsOrgA), RelationshipID: fx.link, ExpectedVersion: fx.linkVersion(t), Reason: "pausa"}
	_, err = fx.service.SuspendRelationship(fx.ctx, stop)
	fx.must(t, err)
	step("a suspended relationship", domain.StoreCostsLinkStopped)
	stop.ExpectedVersion = fx.linkVersion(t)
	_, err = fx.service.ReactivateRelationship(fx.ctx, stop)
	fx.must(t, err)

	quoted := fx.piece(t, "BJ-60")
	revision := fx.mustQuote(t, quoted)
	before := fx.written(t, revision)
	open := fx.piece(t, "BJ-60")
	live := fx.live(t, rlsOrgC, open, nil)

	// One piece of furniture stops being the one of the factory.
	copied := fx.copies(t)["BJ-80"]
	fx.must(t, fx.decide(rlsOrgC, domain.StoreCatalogCopyDecision{ModuleID: copied.ModuleID, Decision: domain.CatalogCopyOwn, Version: copied.Version}))
	seen := fx.review(t)
	if seen.Unpriced() != 1 || !seen.Removable() {
		t.Fatalf("one without a price = %+v", seen)
	}
	for _, wrong := range []int64{0, 2, -1} {
		if err := fx.remove(wrong); !errors.Is(err, storage.ErrStoreCostsChanged) {
			t.Fatalf("confirmed %d: %v", wrong, err)
		}
	}
	factory := fx.costs(t, rlsOrgA)
	fx.must(t, fx.remove(1))

	if got := fx.costs(t, rlsOrgA); got != factory {
		t.Errorf("the factory lost costs: %v, had %v", got, factory)
	}
	// Only the board with a code of its own keeps its price: 55, and 55 per m².
	if got := fx.costs(t, rlsOrgC); got != [4]float64{110, 0, 0, 0} {
		t.Errorf("the store has %v", got)
	}
	if after := fx.review(t); !after.Withheld || after.CostCount != 0 || after.Removable() || len(after.Blockers()) != 0 {
		t.Errorf("after = %+v", after)
	}
	if after := fx.written(t, revision); after != before {
		t.Errorf("the quote moved:\n%s\n%s", before, after)
	}
	if again := fx.live(t, rlsOrgC, open, nil); again == nil || again.Total == nil || live == nil || live.Total == nil || *again.Total != *live.Total {
		t.Errorf("the open project went from %+v to %+v", live, again)
	}
	fx.mustQuote(t, open)
	if err := fx.remove(1); !errors.Is(err, storage.ErrStoreCostsNotReady) {
		t.Errorf("twice: %v", err)
	}
	for _, organization := range []string{rlsOrgA, rlsOrgC} {
		var events int
		if err := fx.admin.QueryRow(fx.ctx, `SELECT count(*) FROM security_audit_events WHERE event_type='relationship_store_costs_removed' AND organization_id=$1`, organization).Scan(&events); err != nil || events != 1 {
			t.Errorf("%s: %d events, %v", organization, events, err)
		}
	}
}

func TestStoreCostsBelongToTheFactoryThatCreatedTheStore(t *testing.T) {
	fx := newStoreCostsFixture(t)
	fx.ready(t)
	if _, err := fx.partner.ReviewStoreCosts(fx.ctx, fx.actor(rlsOrgC), fx.link); !errors.Is(err, application.ErrPartnerPricesNotOfFactory) {
		t.Errorf("the store reviews: %v", err)
	}
	if _, err := fx.partner.ReviewStoreCosts(fx.ctx, fx.actor(rlsOrgB), fx.link); !errors.Is(err, storage.ErrRelationshipNotFound) {
		t.Errorf("a stranger reviews: %v", err)
	}
	// Straight to the database.
	for name, who := range map[string][2]string{"store": {rlsOrgC, rlsUserC}, "stranger": {rlsOrgB, rlsUserB}} {
		withRLSActor(t, fx.app, who[0], who[1], func(tx pgx.Tx) {
			var rows int
			if err := tx.QueryRow(fx.ctx, `SELECT count(*) FROM store_catalog_costs_review($1)`, fx.link).Scan(&rows); err != nil || rows != 0 {
				t.Errorf("%s reviews %d rows, %v", name, rows, err)
			}
			var refused *pgconn.PgError
			if _, err := tx.Exec(fx.ctx, `SELECT remove_store_catalog_costs($1, 0)`, fx.link); !errors.As(err, &refused) || refused.Code != "42501" {
				t.Errorf("%s removes: %v", name, err)
			}
		})
	}
	withRLSActor(t, fx.app, rlsOrgA, rlsUserA, func(tx pgx.Tx) {
		var refused *pgconn.PgError
		if _, err := tx.Exec(fx.ctx, `SELECT * FROM copied_catalog_rows($1, $2)`, rlsOrgC, rlsOrgA); !errors.As(err, &refused) || refused.Code != "42501" {
			t.Errorf("the factory lists the rows of the store: %v", err)
		}
	})
	// A store that this factory did not create has nothing of its costs.
	fx.exec(t, `UPDATE organizations SET parent_organization_id=NULL WHERE id=$1`, rlsOrgC)
	if got := fx.review(t); got.Copied || got.CostCount != 0 || got.Furniture != 0 || got.Removable() {
		t.Errorf("not created by the factory = %+v", got)
	}
	if err := fx.remove(0); !errors.Is(err, storage.ErrStoreCostsNotReady) {
		t.Errorf("removed from a store of somebody else: %v", err)
	}
}

func TestStoreCostsConcurrencyAndRollback(t *testing.T) {
	fx := newStoreCostsFixture(t)
	fx.ready(t)
	before := fx.costs(t, rlsOrgC)
	failed := errors.New("later")
	if err := fx.store.WithinTenantTx(fx.ctx, storage.TenantActor{UserID: rlsUserA, OrganizationID: rlsOrgA}, func(ctx context.Context) error {
		if _, err := fx.store.RemoveStoreCatalogCosts(ctx, fx.link, 0); err != nil {
			return err
		}
		return failed
	}); !errors.Is(err, failed) {
		t.Fatal(err)
	}
	if after := fx.costs(t, rlsOrgC); after != before || fx.review(t).Withheld {
		t.Fatalf("a failure left %v, had %v", after, before)
	}
	errs := make([]error, 4)
	var wait sync.WaitGroup
	for i := range errs {
		wait.Go(func() { errs[i] = fx.remove(0) })
	}
	wait.Wait()
	done := 0
	for _, err := range errs {
		switch {
		case err == nil:
			done++
		case !errors.Is(err, storage.ErrStoreCostsNotReady):
			t.Errorf("concurrent: %v", err)
		}
	}
	if done != 1 {
		t.Errorf("%d removals", done)
	}
}

func TestRemoveStoreCatalogCostsMigration(t *testing.T) {
	pool := multiOrgFreshMigrationDB(t)
	identityApplyThrough(t, pool, 231)
	up, down := "000232_remove_store_catalog_costs.up.sql", "000232_remove_store_catalog_costs.down.sql"
	for _, step := range []struct {
		file string
		want int
	}{{up, 3}, {down, 0}, {up, 3}} {
		applyMigrationFile(t, pool, step.file)
		var functions int
		if err := pool.QueryRow(context.Background(), `SELECT count(*) FROM pg_proc WHERE proname IN ('copied_catalog_rows', 'store_catalog_costs_review', 'remove_store_catalog_costs')`).Scan(&functions); err != nil || functions != step.want {
			t.Fatalf("%s: %d functions, %v", step.file, functions, err)
		}
	}
}
