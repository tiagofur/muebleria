package storage_test

import (
	"context"
	"testing"
	"time"

	"github.com/tiagofur/muebles-backend/internal/application"
	"github.com/tiagofur/muebles-backend/internal/domain"
)

// En qué paso está cada tienda (#459), con PostgreSQL real y el rol de la aplicación.

func (fx *quotePriceFixture) setups(t *testing.T, organization string) (out []domain.StoreSetup) {
	t.Helper()
	fx.in(t, organization, func(ctx context.Context) {
		all, err := fx.store.ListStoreSetups(ctx)
		if err != nil {
			t.Fatalf("setups of %s: %v", organization, err)
		}
		for _, setup := range all {
			if setup.StoreID != organization && setup.FactoryID != organization {
				t.Errorf("%s reads the setup of others: %+v", organization, setup)
			}
			// The fixture also has a store that only works with A.
			if setup.StoreID == rlsOrgC {
				out = append(out, setup)
			}
		}
	})
	return out
}

func TestStoreSetupsFollowWhatBothSidesDecide(t *testing.T) {
	fx := newQuotePriceFixture(t)
	step := func(name string, ready bool, want map[domain.StoreSetupStepKey]domain.StoreSetupStatus) domain.StoreSetup {
		t.Helper()
		factory, store := fx.setups(t, rlsOrgA), fx.setups(t, rlsOrgC)
		if len(factory) != 1 || len(store) != 1 {
			t.Fatalf("%s: %d and %d setups", name, len(factory), len(store))
		}
		got := factory[0]
		// Only who may enter the store depends on the person.
		other := store[0]
		other.CanEnter = got.CanEnter
		if got != other || got.StoreID != rlsOrgC || got.FactoryID != rlsOrgA || got.Ready() != ready {
			t.Errorf("%s: %+v, the store reads %+v", name, got, other)
		}
		for _, s := range got.Steps() {
			if expected, ok := want[s.Key]; ok && s.Status != expected {
				t.Errorf("%s: %s is %s", name, s.Key, s.Status)
			}
		}
		return got
	}
	const done, waiting, todo = domain.StoreSetupDone, domain.StoreSetupWaiting, domain.StoreSetupTodo
	step("prices missing", false, map[domain.StoreSetupStepKey]domain.StoreSetupStatus{domain.StoreSetupRelationship: done, domain.StoreSetupTeam: done, domain.StoreSetupPublication: done,
		domain.StoreSetupSubscription: done, domain.StoreSetupFurniture: done, domain.StoreSetupPurchasePrices: todo, domain.StoreSetupRetailPrices: todo})
	tomorrow := time.Now().Add(24 * time.Hour)
	fx.must(t, fx.buys(0, domain.PartnerPriceTerms{PriceBookID: fx.book.ID, EffectiveFrom: &tomorrow}))
	step("prices tomorrow", false, map[domain.StoreSetupStepKey]domain.StoreSetupStatus{domain.StoreSetupPurchasePrices: waiting})
	fx.must(t, fx.buys(1, domain.PartnerPriceTerms{PriceBookID: fx.book.ID}))
	step("purchase", false, map[domain.StoreSetupStepKey]domain.StoreSetupStatus{domain.StoreSetupPurchasePrices: done, domain.StoreSetupRetailPrices: todo})
	fx.must(t, fx.sells(0, domain.StoreRetailTerms{Currency: "MXN", MarkupPercent: 100}))
	got := step("ready", true, map[domain.StoreSetupStepKey]domain.StoreSetupStatus{domain.StoreSetupRetailPrices: done})
	if got.Products != 2 || got.Sellable != 2 {
		t.Errorf("ready with %d of %d", got.Sellable, got.Products)
	}
	// Ready means that the store really quotes.
	fx.mustQuote(t, fx.piece(t, "BJ-60"))

	copied := fx.copies(t)["BJ-80"]
	fx.must(t, fx.decide(rlsOrgC, domain.StoreCatalogCopyDecision{ModuleID: copied.ModuleID, Decision: domain.CatalogCopyOwn, Version: copied.Version}))
	if got := step("one confirmed", true, nil); got.Sellable != 1 {
		t.Errorf("sellable = %d", got.Sellable)
	}

	// The team: whoever is also in the factory does not count.
	fx.exec(t, `INSERT INTO memberships (organization_id, user_id, roles) VALUES ($1, $2, '{admin}')`, rlsOrgA, rlsUserC)
	step("only people of the factory", true, map[domain.StoreSetupStepKey]domain.StoreSetupStatus{domain.StoreSetupTeam: todo})
	fx.exec(t, `INSERT INTO invitations (organization_id, email, normalized_email, roles, token_hash, expires_at) VALUES ($1, 'nueva@example.test', 'nueva@example.test', '{admin}', 'setup-459', NOW() + INTERVAL '1 day')`, rlsOrgC)
	step("invited", true, map[domain.StoreSetupStepKey]domain.StoreSetupStatus{domain.StoreSetupTeam: waiting})
	fx.exec(t, `UPDATE invitations SET expires_at=NOW() - INTERVAL '1 hour', created_at=NOW() - INTERVAL '2 days' WHERE token_hash='setup-459'`)
	step("the invitation expired", true, map[domain.StoreSetupStepKey]domain.StoreSetupStatus{domain.StoreSetupTeam: todo})
	if fx.setups(t, rlsOrgA)[0].CanEnter || !fx.setups(t, rlsOrgC)[0].CanEnter {
		t.Error("only a member of the store enters it")
	}

	if others := fx.setups(t, rlsOrgB); len(others) != 0 {
		t.Errorf("a stranger reads %+v", others)
	}
	stop := application.RelationshipCommand{RelationshipActor: fx.actor(rlsOrgA), RelationshipID: fx.subscription.Relationship.ID, Reason: "pausa"}
	if err := fx.admin.QueryRow(fx.ctx, `SELECT version FROM organization_relationships WHERE id=$1`, stop.RelationshipID).Scan(&stop.ExpectedVersion); err != nil {
		t.Fatal(err)
	}
	_, err := fx.service.SuspendRelationship(fx.ctx, stop)
	fx.must(t, err)
	step("suspended", false, map[domain.StoreSetupStepKey]domain.StoreSetupStatus{domain.StoreSetupRelationship: todo})
}

func TestStoreSetupsMigration(t *testing.T) {
	pool := multiOrgFreshMigrationDB(t)
	identityApplyThrough(t, pool, 243)
	up, down := "000244_store_setups.up.sql", "000244_store_setups.down.sql"
	for _, step := range []struct {
		file string
		want int
	}{{up, 1}, {down, 0}, {up, 1}} {
		applyMigrationFile(t, pool, step.file)
		var functions int
		if err := pool.QueryRow(context.Background(), `SELECT count(*) FROM pg_proc WHERE proname = 'store_setups'`).Scan(&functions); err != nil || functions != step.want {
			t.Fatalf("%s: %d functions, %v", step.file, functions, err)
		}
	}
}
