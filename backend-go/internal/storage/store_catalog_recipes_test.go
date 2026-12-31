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

// La fábrica oculta sus recetas a una tienda que ya existía (#454), con
// PostgreSQL real y el rol de la aplicación.

func (fx *storeCostsFixture) recipes(t *testing.T) domain.StoreRecipesReview {
	t.Helper()
	out, err := fx.partner.ReviewStoreRecipes(fx.ctx, fx.actor(rlsOrgA), fx.link)
	if err != nil {
		t.Fatalf("review: %v", err)
	}
	return *out
}

func (fx *storeCostsFixture) hide() error {
	_, err := fx.partner.WithholdStoreRecipes(fx.ctx, fx.actor(rlsOrgA), fx.link)
	return err
}

func TestFactoryWithholdsItsRecipesFromAStore(t *testing.T) {
	fx := newStoreCostsFixture(t)
	fx.ready(t)
	step := func(name string, want ...domain.StoreRecipesBlocker) {
		t.Helper()
		got := fx.recipes(t)
		if !slices.Equal(got.Blockers(), want) || got.Withheld || !got.Copied || got.Furniture == 0 || got.Withholdable() != (len(want) == 0) {
			t.Fatalf("%s: %+v, blockers %v", name, got, got.Blockers())
		}
		if len(want) > 0 {
			if err := fx.hide(); !errors.Is(err, storage.ErrStoreRecipesNotReady) {
				t.Fatalf("%s: hidden with %v", name, err)
			}
		}
	}
	step("with costs", domain.StoreRecipesCostsFirst)
	fx.must(t, fx.remove(0))
	step("ready")

	// What the store made with a code of its own would stop being readable.
	for name, insert := range map[string]string{
		"modules":    `INSERT INTO modules (code, name, base_labor_cost, organization_id) VALUES ('PROPIO', 'Propio', 0, $1)`,
		"structures": `INSERT INTO structures (code, name, width_mm, height_mm, depth_mm, organization_id) VALUES ('PROPIO', 'Propio', 600, 700, 500, $1)`,
		"components": `INSERT INTO components (code, name, placement, geometry_kind, length_mm, width_mm, thickness_mm, organization_id) SELECT 'PROPIO', 'Propio', placement, geometry_kind, length_mm, width_mm, thickness_mm, organization_id FROM components WHERE organization_id=$1 LIMIT 1`,
		"agregados":  `INSERT INTO agregados (id, code, name, organization_id) VALUES (gen_random_uuid(), 'PROPIO', 'Propio', $1)`,
	} {
		fx.exec(t, insert, rlsOrgC)
		step(name, domain.StoreRecipesOwn)
		// Written with the store, it came from the factory although it was renamed.
		fx.exec(t, `UPDATE `+name+` t SET created_at=o.created_at FROM organizations o WHERE o.id=t.organization_id AND t.code='PROPIO' AND t.organization_id=$1`, rlsOrgC)
		step(name + " renamed")
		fx.exec(t, `DELETE FROM `+name+` WHERE code='PROPIO' AND organization_id=$1`, rlsOrgC)
	}
	stop := application.RelationshipCommand{RelationshipActor: fx.actor(rlsOrgA), RelationshipID: fx.link, ExpectedVersion: fx.linkVersion(t), Reason: "pausa"}
	_, err := fx.service.SuspendRelationship(fx.ctx, stop)
	fx.must(t, err)
	step("a suspended relationship", domain.StoreRecipesLinkStopped)
	stop.ExpectedVersion = fx.linkVersion(t)
	_, err = fx.service.ReactivateRelationship(fx.ctx, stop)
	fx.must(t, err)

	quoted := fx.piece(t, "BJ-60")
	revision := fx.mustQuote(t, quoted)
	before := fx.written(t, revision)
	open := fx.piece(t, "BJ-60")
	live := fx.live(t, rlsOrgC, open, nil)

	fx.must(t, fx.hide())

	for organization, want := range map[string]bool{rlsOrgA: false, rlsOrgC: true} {
		var got bool
		if err := fx.admin.QueryRow(fx.ctx, `SELECT COALESCE((SELECT catalog_recipes_withheld FROM workshop_settings WHERE organization_id=$1), FALSE)`, organization).Scan(&got); err != nil || got != want {
			t.Errorf("%s: withheld %v, %v", organization, got, err)
		}
		var events int
		if err := fx.admin.QueryRow(fx.ctx, `SELECT count(*) FROM security_audit_events WHERE event_type='relationship_store_recipes_withheld' AND organization_id=$1`, organization).Scan(&events); err != nil || events != 1 {
			t.Errorf("%s: %d events, %v", organization, events, err)
		}
	}
	if after := fx.recipes(t); !after.Withheld || after.Withholdable() || len(after.Blockers()) != 0 {
		t.Errorf("after = %+v", after)
	}
	// The store sells as before.
	if after := fx.written(t, revision); after != before {
		t.Errorf("the quote moved:\n%s\n%s", before, after)
	}
	if again := fx.live(t, rlsOrgC, open, nil); again == nil || again.Total == nil || live == nil || live.Total == nil || *again.Total != *live.Total {
		t.Errorf("the open project went from %+v to %+v", live, again)
	}
	fx.mustQuote(t, open)
	if err := fx.hide(); !errors.Is(err, storage.ErrStoreRecipesNotReady) {
		t.Errorf("twice: %v", err)
	}
}

func TestStoreRecipesBelongToTheFactoryThatCreatedTheStore(t *testing.T) {
	fx := newStoreCostsFixture(t)
	fx.ready(t)
	fx.must(t, fx.remove(0))
	if _, err := fx.partner.WithholdStoreRecipes(fx.ctx, fx.actor(rlsOrgC), fx.link); !errors.Is(err, application.ErrPartnerPricesNotOfFactory) {
		t.Errorf("the store hides: %v", err)
	}
	if _, err := fx.partner.ReviewStoreRecipes(fx.ctx, fx.actor(rlsOrgB), fx.link); !errors.Is(err, storage.ErrRelationshipNotFound) {
		t.Errorf("a stranger reviews: %v", err)
	}
	// Straight to the database.
	for name, who := range map[string][2]string{"store": {rlsOrgC, rlsUserC}, "stranger": {rlsOrgB, rlsUserB}} {
		withRLSActor(t, fx.app, who[0], who[1], func(tx pgx.Tx) {
			var rows int
			if err := tx.QueryRow(fx.ctx, `SELECT count(*) FROM store_catalog_recipes_review($1)`, fx.link).Scan(&rows); err != nil || rows != 0 {
				t.Errorf("%s reviews %d rows, %v", name, rows, err)
			}
			var refused *pgconn.PgError
			if _, err := tx.Exec(fx.ctx, `SELECT withhold_store_catalog_recipes($1)`, fx.link); !errors.As(err, &refused) || refused.Code != "42501" {
				t.Errorf("%s hides: %v", name, err)
			}
		})
	}
	// A store that this factory did not create has a catalog of its own.
	fx.exec(t, `UPDATE organizations SET parent_organization_id=NULL WHERE id=$1`, rlsOrgC)
	if got := fx.recipes(t); got.Copied || got.Furniture != 0 || got.Withholdable() {
		t.Errorf("not created by the factory = %+v", got)
	}
	if err := fx.hide(); !errors.Is(err, storage.ErrStoreRecipesNotReady) {
		t.Errorf("hidden from a store of somebody else: %v", err)
	}
	fx.exec(t, `UPDATE organizations SET parent_organization_id=$2 WHERE id=$1`, rlsOrgC, rlsOrgA)

	errs := make([]error, 4)
	var wait sync.WaitGroup
	for i := range errs {
		wait.Go(func() { errs[i] = fx.hide() })
	}
	wait.Wait()
	done := 0
	for _, err := range errs {
		if err == nil {
			done++
		} else if !errors.Is(err, storage.ErrStoreRecipesNotReady) {
			t.Errorf("concurrent: %v", err)
		}
	}
	if done != 1 {
		t.Errorf("%d times", done)
	}
}

func TestWithholdStoreCatalogRecipesMigration(t *testing.T) {
	pool := multiOrgFreshMigrationDB(t)
	identityApplyThrough(t, pool, 242)
	up, down := "000243_withhold_store_catalog_recipes.up.sql", "000243_withhold_store_catalog_recipes.down.sql"
	for _, step := range []struct {
		file string
		want int
	}{{up, 2}, {down, 0}, {up, 2}} {
		applyMigrationFile(t, pool, step.file)
		var functions int
		if err := pool.QueryRow(context.Background(), `SELECT count(*) FROM pg_proc WHERE proname IN ('store_catalog_recipes_review', 'withhold_store_catalog_recipes')`).Scan(&functions); err != nil || functions != step.want {
			t.Fatalf("%s: %d functions, %v", step.file, functions, err)
		}
	}
}
