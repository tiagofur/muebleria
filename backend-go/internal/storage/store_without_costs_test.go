package storage_test

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5"

	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/storage"
)

// Una tienda nueva recibe el catálogo sin los costos de la fábrica (#455): sólo
// sus precios al público ponen precio a una obra.

const catalogCosts = `SELECT (SELECT COALESCE(sum(board_price + cost_per_m2), 0) FROM material_boards WHERE organization_id=$1)::float8,
	(SELECT COALESCE(sum(cost_per_ml), 0) FROM edge_bands WHERE organization_id=$1)::float8,
	(SELECT COALESCE(sum(cost_per_unit), 0) FROM hardwares WHERE organization_id=$1)::float8,
	(SELECT COALESCE(sum(base_labor_cost), 0) FROM modules WHERE organization_id=$1)::float8`

func (fx *copyFixture) costs(t *testing.T, organization string) (out [4]float64) {
	t.Helper()
	if err := fx.admin.QueryRow(fx.ctx, catalogCosts, organization).Scan(&out[0], &out[1], &out[2], &out[3]); err != nil {
		t.Fatal(err)
	}
	return out
}

func TestStoreCatalogIsCopiedWithoutCosts(t *testing.T) {
	fx := newStoreCopyFixture(t,
		`UPDATE material_boards SET board_price=900 WHERE organization_id=$1`,
		`UPDATE modules SET base_labor_cost=30 WHERE organization_id=$1`,
		`INSERT INTO edge_bands (code, name, thickness_mm, cost_per_ml, organization_id) VALUES ('CANTO-X', 'Canto', 1, 7, $1)`,
		`INSERT INTO hardwares (code, name, unit, cost_per_unit, organization_id) VALUES ('HERR-X', 'Bisagra', 'piece', 12, $1)`)
	for i, cost := range fx.costs(t, rlsOrgA) {
		if cost <= 0 {
			t.Fatalf("the factory lacks cost %d", i)
		}
	}
	if got := fx.costs(t, rlsOrgC); got != [4]float64{} {
		t.Errorf("the store got costs: %v", got)
	}
	// The furniture is still the one of the factory.
	for code, copied := range fx.copies(t) {
		if copied.Class != domain.CatalogCopyEquivalent {
			t.Errorf("%s = %+v", code, copied)
		}
	}
	for organization, want := range map[string]bool{rlsOrgA: false, rlsOrgC: true} {
		fx.in(t, organization, func(ctx context.Context) {
			settings, err := fx.store.GetWorkshopSettings(ctx)
			withheld, askErr := fx.store.CatalogCostsWithheld(ctx)
			if err != nil || askErr != nil || settings.CatalogCostsWithheld != want || withheld != want {
				t.Errorf("%s: settings %v, asked %v, errors %v %v", organization, settings.CatalogCostsWithheld, withheld, err, askErr)
			}
		})
	}
	// Saving the settings does not take the mark away, whatever the request says.
	fx.in(t, rlsOrgC, func(ctx context.Context) {
		saved, err := fx.store.UpsertWorkshopSettings(ctx, domain.DefaultWorkshopSettings())
		if err != nil || !saved.CatalogCostsWithheld {
			t.Errorf("saved = %v, %v", saved.CatalogCostsWithheld, err)
		}
	})
	for name, sql := range map[string]string{
		"unmark": `UPDATE workshop_settings SET catalog_costs_withheld=FALSE WHERE organization_id=$1`,
		"delete": `DELETE FROM workshop_settings WHERE organization_id=$1`,
	} {
		withRLSActor(t, fx.app, rlsOrgC, rlsUserC, func(tx pgx.Tx) {
			if _, err := tx.Exec(fx.ctx, sql, rlsOrgC); err == nil {
				t.Errorf("%s was allowed", name)
			}
		})
	}
	var orphan string
	if err := fx.admin.QueryRow(fx.ctx, `INSERT INTO organizations (name, slug, type) VALUES ('Sin ajustes', 'sin-ajustes', 'store') RETURNING id`).Scan(&orphan); err != nil {
		t.Fatal(err)
	}
	fx.exec(t, `DELETE FROM workshop_settings WHERE organization_id=$1`, orphan)
	if err := (&storage.PostgresStore{Pool: fx.admin}).CloneCatalog(fx.ctx, rlsOrgA, orphan); err == nil {
		t.Error("a store without settings got a catalog that nobody marks")
	}
}

func TestStoreWithoutCostsOnlyQuotesAtRetailPrices(t *testing.T) {
	fx := newQuotePriceFixture(t)
	fx.exec(t, `UPDATE workshop_settings SET catalog_costs_withheld=TRUE WHERE organization_id=$1`, rlsOrgC)
	fx.exec(t, `UPDATE material_boards SET board_price=0 WHERE organization_id=$1`, rlsOrgC)
	fx.exec(t, `UPDATE modules SET base_labor_cost=0 WHERE organization_id=$1`, rlsOrgC)
	projectID := fx.piece(t, "BJ-60", `UPDATE projects SET labor_fixed_cost=250 WHERE id=$1`)

	refuse := func(name string, want ...string) {
		t.Helper()
		_, err := fx.quote(projectID)
		var missing *domain.MissingRetailPricesError
		if !errors.As(err, &missing) {
			t.Fatalf("%s: quoted with %v", name, err)
		}
		for _, text := range want {
			if !strings.Contains(missing.Error(), text) {
				t.Errorf("%s: %q lacks %q", name, missing, text)
			}
		}
		if left := fx.revisions(t, rlsOrgC, projectID); len(left) != 0 {
			t.Errorf("%s: left %d revisions", name, len(left))
		}
	}
	refuse("nothing decided", "todavía no tiene precios al público")
	fx.must(t, fx.sells(0, domain.StoreRetailTerms{Currency: "MXN", MarkupPercent: 100}))
	refuse("the factory gave no price", "Falta el precio al público de ", "Ajustes, Talleres vinculados")
	if live := fx.live(t, rlsOrgC, projectID, nil); live == nil || live.Total != nil || live.Missing == nil || !strings.Contains(live.Missing.Error(), "Falta el precio al público de ") {
		t.Errorf("live = %+v", live)
	}
	fx.must(t, fx.buys(0, domain.PartnerPriceTerms{PriceBookID: fx.book.ID}))
	if dollars := fx.live(t, rlsOrgC, projectID, func(p *domain.Project) { p.Currency = "USD" }); dollars.Missing == nil || !strings.Contains(dollars.Missing.Error(), "USD") {
		t.Errorf("in dollars = %+v", dollars)
	}
	live := fx.live(t, rlsOrgC, projectID, nil)
	fx.mustQuote(t, projectID)
	sold := fx.revisions(t, rlsOrgC, projectID)[0].CommercialSnapshot
	if live.Total == nil || live.Missing != nil || sold.Retail == nil || sold.Breakdown.SalePrice != *live.Total || sold.Breakdown.SalePrice <= 250 || sold.Breakdown.DirectCost != 0 {
		t.Errorf("live %+v, sold %+v", live, sold.Breakdown)
	}
}

func TestStoreWithoutCostsMigration(t *testing.T) {
	pool := multiOrgFreshMigrationDB(t)
	identityApplyThrough(t, pool, 230)
	up, down := "000231_store_catalog_without_costs.up.sql", "000231_store_catalog_without_costs.down.sql"
	has := func() (columns, functions int) {
		if err := pool.QueryRow(context.Background(), `SELECT (SELECT count(*) FROM information_schema.columns WHERE table_name='workshop_settings' AND column_name='catalog_costs_withheld'),
			(SELECT count(*) FROM pg_proc WHERE proname='guard_catalog_costs_withheld')`).Scan(&columns, &functions); err != nil {
			t.Fatal(err)
		}
		return columns, functions
	}
	for _, step := range []struct {
		file string
		want int
	}{{up, 1}, {down, 0}, {up, 1}} {
		applyMigrationFile(t, pool, step.file)
		if columns, functions := has(); columns != step.want || functions != step.want {
			t.Fatalf("%s: %d columns, %d functions", step.file, columns, functions)
		}
	}
}
