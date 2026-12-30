package storage_test

import (
	"context"
	"errors"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"github.com/tiagofur/muebles-backend/internal/domain"
)

// El total de una obra de tienda que todavía no se cotizó (#455): es el que va
// a tener su cotización. quotePriceFixture.wants lo compara en cada caso.

func TestProjectRetailSaleBeforeTheQuote(t *testing.T) {
	fx := newQuotePriceFixture(t)
	fx.must(t, fx.buys(0, domain.PartnerPriceTerms{PriceBookID: fx.book.ID}))
	projectID := fx.piece(t, "BJ-60")
	if live := fx.live(t, rlsOrgC, projectID, nil); live != nil {
		t.Fatalf("without retail prices = %+v", live)
	}
	fx.must(t, fx.sells(0, domain.StoreRetailTerms{Currency: "MXN", MarkupPercent: 100, TaxPercent: 16}))
	fx.exec(t, `UPDATE projects SET labor_fixed_cost=250, margin_factor=3 WHERE id=$1`, projectID)
	fx.exec(t, `UPDATE project_items SET quantity=3 WHERE project_id=$1`, projectID)
	live := fx.live(t, rlsOrgC, projectID, nil)
	// 3 × 328.8, and the fixed labor of the project.
	if live == nil || live.Total == nil || *live.Total != 1236.4 || len(live.Lines) != 1 {
		t.Fatalf("live = %+v", live)
	}
	var traces int
	if err := fx.admin.QueryRow(fx.ctx, `SELECT (SELECT count(*) FROM quote_revisions WHERE project_id=$1) + (SELECT count(*) FROM furniture_instances WHERE project_id=$1)`, projectID).Scan(&traces); err != nil || traces != 0 {
		t.Fatalf("pricing left %d rows, err=%v", traces, err)
	}
	// What closes the project prices what is being saved, not what was saved.
	changed := fx.live(t, rlsOrgC, projectID, func(p *domain.Project) { p.Items[0].Quantity = 1 })
	if *changed.Total != 578.8 {
		t.Errorf("with a change = %v", *changed.Total)
	}
	if dollars := fx.live(t, rlsOrgC, projectID, func(p *domain.Project) { p.Currency = "USD" }); dollars.Total != nil || dollars.Lines != nil {
		t.Errorf("in dollars = %+v", dollars)
	}
	if empty := fx.live(t, rlsOrgC, projectID, func(p *domain.Project) { p.Items = nil }); empty.Total != nil {
		t.Errorf("without furniture = %+v", empty)
	}
	// The board of the whole project counts for a line that chose none.
	var black string
	fx.must(t, fx.admin.QueryRow(fx.ctx, `SELECT id FROM material_boards WHERE organization_id=$1 AND code='NEGRO'`, rlsOrgC).Scan(&black))
	byDefault := fx.live(t, rlsOrgC, projectID, func(p *domain.Project) {
		p.Items[0].Quantity, p.Items[0].OptionChoices, p.ProjectLevelChoices = 1, nil, map[string]string{"CUERPO": black, "NADA": black}
	})
	if byDefault.Total == nil || *byDefault.Total != 847.6 {
		t.Errorf("with the project's board = %+v", byDefault)
	}
	fx.mustQuote(t, projectID)
	if got := fx.revisions(t, rlsOrgC, projectID)[0].CommercialSnapshot.Breakdown.SalePrice; got != *live.Total {
		t.Errorf("quoted %v, live %v", got, *live.Total)
	}
	if theirs := fx.live(t, rlsOrgA, projectID, nil); theirs != nil {
		t.Errorf("the factory reads %+v", theirs)
	}
}

// The terms carry the costs of the factory: only the store of the project gets
// them, and the rule behind them answers to nobody directly.
func TestProjectPurchaseTermsDirectSQL(t *testing.T) {
	fx := newQuotePriceFixture(t)
	fx.must(t, fx.buys(0, domain.PartnerPriceTerms{PriceBookID: fx.book.ID}))
	projectID, own := fx.piece(t, "BJ-60"), ""
	fx.number++
	own = fx.project(t, fx.number, rlsOrgC, "BJ-60")
	read := func(organization, user, project string) (rows int) {
		t.Helper()
		withRLSActor(t, fx.app, organization, user, func(tx pgx.Tx) {
			if err := tx.QueryRow(fx.ctx, `SELECT count(*) FROM project_purchase_terms($1)`, project).Scan(&rows); err != nil {
				t.Errorf("%s: %v", organization, err)
			}
		})
		return rows
	}
	if got := []int{read(rlsOrgC, rlsUserC, projectID), read(rlsOrgC, rlsUserC, own), read(rlsOrgA, rlsUserA, projectID), read(rlsOrgB, rlsUserB, projectID)}; got[0] != 1 || got[1]+got[2]+got[3] != 0 {
		t.Errorf("terms of the store, its own work, the factory, a stranger = %v", got)
	}
	for name, sql := range map[string]string{
		"the rule itself": `SELECT count(*) FROM store_purchase_terms(gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid())`,
	} {
		withRLSActor(t, fx.app, rlsOrgC, rlsUserC, func(tx pgx.Tx) {
			_, err := tx.Exec(fx.ctx, sql)
			var pgErr *pgconn.PgError
			if !errors.As(err, &pgErr) || pgErr.Code != "42501" {
				t.Errorf("%s = %v", name, err)
			}
		})
	}
	fx.relationship = &fx.subscription.Relationship
	if _, err := fx.service.SuspendRelationship(fx.ctx, fx.latest(rlsOrgA)); err != nil {
		t.Fatalf("suspend: %v", err)
	}
	if got := read(rlsOrgC, rlsUserC, projectID); got != 0 {
		t.Errorf("suspended = %d", got)
	}
}

func TestProjectPurchaseTermsMigration(t *testing.T) {
	pool := multiOrgFreshMigrationDB(t)
	identityApplyThrough(t, pool, 229)
	up, down := "000230_project_purchase_terms.up.sql", "000230_project_purchase_terms.down.sql"
	body := func() (quote string, functions int) {
		if err := pool.QueryRow(context.Background(), `SELECT (SELECT prosrc FROM pg_proc WHERE proname='quote_purchase_terms'),
			(SELECT count(*) FROM pg_proc WHERE proname IN ('project_purchase_terms', 'store_purchase_terms'))`).Scan(&quote, &functions); err != nil {
			t.Fatal(err)
		}
		return quote, functions
	}
	before, _ := body()
	applyMigrationFile(t, pool, up)
	if now, functions := body(); now == before || functions != 2 {
		t.Fatalf("applied: %d functions", functions)
	}
	applyMigrationFile(t, pool, down)
	if now, functions := body(); now != before || functions != 0 {
		t.Fatalf("the way back left %d functions, same rule %v", functions, now == before)
	}
	applyMigrationFile(t, pool, up)
}
