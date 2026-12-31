package storage_test

import (
	"context"
	"testing"

	"github.com/jackc/pgx/v5"

	"github.com/tiagofur/muebles-backend/internal/domain"
)

// Una tienda nueva ve los muebles de la fábrica sin su receta (#454): la copia
// la conserva para calcular, y la marca dice que ninguna lectura la entrega.
func TestStoreCatalogIsCopiedWithRecipesNobodyReads(t *testing.T) {
	fx := newStoreCopyFixture(t)
	for organization, want := range map[string]bool{rlsOrgA: false, rlsOrgC: true} {
		fx.in(t, organization, func(ctx context.Context) {
			settings, err := fx.store.GetWorkshopSettings(ctx)
			withheld, askErr := fx.store.CatalogRecipesWithheld(ctx)
			if err != nil || askErr != nil || settings.CatalogRecipesWithheld != want || withheld != want {
				t.Errorf("%s: settings %v, asked %v, errors %v %v", organization, settings.CatalogRecipesWithheld, withheld, err, askErr)
			}
		})
	}
	fx.in(t, rlsOrgC, func(ctx context.Context) {
		catalog, err := fx.store.GetFullCatalog(ctx)
		if err != nil || len(catalog.Components) == 0 {
			t.Errorf("the store cannot calculate with its copy: %d components, %v", len(catalog.Components), err)
		}
		saved, err := fx.store.UpsertWorkshopSettings(ctx, domain.DefaultWorkshopSettings())
		if err != nil || !saved.CatalogRecipesWithheld {
			t.Errorf("saved = %v, %v", saved.CatalogRecipesWithheld, err)
		}
	})
	withRLSActor(t, fx.app, rlsOrgC, rlsUserC, func(tx pgx.Tx) {
		if _, err := tx.Exec(fx.ctx, `UPDATE workshop_settings SET catalog_recipes_withheld=FALSE WHERE organization_id=$1`, rlsOrgC); err == nil {
			t.Error("the store took the mark away")
		}
	})
}

// Las tiendas que ya existían no cambian, y la marca se puede quitar con la
// migración inversa.
func TestStoreWithoutRecipesMigration(t *testing.T) {
	pool := multiOrgFreshMigrationDB(t)
	identityApplyThrough(t, pool, 241)
	ctx := context.Background()
	if _, err := pool.Exec(ctx, `INSERT INTO organizations (name, slug, type) VALUES ('Tienda de antes', 'tienda-de-antes', 'store')`); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `INSERT INTO workshop_settings (organization_id) SELECT id FROM organizations WHERE slug='tienda-de-antes' ON CONFLICT DO NOTHING`); err != nil {
		t.Fatal(err)
	}
	up, down := "000242_store_catalog_without_recipes.up.sql", "000242_store_catalog_without_recipes.down.sql"
	applyMigrationFile(t, pool, up)
	var marked, rows int
	if err := pool.QueryRow(ctx, `SELECT count(*) FILTER (WHERE catalog_recipes_withheld), count(*) FROM workshop_settings`).Scan(&marked, &rows); err != nil || marked != 0 || rows == 0 {
		t.Fatalf("%d of %d stores marked, %v", marked, rows, err)
	}
	applyMigrationFile(t, pool, down)
	var left int
	if err := pool.QueryRow(ctx, `SELECT (SELECT count(*) FROM information_schema.columns WHERE table_name='workshop_settings' AND column_name='catalog_recipes_withheld')
		+ (SELECT count(*) FROM pg_proc WHERE proname='guard_catalog_recipes_withheld')`).Scan(&left); err != nil || left != 0 {
		t.Fatalf("left %d, %v", left, err)
	}
	applyMigrationFile(t, pool, up)
}
