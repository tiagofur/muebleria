package storage_test

import (
	"context"
	"errors"
	"os"
	"slices"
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

// Listas de precios de la fábrica (#455) con PostgreSQL real y el rol de la aplicación.

type priceBookFixture struct {
	*publicationFixture
	prices    *application.FactoryPriceBookService
	published *domain.CatalogPublication
}

// The factory A published both pieces of furniture; its board costs 100 per m².
func newPriceBookFixture(t *testing.T) *priceBookFixture {
	t.Helper()
	fx := &priceBookFixture{publicationFixture: newPublicationFixture(t)}
	fx.prices = application.NewFactoryPriceBookService(fx.store)
	fx.exec(t, `UPDATE material_boards SET width_mm=1000, length_mm=1000, board_price=100, waste_percent=0 WHERE id=$1`, publicationBoard)
	fx.exec(t, `UPDATE board_parts SET quantity=1, length_mm=1000, width_mm=1000 WHERE organization_id=$1`, rlsOrgA)
	fx.exec(t, `UPDATE modules SET base_labor_cost=30 WHERE organization_id=$1`, rlsOrgA)
	fx.published = fx.publish(t, publicationModule, publicationSecond)
	return fx
}

func pesos(value float64) *float64 { return &value }

// terms: twice the cost, and 555 for the second product.
func (fx *priceBookFixture) terms() domain.FactoryPriceTerms {
	return domain.FactoryPriceTerms{PublicationID: fx.published.ID, Name: "Distribuidores", Currency: "MXN", Factor: pesos(2),
		Lines: []domain.FactoryPriceLine{{ProductID: publicationSecond, Price: pesos(555)}}}
}

func (fx *priceBookFixture) order(book *domain.FactoryPriceBook, terms domain.FactoryPriceTerms) application.FactoryPriceBookCommand {
	cmd := application.FactoryPriceBookCommand{RelationshipActor: fx.actor(rlsOrgA), Terms: terms, Reason: "precios nuevos"}
	if book != nil {
		cmd.PriceBookID, cmd.ExpectedRevision = book.ID, book.Revision
	}
	return cmd
}

func (fx *priceBookFixture) priceDraft(t *testing.T, terms domain.FactoryPriceTerms) *domain.FactoryPriceBook {
	t.Helper()
	out, err := fx.prices.CreateDraft(fx.ctx, fx.order(nil, terms))
	if err != nil {
		t.Fatalf("draft: %v", err)
	}
	return out
}

func (fx *priceBookFixture) priceReview(t *testing.T, id string) *application.FactoryPriceBookReview {
	t.Helper()
	out, err := fx.prices.Review(fx.ctx, fx.actor(rlsOrgA), id)
	if err != nil {
		t.Fatalf("review: %v", err)
	}
	return out
}

func (fx *priceBookFixture) reviewedPrices(t *testing.T, draft *domain.FactoryPriceBook) application.FactoryPriceBookCommand {
	t.Helper()
	cmd := fx.order(draft, domain.FactoryPriceTerms{})
	cmd.ReviewedFingerprint = fx.priceReview(t, draft.ID).BasisFingerprint
	return cmd
}

func (fx *priceBookFixture) activatePrices(t *testing.T, terms domain.FactoryPriceTerms) *domain.FactoryPriceBook {
	t.Helper()
	out, err := fx.prices.Activate(fx.ctx, fx.reviewedPrices(t, fx.priceDraft(t, terms)))
	if err != nil {
		t.Fatalf("activate: %v", err)
	}
	return out
}

func examplePrices(review *application.FactoryPriceBookReview) []float64 {
	out := []float64{}
	for _, example := range review.Examples {
		out = append(out, example.Cost, example.Price)
	}
	return out
}

func issueCodes(issues []domain.FactoryPriceIssue) []string {
	out := []string{}
	for _, issue := range issues {
		out = append(out, string(issue.Code))
	}
	slices.Sort(out)
	return out
}

func TestFactoryPriceBookLifecycle(t *testing.T) {
	fx := newPriceBookFixture(t)
	draft := fx.priceDraft(t, fx.terms())
	if draft.Status != domain.FactoryPriceBookDraft || draft.Version != 0 || draft.Revision != 1 || *draft.Factor != 2 || *draft.Lines[0].Price != 555 {
		t.Fatalf("draft = %+v", draft)
	}
	if _, err := fx.prices.CreateDraft(fx.ctx, fx.order(nil, fx.terms())); !errors.Is(err, storage.ErrFactoryPriceBookDraftExists) {
		t.Fatalf("a second draft: %v", err)
	}
	// 100 of board and 30 of labor: 100 × 2 + 30, and the fixed price.
	want := []float64{130, 230, 130, 555}
	review := fx.priceReview(t, draft.ID)
	if !slices.Equal(examplePrices(review), want) || len(review.Issues) != 0 {
		t.Fatalf("review = %+v", review)
	}

	// Somebody changes a cost between the review and the activation.
	stale := fx.reviewedPrices(t, draft)
	fx.exec(t, `UPDATE material_boards SET board_price=200 WHERE id=$1`, publicationBoard)
	if _, err := fx.prices.Activate(fx.ctx, stale); !errors.Is(err, application.ErrFactoryPriceBookStale) {
		t.Fatalf("activated costs nobody reviewed: %v", err)
	}
	fx.exec(t, `UPDATE material_boards SET board_price=100 WHERE id=$1`, publicationBoard)
	first, err := fx.prices.Activate(fx.ctx, fx.reviewedPrices(t, draft))
	if err != nil || first.Status != domain.FactoryPriceBookActive || first.Version != 1 || first.EffectiveFrom == nil || first.EffectiveTo != nil {
		t.Fatalf("active = %+v err=%v", first, err)
	}
	if _, err := fx.prices.UpdateDraft(fx.ctx, fx.order(first, fx.terms())); !errors.Is(err, application.ErrFactoryPriceBookStatusConflict) {
		t.Fatalf("an active list was edited: %v", err)
	}

	// Costs go up and a recipe changes: the active list gives the same prices.
	fx.exec(t, `UPDATE material_boards SET board_price=300 WHERE id=$1`, publicationBoard)
	fx.exec(t, `UPDATE board_parts SET quantity=2 WHERE module_id=$1`, publicationModule)
	if review := fx.priceReview(t, first.ID); !slices.Equal(examplePrices(review), want) || len(review.Issues) != 0 {
		t.Fatalf("an active list moved: %+v", review)
	}

	// The product is no longer the published one: the catalog goes first.
	next := fx.priceDraft(t, fx.terms())
	var notReady *application.FactoryPriceBookNotReadyError
	if _, err := fx.prices.Activate(fx.ctx, fx.reviewedPrices(t, next)); !errors.As(err, &notReady) || !slices.Equal(issueCodes(notReady.Issues), []string{"product_changed"}) {
		t.Fatalf("priced a product built another way: %v", err)
	}
	fx.exec(t, `UPDATE board_parts SET quantity=1 WHERE module_id=$1`, publicationModule)
	terms := fx.terms()
	terms.Factor, terms.Lines = nil, []domain.FactoryPriceLine{{ProductID: publicationModule, Factor: pesos(1.5)}, {ProductID: rlsOrgB, Price: pesos(1)}}
	next, err = fx.prices.UpdateDraft(fx.ctx, fx.order(next, terms))
	if err != nil || next.Revision != 2 || next.Factor != nil {
		t.Fatalf("updated = %+v %v", next, err)
	}
	if _, err := fx.prices.Activate(fx.ctx, fx.reviewedPrices(t, next)); !errors.As(err, &notReady) || !slices.Equal(issueCodes(notReady.Issues), []string{"no_rule", "not_in_catalog"}) {
		t.Fatalf("incomplete list: %v", err)
	}
	terms.Lines[1].ProductID = publicationSecond
	from := time.Now().Add(24 * time.Hour).UTC().Truncate(time.Second)
	to := from.Add(24 * time.Hour)
	terms.EffectiveFrom, terms.EffectiveTo = &from, &to
	next, err = fx.prices.UpdateDraft(fx.ctx, fx.order(next, terms))
	if err != nil {
		t.Fatal(err)
	}
	second, err := fx.prices.Activate(fx.ctx, fx.reviewedPrices(t, next))
	if err != nil || second.Version != 2 || !second.EffectiveFrom.Equal(from) || !second.EffectiveTo.Equal(to) {
		t.Fatalf("second = %+v err=%v", second, err)
	}
	if review := fx.priceReview(t, second.ID); !slices.Equal(examplePrices(review), []float64{330, 480, 330, 1}) || !review.Examples[1].BelowCost() {
		t.Fatalf("second prices = %+v", review)
	}

	retired, err := fx.prices.Retire(fx.ctx, fx.order(first, domain.FactoryPriceTerms{}))
	if err != nil || retired.Status != domain.FactoryPriceBookRetired || retired.RetireReason != "precios nuevos" {
		t.Fatalf("retired = %+v err=%v", retired, err)
	}
	if review := fx.priceReview(t, first.ID); !slices.Equal(examplePrices(review), want) {
		t.Fatalf("a retired list does not resolve: %+v", review)
	}

	// Neither an old version of the catalog nor a validity already over.
	late := fx.terms()
	past := time.Now().Add(-time.Hour)
	late.EffectiveTo = &past
	third := fx.priceDraft(t, late)
	if _, err := fx.catalog.Retire(fx.ctx, fx.command(fx.published)); err != nil {
		t.Fatal(err)
	}
	if _, err := fx.prices.Activate(fx.ctx, fx.reviewedPrices(t, third)); !errors.As(err, &notReady) || !slices.Equal(issueCodes(notReady.Issues), []string{"catalog_not_offered", "validity_over"}) {
		t.Fatalf("activated over a retired catalog: %v", err)
	}

	page, err := fx.prices.List(fx.ctx, fx.actor(rlsOrgA), storage.FactoryPriceBookQuery{Limit: 2})
	if err != nil || len(page.Items) != 2 || page.Items[0].ID != third.ID || page.NextCursor == "" {
		t.Fatalf("page = %+v err=%v", page, err)
	}
	page, err = fx.prices.List(fx.ctx, fx.actor(rlsOrgA), storage.FactoryPriceBookQuery{Limit: 2, Cursor: page.NextCursor})
	if err != nil || len(page.Items) != 1 || page.Items[0].ID != first.ID || page.NextCursor != "" {
		t.Fatalf("last page = %+v err=%v", page, err)
	}

	var events, details string
	if err := fx.admin.QueryRow(fx.ctx, `SELECT string_agg(event_type || COALESCE(details->>'version', ''), ' ' ORDER BY created_at, id), string_agg(details::text, ' ')
		FROM security_audit_events WHERE organization_id=$1 AND event_type LIKE 'factory_price_book_%'`, rlsOrgA).Scan(&events, &details); err != nil {
		t.Fatal(err)
	}
	if want := strings.ReplaceAll("P_draft_created P_activated1 P_draft_created P_draft_updated P_draft_updated P_activated2 P_retired1 P_draft_created", "P", "factory_price_book"); events != want {
		t.Fatalf("events = %s", events)
	}
	if strings.Contains(details, "555") || strings.Contains(details, "factor") {
		t.Fatalf("the history carries prices: %s", details)
	}
}

func TestFactoryPriceBookBelongsToTheFactory(t *testing.T) {
	fx := newPriceBookFixture(t)
	active := fx.activatePrices(t, fx.terms())
	fx.activate(t)
	for _, organization := range []string{rlsOrgB, rlsOrgC} {
		if _, err := fx.prices.Get(fx.ctx, fx.actor(organization), active.ID); !errors.Is(err, storage.ErrFactoryPriceBookNotFound) {
			t.Errorf("%s read another price list: %v", organization, err)
		}
		if out, err := fx.prices.Review(fx.ctx, fx.actor(organization), active.ID); out != nil || !errors.Is(err, storage.ErrFactoryPriceBookNotFound) {
			t.Errorf("%s read another review: %v", organization, err)
		}
		cmd := fx.order(active, domain.FactoryPriceTerms{})
		cmd.RelationshipActor = fx.actor(organization)
		if _, err := fx.prices.Retire(fx.ctx, cmd); err == nil {
			t.Errorf("%s retired another price list", organization)
		}
	}
	cmd := fx.order(nil, fx.terms())
	cmd.RelationshipActor = fx.actor(rlsOrgB)
	if _, err := fx.prices.CreateDraft(fx.ctx, cmd); !errors.Is(err, application.ErrFactoryPriceBookNotAFactory) {
		t.Fatalf("a store kept wholesale prices: %v", err)
	}
	// Another factory cannot price this catalog, nor a draft of its own.
	cmd.RelationshipActor = fx.actor(rlsOrgC)
	if _, err := fx.prices.CreateDraft(fx.ctx, cmd); !errors.Is(err, storage.ErrCatalogPublicationNotFound) {
		t.Fatalf("priced another catalog: %v", err)
	}
	terms := fx.terms()
	terms.PublicationID = fx.draft(t, publicationModule).ID
	if _, err := fx.prices.CreateDraft(fx.ctx, fx.order(nil, terms)); !errors.Is(err, storage.ErrCatalogPublicationNotFound) {
		t.Fatalf("priced a catalog nobody published: %v", err)
	}
}

// The rules hold for statements written by hand under the application's role.
func TestFactoryPriceBookDirectSQL(t *testing.T) {
	fx := newPriceBookFixture(t)
	active := fx.activatePrices(t, fx.terms())
	draft := fx.priceDraft(t, fx.terms())
	basis := `INSERT INTO factory_price_book_bases (organization_id, price_book_id, basis) VALUES ('` + rlsOrgA + `', $1, '{}')`
	for name, tc := range map[string]struct {
		organization, user, sql, id, code string
	}{
		"change an active factor":   {rlsOrgA, rlsUserA, `UPDATE factory_price_books SET factor=9, revision=revision+1 WHERE id=$1`, active.ID, "23514"},
		"retire changing the lines": {rlsOrgA, rlsUserA, `UPDATE factory_price_books SET status='retired', retire_reason='x', lines='[]', revision=revision+1 WHERE id=$1`, active.ID, "42501"},
		"retire without a reason":   {rlsOrgA, rlsUserA, `UPDATE factory_price_books SET status='retired', revision=revision+1 WHERE id=$1`, active.ID, "23514"},
		"back to draft":             {rlsOrgA, rlsUserA, `UPDATE factory_price_books SET status='draft', revision=revision+1 WHERE id=$1`, active.ID, "23514"},
		"choose the number":         {rlsOrgA, rlsUserA, `UPDATE factory_price_books SET version=9, revision=revision+1 WHERE id=$1`, active.ID, "42501"},
		"skip the revision":         {rlsOrgA, rlsUserA, `UPDATE factory_price_books SET notes='x' WHERE id=$1`, draft.ID, "23514"},
		"activate without costs":    {rlsOrgA, rlsUserA, `UPDATE factory_price_books SET status='active', basis_fingerprint='x', revision=revision+1 WHERE id=$1`, draft.ID, "23514"},
		"delete a price list":       {rlsOrgA, rlsUserA, `DELETE FROM factory_price_books WHERE id=$1`, active.ID, "42501"},
		"costs for an active list":  {rlsOrgA, rlsUserA, basis, active.ID, "42501"},
		"edit the costs":            {rlsOrgA, rlsUserA, `UPDATE factory_price_book_bases SET basis='{}' WHERE price_book_id=$1`, active.ID, "42501"},
		"delete the costs":          {rlsOrgA, rlsUserA, `DELETE FROM factory_price_book_bases WHERE price_book_id=$1`, active.ID, "42501"},
		"costs from a store":        {rlsOrgB, rlsUserB, basis, draft.ID, "42501"},
		"a store starts a draft": {rlsOrgB, rlsUserB, `INSERT INTO factory_price_books (organization_id, publication_id, name, currency)
			VALUES ('` + rlsOrgB + `', $1, 'x', 'MXN')`, fx.published.ID, "23514"},
		"another factory prices this catalog": {rlsOrgC, rlsUserC, `INSERT INTO factory_price_books (organization_id, publication_id, name, currency)
			VALUES ('` + rlsOrgC + `', $1, 'x', 'MXN')`, fx.published.ID, "23503"},
	} {
		withRLSActor(t, fx.app, tc.organization, tc.user, func(tx pgx.Tx) {
			_, err := tx.Exec(fx.ctx, tc.sql, tc.id)
			var pgErr *pgconn.PgError
			if !errors.As(err, &pgErr) || pgErr.Code != tc.code {
				t.Errorf("%s = %v want %s", name, err, tc.code)
			}
		})
	}
	// With its costs in place, the lines still have to be complete and valid.
	for name, set := range map[string]string{
		"a product twice":       `lines=lines || lines`,
		"factor and price":      `lines='[{"product_id":"` + publicationSecond + `","factor":1,"price":1}]'`,
		"a price of zero":       `lines='[{"product_id":"` + publicationSecond + `","price":0}]'`,
		"another product":       `lines='[{"product_id":"` + rlsOrgB + `","price":1}]'`,
		"a line without id":     `lines='[{"price":1}]'`,
		"products without rule": `factor=NULL`,
		"validity over":         `effective_to=NOW() - interval '1 hour'`,
	} {
		withRLSActor(t, fx.app, rlsOrgA, rlsUserA, func(tx pgx.Tx) {
			if _, err := tx.Exec(fx.ctx, basis, draft.ID); err != nil {
				t.Fatal(err)
			}
			_, err := tx.Exec(fx.ctx, `UPDATE factory_price_books SET status='active', basis_fingerprint='x', revision=revision+1, `+set+` WHERE id=$1`, draft.ID)
			var pgErr *pgconn.PgError
			if !errors.As(err, &pgErr) || pgErr.Code != "23514" || !strings.Contains(pgErr.Message, "price book") {
				t.Errorf("%s = %v", name, err)
			}
		})
	}
	for _, reader := range [][2]string{{rlsOrgB, rlsUserB}, {rlsOrgC, rlsUserC}} {
		withRLSActor(t, fx.app, reader[0], reader[1], func(tx pgx.Tx) {
			var visible int
			if err := tx.QueryRow(fx.ctx, `SELECT (SELECT count(*) FROM factory_price_books) + (SELECT count(*) FROM factory_price_book_bases)`).Scan(&visible); err != nil || visible != 0 {
				t.Fatalf("%s sees %d rows, err=%v", reader[0], visible, err)
			}
		})
	}
}

func TestFactoryPriceBookConcurrency(t *testing.T) {
	fx := newPriceBookFixture(t)
	race := func(expected error, run func() error) (won int) {
		var wg sync.WaitGroup
		results := make([]error, 6)
		for i := range results {
			wg.Add(1)
			go func() { defer wg.Done(); results[i] = run() }()
		}
		wg.Wait()
		for _, err := range results {
			if err == nil {
				won++
			} else if !errors.Is(err, expected) {
				t.Errorf("race: %v", err)
			}
		}
		return won
	}
	if won := race(storage.ErrFactoryPriceBookDraftExists, func() error {
		_, err := fx.prices.CreateDraft(fx.ctx, fx.order(nil, fx.terms()))
		return err
	}); won != 1 {
		t.Fatalf("%d drafts won", won)
	}
	page, err := fx.prices.List(fx.ctx, fx.actor(rlsOrgA), storage.FactoryPriceBookQuery{Limit: 10})
	if err != nil || len(page.Items) != 1 {
		t.Fatalf("page = %+v err=%v", page, err)
	}
	cmd := fx.reviewedPrices(t, &page.Items[0])
	won := race(storage.ErrVersionConflict, func() error { _, err := fx.prices.Activate(fx.ctx, cmd); return err })
	var version, bases, events int
	if err := fx.admin.QueryRow(fx.ctx, `SELECT (SELECT max(version) FROM factory_price_books), (SELECT count(*) FROM factory_price_book_bases),
		(SELECT count(*) FROM security_audit_events WHERE event_type='factory_price_book_activated')`).Scan(&version, &bases, &events); err != nil {
		t.Fatal(err)
	}
	if won != 1 || version != 1 || bases != 1 || events != 1 {
		t.Fatalf("won=%d version=%d bases=%d events=%d", won, version, bases, events)
	}
}

// Without its evidence, nothing is activated.
func TestFactoryPriceBookFailsWhole(t *testing.T) {
	fx := newPriceBookFixture(t)
	draft := fx.priceDraft(t, fx.terms())
	cmd := fx.reviewedPrices(t, draft)
	fx.exec(t, `CREATE FUNCTION refuse_price_audit() RETURNS TRIGGER LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'no audit'; END $$`)
	fx.exec(t, `CREATE TRIGGER refuse_price_audit BEFORE INSERT ON security_audit_events FOR EACH ROW EXECUTE FUNCTION refuse_price_audit()`)
	if _, err := fx.prices.Activate(fx.ctx, cmd); err == nil {
		t.Fatal("activated without evidence")
	}
	var status string
	var bases int
	if err := fx.admin.QueryRow(fx.ctx, `SELECT status, (SELECT count(*) FROM factory_price_book_bases) FROM factory_price_books WHERE id=$1`, draft.ID).Scan(&status, &bases); err != nil || status != "draft" || bases != 0 {
		t.Fatalf("half an activation: %s %d %v", status, bases, err)
	}
	fx.exec(t, `DROP TRIGGER refuse_price_audit ON security_audit_events`)
	if out, err := fx.prices.Activate(fx.ctx, cmd); err != nil || out.Version != 1 {
		t.Fatalf("retry = %+v %v", out, err)
	}
}

func TestFactoryPriceBooksMigration(t *testing.T) {
	pool := multiOrgFreshMigrationDB(t)
	ctx := context.Background()
	identityApplyThrough(t, pool, 224)
	up, down := "000225_factory_price_books.up.sql", "000225_factory_price_books.down.sql"
	applyMigrationFile(t, pool, up)
	applyMigrationFile(t, pool, down)
	var left int
	if err := pool.QueryRow(ctx, `SELECT (SELECT count(*) FROM pg_class WHERE relname LIKE 'factory_price_book%')
		+ (SELECT count(*) FROM pg_proc WHERE proname LIKE 'guard_factory_price_book%')
		+ (SELECT count(*) FROM rls_policy_inventory WHERE table_name LIKE 'factory_price_book%')`).Scan(&left); err != nil || left != 0 {
		t.Fatalf("the way back left %d objects, err=%v", left, err)
	}
	applyMigrationFile(t, pool, up)
	const factory = "a0000000-0000-0000-0000-000000000001"
	for _, sql := range []string{
		`INSERT INTO organizations (id, name, slug, type, status) VALUES ('` + factory + `', 'F', 'f', 'factory', 'provisioning')`,
		`INSERT INTO catalog_publications (organization_id) VALUES ('` + factory + `')`,
		`INSERT INTO factory_price_books (organization_id, publication_id, name, currency) SELECT organization_id, id, 'Lista', 'MXN' FROM catalog_publications`,
	} {
		if _, err := pool.Exec(ctx, sql); err != nil {
			t.Fatal(err)
		}
	}
	raw, err := os.ReadFile("../../db/migration/" + down)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, string(raw)); err == nil || !strings.Contains(err.Error(), "cannot roll back 000225") {
		t.Fatalf("rolled back over facts: %v", err)
	}
}
