package storage_test

import (
	"context"
	"errors"
	"os"
	"strings"
	"sync"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"github.com/tiagofur/muebles-backend/internal/application"
	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/storage"
)

// Descuentos de una tienda sobre lo que cotizó (#455), con PostgreSQL real y el
// rol de la aplicación.

const discountSeller = "54000000-0000-0000-0000-0000000000f1"

type quoteDiscountFixture struct {
	*quotePriceFixture
	discounts *application.QuoteDiscountService
	projectID string
	quoteID   string
}

var (
	sells   = []domain.UserRole{domain.RoleVendedor}
	manages = []domain.UserRole{domain.RoleGerenteVentas}
	runs    = []domain.UserRole{domain.RoleAdmin}
)

// Sellers give up to 5 %, sales management up to 15 %. The quote has two BJ-60
// at 328.8, one BJ-80 at 1110 and 250 of fixed labor: 2017.6.
func newQuoteDiscountFixture(t *testing.T) *quoteDiscountFixture {
	t.Helper()
	fx := &quoteDiscountFixture{quotePriceFixture: newQuotePriceFixture(t)}
	fx.discounts = application.NewQuoteDiscountService(fx.store)
	fx.exec(t, `INSERT INTO users (id, email, normalized_email, password_hash, name, account_status) VALUES ($1, 'vende@example.test', 'vende@example.test', 'x', 'Quien Vende', 'active')`, discountSeller)
	fx.exec(t, `INSERT INTO memberships (organization_id, user_id, roles, status) VALUES ($1, $2, '{vendedor}', 'active')`, rlsOrgC, discountSeller)
	fx.must(t, fx.buys(0, domain.PartnerPriceTerms{PriceBookID: fx.book.ID}))
	fx.must(t, fx.sells(0, domain.StoreRetailTerms{Currency: "MXN", MarkupPercent: 100, TaxPercent: 16, SellerDiscountPercent: 5, ManagerDiscountPercent: 15}))
	fx.projectID, fx.quoteID = fx.newQuote(t)
	return fx
}

func (fx *quoteDiscountFixture) newQuote(t *testing.T) (string, string) {
	t.Helper()
	fx.number++
	id := fx.project(t, fx.number, rlsOrgA, "BJ-60", "BJ-60", "BJ-80")
	fx.exec(t, `UPDATE projects SET labor_fixed_cost=250 WHERE id=$1`, id)
	return id, fx.mustQuote(t, id)
}

func (fx *quoteDiscountFixture) command(user string, roles []domain.UserRole, percent float64, reason string) application.QuoteDiscountCommand {
	return application.QuoteDiscountCommand{RelationshipActor: application.RelationshipActor{UserID: user, OrganizationID: rlsOrgC, RequestID: "discount"},
		Roles: roles, ProjectID: fx.projectID, QuoteRevisionID: fx.quoteID, Percent: percent, Reason: reason}
}

func (fx *quoteDiscountFixture) decision(user string, roles []domain.UserRole, id, note string) application.QuoteDiscountDecision {
	return application.QuoteDiscountDecision{RelationshipActor: application.RelationshipActor{UserID: user, OrganizationID: rlsOrgC, RequestID: "discount"},
		Roles: roles, DiscountID: id, Note: note}
}

func (fx *quoteDiscountFixture) last(t *testing.T) domain.QuoteRevisionDetail {
	t.Helper()
	all := fx.revisions(t, rlsOrgC, fx.projectID)
	return all[len(all)-1]
}

func (fx *quoteDiscountFixture) events(t *testing.T, event string) int {
	t.Helper()
	var count int
	fx.must(t, fx.admin.QueryRow(fx.ctx, `SELECT count(*) FROM security_audit_events WHERE event_type=$1 AND organization_id=$2`, event, rlsOrgC).Scan(&count))
	return count
}

func (fx *quoteDiscountFixture) states(t *testing.T, user string, roles []domain.UserRole, state string) string {
	t.Helper()
	out := []string{}
	fx.in(t, rlsOrgC, func(ctx context.Context) {
		page, err := fx.discounts.List(ctx, user, roles, storage.QuoteDiscountQuery{State: state, Limit: 20})
		if err != nil {
			t.Error(err)
			return
		}
		for _, item := range page.Items {
			out = append(out, string(item.State))
		}
	})
	return strings.Join(out, " ")
}

func TestQuoteDiscountWithinTheLimit(t *testing.T) {
	fx := newQuoteDiscountFixture(t)
	first := fx.last(t)
	if first.CommercialSnapshot.Breakdown.SalePrice != 2017.6 {
		t.Fatalf("quoted at %v", first.CommercialSnapshot.Breakdown.SalePrice)
	}
	preview, err := fx.discounts.Preview(fx.ctx, fx.command(discountSeller, sells, 5, ""))
	if err != nil || preview.Limit != 5 || preview.NeedsApproval() || preview.Terms != (domain.QuoteDiscountTerms{Percent: 5, Currency: "MXN", CurrentTotal: 2017.6, FullTotal: 2017.6, Total: 1929.22}) {
		t.Fatalf("preview = %+v %v", preview, err)
	}
	if preview, err = fx.discounts.Preview(fx.ctx, fx.command(discountSeller, sells, 5.01, "")); err != nil || !preview.NeedsApproval() {
		t.Fatalf("preview over the limit = %+v %v", preview, err)
	}
	if len(fx.revisions(t, rlsOrgC, fx.projectID)) != 1 {
		t.Fatal("a preview wrote a quote")
	}

	// What both sides charge changes, and the discount still is over what was quoted.
	fx.must(t, fx.buys(1, domain.PartnerPriceTerms{PriceBookID: fx.book.ID, DiscountPercent: 50}))
	fx.must(t, fx.sells(1, domain.StoreRetailTerms{Currency: "MXN", MarkupPercent: 0, SellerDiscountPercent: 5, ManagerDiscountPercent: 15}))
	out, err := fx.discounts.Apply(fx.ctx, fx.command(discountSeller, sells, 5, ""))
	if err != nil || out.Revision == nil || out.Request != nil || out.Revision.Status != "draft" || out.Revision.SourceType != "discount" || out.Revision.BaseQuoteRevisionID != fx.quoteID {
		t.Fatalf("discount = %+v %v", out, err)
	}
	got := fx.last(t)
	// 2 × 312.36 + 1054.5 + 250: each price is rounded to cents.
	if got.CommercialSnapshot.Breakdown.SalePrice != 1929.22 || *got.CommercialSnapshot.Retail != (domain.QuoteCommercialRetail{PolicyVersion: 1, TaxPercent: 16, DiscountPercent: 5, DiscountAmount: 88.38}) ||
		len(got.Items) != 3 || len(got.Catalog.Units) != 3 || got.Prices.Retail.Version != 1 || got.Prices.Purchase.Version != 1 || *got.Prices.RetailTotal() != 1767.6 {
		t.Fatalf("discounted = %+v %+v %+v", got.CommercialSnapshot.Breakdown, got.CommercialSnapshot.Retail, got.Prices)
	}
	if again := fx.revisions(t, rlsOrgC, fx.projectID)[0]; again.CommercialSnapshot.Breakdown.SalePrice != 2017.6 {
		t.Errorf("the source moved: %+v", again.CommercialSnapshot.Breakdown)
	}
	for _, theirs := range fx.revisions(t, rlsOrgA, fx.projectID) {
		if theirs.CommercialSnapshot.Retail != nil || theirs.CommercialSnapshot.Breakdown.SalePrice != 0 {
			t.Errorf("the factory reads %+v", theirs.CommercialSnapshot)
		}
	}

	if _, err := fx.discounts.Apply(fx.ctx, fx.command(discountSeller, sells, 4, "")); !errors.Is(err, domain.ErrQuoteDiscountStale) {
		t.Fatalf("over an earlier quote: %v", err)
	}
	// Another discount replaces it, and 0 takes it away.
	fx.quoteID = out.Revision.ID
	if _, err := fx.discounts.Apply(fx.ctx, fx.command(discountSeller, sells, 5, "")); !errors.Is(err, domain.ErrQuoteDiscountNoChange) {
		t.Fatalf("the same discount: %v", err)
	}
	if out, err = fx.discounts.Apply(fx.ctx, fx.command(rlsUserC, manages, 10, "")); err != nil || out.Terms.CurrentTotal != 1929.22 || out.Terms.FullTotal != 2017.6 || out.Terms.Total != 1840.84 {
		t.Fatalf("second discount = %+v %v", out, err)
	}
	fx.quoteID = out.Revision.ID
	if out, err = fx.discounts.Apply(fx.ctx, fx.command(discountSeller, sells, 0, "")); err != nil || out.Terms.Total != 2017.6 || fx.last(t).CommercialSnapshot.Retail.DiscountAmount != 0 {
		t.Fatalf("without discount = %+v %v", out, err)
	}
	if got := fx.events(t, "quote_discount_applied"); got != 3 {
		t.Errorf("%d events", got)
	}
}

// Taking the discount away is not a change of prices.
func TestPriceRefreshOfADiscount(t *testing.T) {
	fx := newQuoteDiscountFixture(t)
	fx.projectID = fx.piece(t, "BJ-60")
	fx.quoteID = fx.mustQuote(t, fx.projectID)
	out, err := fx.discounts.Apply(fx.ctx, fx.command(discountSeller, sells, 5, ""))
	fx.must(t, err)
	fx.changeStatus(t, out.Revision.ID, "published")
	refresh := func() (*storage.PriceRefreshQuoteResult, error) {
		var result *storage.PriceRefreshQuoteResult
		err := fx.store.WithinTenantTx(fx.ctx, storage.TenantActor{UserID: rlsUserC, OrganizationID: rlsOrgC}, func(ctx context.Context) (err error) {
			result, err = fx.store.PriceRefreshQuoteRevision(ctx, storage.PriceRefreshQuoteCommand{ProjectID: fx.projectID, BaseQuoteRevisionID: out.Revision.ID, ActorUserID: rlsUserC})
			return err
		})
		return result, err
	}
	if _, err := refresh(); !errors.Is(err, domain.ErrPriceRefreshNoChange) {
		t.Fatalf("refresh of the same prices: %v", err)
	}
	fx.must(t, fx.sells(1, domain.StoreRetailTerms{Currency: "MXN", MarkupPercent: 50}))
	result, err := refresh()
	if err != nil || result.PreviousSaleTotal != 312.36 || result.NewSaleTotal != 246.6 || result.Revision.CommercialSnapshot.Retail.DiscountPercent != 0 {
		t.Fatalf("refresh = %+v %v", result, err)
	}
}

func TestQuoteDiscountRefusals(t *testing.T) {
	fx := newQuoteDiscountFixture(t)
	if _, err := fx.discounts.Apply(fx.ctx, fx.command(discountSeller, sells, 100, "x")); !errors.Is(err, domain.ErrInvalidQuoteDiscount) {
		t.Errorf("free: %v", err)
	}
	if _, err := fx.discounts.Apply(fx.ctx, fx.command(discountSeller, sells, 30, "  ")); !errors.Is(err, domain.ErrQuoteDiscountNeedsReason) {
		t.Errorf("without a reason: %v", err)
	}
	factory := fx.command(rlsUserA, runs, 5, "")
	factory.OrganizationID = rlsOrgA
	if _, err := fx.discounts.Apply(fx.ctx, factory); !errors.Is(err, domain.ErrFurnitureInstanceProjectNotWritable) {
		t.Errorf("the factory: %v", err)
	}
	stranger := fx.command(rlsUserB, runs, 5, "")
	stranger.OrganizationID = rlsOrgB
	if _, err := fx.discounts.Apply(fx.ctx, stranger); !errors.Is(err, domain.ErrQuoteRevisionNotFound) {
		t.Errorf("another workshop: %v", err)
	}
	// An expired quote gets new prices first.
	fx.changeStatus(t, fx.quoteID, "published")
	fx.exec(t, `ALTER TABLE quote_revisions DISABLE TRIGGER USER`)
	fx.exec(t, `UPDATE quote_revisions SET valid_until=CURRENT_DATE - 3 WHERE id=$1`, fx.quoteID)
	if _, err := fx.discounts.Apply(fx.ctx, fx.command(discountSeller, sells, 5, "")); !errors.Is(err, domain.ErrQuoteRevisionExpired) {
		t.Errorf("expired: %v", err)
	}
	fx.exec(t, `UPDATE quote_revisions SET valid_until=NULL WHERE id=$1`, fx.quoteID)
	fx.exec(t, `ALTER TABLE quote_revisions ENABLE TRIGGER USER`)
	fx.relationship = &fx.subscription.Relationship
	if _, err := fx.service.SuspendRelationship(fx.ctx, fx.latest(rlsOrgA)); err != nil {
		t.Fatal(err)
	}
	if _, err := fx.discounts.Apply(fx.ctx, fx.command(rlsUserC, runs, 5, "")); !errors.Is(err, domain.ErrQuoteDiscountNotAvailable) {
		t.Errorf("suspended: %v", err)
	}
	if got := len(fx.revisions(t, rlsOrgC, fx.projectID)); got != 1 {
		t.Errorf("%d quotes", got)
	}
}

func TestQuoteDiscountApproval(t *testing.T) {
	fx := newQuoteDiscountFixture(t)
	ask := func(percent float64) *domain.QuoteDiscountRequest {
		t.Helper()
		out, err := fx.discounts.Apply(fx.ctx, fx.command(discountSeller, sells, percent, "Cliente frecuente"))
		if err != nil || out.Request == nil || out.Revision != nil {
			t.Fatalf("ask = %+v %v", out, err)
		}
		return out.Request
	}
	request := ask(20)
	if request.State != domain.QuoteDiscountPending || request.RequestedBy != "Quien Vende" || request.Total != 1664.08 || request.CurrentTotal != 2017.6 || request.RevisionNumber != 1 {
		t.Fatalf("request = %+v", request)
	}
	if _, err := fx.discounts.Apply(fx.ctx, fx.command(discountSeller, sells, 25, "x")); !errors.Is(err, domain.ErrQuoteDiscountPending) {
		t.Fatalf("two at once: %v", err)
	}
	if got := fx.states(t, discountSeller, sells, "pending") + "/" + fx.states(t, rlsUserC, manages, "pending") + "/" + fx.states(t, rlsUserC, sells, "pending") + "/" + fx.states(t, rlsUserC, runs, "decided"); got != "pending/pending//" {
		t.Fatalf("lists = %s", got)
	}
	if _, err := fx.discounts.Approve(fx.ctx, fx.decision(discountSeller, runs, request.ID, "")); !errors.Is(err, domain.ErrQuoteDiscountOwn) {
		t.Fatalf("own discount: %v", err)
	}
	if _, err := fx.discounts.Approve(fx.ctx, fx.decision(rlsUserC, manages, request.ID, "")); !errors.Is(err, domain.ErrQuoteDiscountOverLimit) {
		t.Fatalf("over the limit of who approves: %v", err)
	}
	if _, err := fx.discounts.Cancel(fx.ctx, fx.decision(rlsUserC, runs, request.ID, "")); !errors.Is(err, domain.ErrQuoteDiscountNotFound) {
		t.Fatalf("cancel of another person: %v", err)
	}
	if _, err := fx.discounts.Reject(fx.ctx, fx.decision(rlsUserC, manages, request.ID, "")); !errors.Is(err, domain.ErrQuoteDiscountNeedsReason) {
		t.Fatalf("reject without a reason: %v", err)
	}
	approved, err := fx.discounts.Approve(fx.ctx, fx.decision(rlsUserC, runs, request.ID, "Sólo esta vez"))
	got := fx.last(t)
	if err != nil || approved.State != domain.QuoteDiscountApproved || approved.ResultQuoteRevisionID != got.ID || approved.DecisionNote != "Sólo esta vez" || approved.DecidedAt == nil ||
		got.RevisionNumber != 2 || got.CommercialSnapshot.Breakdown.SalePrice != 1664.08 {
		t.Fatalf("approved = %+v %v", approved, err)
	}
	for name, do := range map[string]func() error{
		"approve": func() error {
			_, err := fx.discounts.Approve(fx.ctx, fx.decision(rlsUserC, runs, request.ID, ""))
			return err
		},
		"reject": func() error {
			_, err := fx.discounts.Reject(fx.ctx, fx.decision(rlsUserC, runs, request.ID, "no"))
			return err
		},
		"cancel": func() error {
			_, err := fx.discounts.Cancel(fx.ctx, fx.decision(discountSeller, sells, request.ID, ""))
			return err
		},
	} {
		if err := do(); !errors.Is(err, domain.ErrQuoteDiscountDecided) {
			t.Errorf("%s again: %v", name, err)
		}
	}

	// Rejected, taken back and left behind by a later quote.
	fx.quoteID = got.ID
	rejected := ask(30)
	if out, err := fx.discounts.Reject(fx.ctx, fx.decision(rlsUserC, manages, rejected.ID, "Es mucho")); err != nil || out.State != domain.QuoteDiscountRejected || out.ResultQuoteRevisionID != "" {
		t.Fatalf("rejected = %+v %v", out, err)
	}
	cancelled := ask(31)
	if out, err := fx.discounts.Cancel(fx.ctx, fx.decision(discountSeller, sells, cancelled.ID, "")); err != nil || out.State != domain.QuoteDiscountCancelled {
		t.Fatalf("cancelled = %+v %v", out, err)
	}
	expired := ask(32)
	if _, err := fx.discounts.Apply(fx.ctx, fx.command(discountSeller, sells, 3, "")); err != nil {
		t.Fatal(err)
	}
	if _, err := fx.discounts.Approve(fx.ctx, fx.decision(rlsUserC, runs, expired.ID, "")); !errors.Is(err, domain.ErrQuoteDiscountStale) {
		t.Fatalf("a request left behind: %v", err)
	}
	if got := fx.states(t, rlsUserC, runs, "pending") + "/" + fx.states(t, discountSeller, sells, "decided"); got != "/expired cancelled rejected approved" {
		t.Fatalf("lists = %s", got)
	}
	for event, want := range map[string]int{"quote_discount_requested": 4, "quote_discount_approved": 1, "quote_discount_rejected": 1, "quote_discount_cancelled": 1, "quote_discount_applied": 1} {
		if got := fx.events(t, event); got != want {
			t.Errorf("%s = %d want %d", event, got, want)
		}
	}
}

func TestQuoteDiscountRaces(t *testing.T) {
	fx := newQuoteDiscountFixture(t)
	race := func(n int, do func(int) error) (won int, errs []error) {
		errs = make([]error, n)
		var wg sync.WaitGroup
		for i := range errs {
			wg.Add(1)
			go func() { defer wg.Done(); errs[i] = do(i) }()
		}
		wg.Wait()
		for _, err := range errs {
			if err == nil {
				won++
			}
		}
		return won, errs
	}
	won, errs := race(4, func(int) error {
		_, err := fx.discounts.Apply(fx.ctx, fx.command(discountSeller, sells, 20, "x"))
		return err
	})
	for _, err := range errs {
		if err != nil && !errors.Is(err, domain.ErrQuoteDiscountPending) {
			t.Errorf("ask: %v", err)
		}
	}
	if won != 1 {
		t.Fatalf("%d requests: %v", won, errs)
	}
	var id string
	fx.must(t, fx.admin.QueryRow(fx.ctx, `SELECT id FROM quote_discount_requests`).Scan(&id))
	won, errs = race(4, func(i int) error {
		if i == 0 {
			_, err := fx.discounts.Reject(fx.ctx, fx.decision(rlsUserC, runs, id, "no"))
			return err
		}
		_, err := fx.discounts.Approve(fx.ctx, fx.decision(rlsUserC, runs, id, ""))
		return err
	})
	for _, err := range errs {
		if err != nil && !errors.Is(err, domain.ErrQuoteDiscountDecided) {
			t.Errorf("decide: %v", err)
		}
	}
	var state string
	fx.must(t, fx.admin.QueryRow(fx.ctx, `SELECT state FROM quote_discount_requests`).Scan(&state))
	if want := map[string]int{"approved": 2, "rejected": 1}[state]; won != 1 || len(fx.revisions(t, rlsOrgC, fx.projectID)) != want {
		t.Fatalf("%d decisions, %s with %d quotes: %v", won, state, len(fx.revisions(t, rlsOrgC, fx.projectID)), errs)
	}

	// Without its trail there is neither quote nor request.
	fx.projectID, fx.quoteID = fx.newQuote(t)
	fx.exec(t, `CREATE FUNCTION refuse_trail() RETURNS TRIGGER LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'no trail'; END $$`)
	fx.exec(t, `CREATE TRIGGER refuse_trail BEFORE INSERT ON security_audit_events FOR EACH ROW EXECUTE FUNCTION refuse_trail()`)
	for _, percent := range []float64{5, 20} {
		if _, err := fx.discounts.Apply(fx.ctx, fx.command(discountSeller, sells, percent, "x")); err == nil {
			t.Errorf("%v %% without a trail", percent)
		}
	}
	var requests int
	fx.must(t, fx.admin.QueryRow(fx.ctx, `SELECT count(*) FROM quote_discount_requests`).Scan(&requests))
	if requests != 1 || len(fx.revisions(t, rlsOrgC, fx.projectID)) != 1 {
		t.Errorf("half a discount: %d requests", requests)
	}
}

func TestQuoteDiscountDirectSQL(t *testing.T) {
	fx := newQuoteDiscountFixture(t)
	out, err := fx.discounts.Apply(fx.ctx, fx.command(discountSeller, sells, 20, "x"))
	fx.must(t, err)
	other, otherQuote := fx.newQuote(t)
	insert := func(organization string) string {
		return `INSERT INTO quote_discount_requests (organization_id, project_id, quote_revision_id, discount_percent, reason, currency, current_total, discounted_total)
			VALUES ('` + organization + `', '` + other + `', '` + otherQuote + `', 20, 'x', 'MXN', 2, 1)`
	}
	discounted := `INSERT INTO quote_revisions (organization_id, project_id, revision_number, status, source_type, base_quote_revision_id, commercial_snapshot)
		SELECT organization_id, project_id, 2, 'draft', 'discount', id, commercial_snapshot`
	request := ` WHERE id='` + out.Request.ID + `'`
	for name, tc := range map[string]struct{ organization, user, sql, code string }{
		"the factory asks":          {rlsOrgA, rlsUserA, insert(rlsOrgA), "23514"},
		"the factory for the store": {rlsOrgA, rlsUserA, insert(rlsOrgC), "42501"},
		"born approved":             {rlsOrgC, rlsUserC, `INSERT INTO quote_discount_requests (state) VALUES ('approved')`, "42501"},
		"approve one's own":         {rlsOrgC, discountSeller, `UPDATE quote_discount_requests SET state='rejected'` + request, "42501"},
		"cancel of another":         {rlsOrgC, rlsUserC, `UPDATE quote_discount_requests SET state='cancelled'` + request, "42501"},
		"approve without a quote":   {rlsOrgC, rlsUserC, `UPDATE quote_discount_requests SET state='approved', result_quote_revision_id='` + fx.quoteID + `'` + request, "23514"},
		"change the percent":        {rlsOrgC, rlsUserC, `UPDATE quote_discount_requests SET discount_percent=1`, "42501"},
		"delete":                    {rlsOrgC, rlsUserC, `DELETE FROM quote_discount_requests`, "42501"},
		"a discount without prices": {rlsOrgC, rlsUserC, strings.Replace(discounted, ", commercial_snapshot`", "", 1) + ` - 'retail' FROM quote_revisions WHERE id='` + otherQuote + `'`, "23514"},
	} {
		withRLSActor(t, fx.app, tc.organization, tc.user, func(tx pgx.Tx) {
			_, err := tx.Exec(fx.ctx, tc.sql)
			var pgErr *pgconn.PgError
			if !errors.As(err, &pgErr) || pgErr.Code != tc.code {
				t.Errorf("%s = %v want %s", name, err, tc.code)
			}
		})
	}
	// What a discount copies is the one of its source, whatever is written.
	withRLSActor(t, fx.app, rlsOrgC, rlsUserC, func(tx pgx.Tx) {
		var id string
		fx.must(t, tx.QueryRow(fx.ctx, discounted+` FROM quote_revisions WHERE id='`+otherQuote+`' RETURNING id`).Scan(&id))
		_, err := tx.Exec(fx.ctx, `INSERT INTO quote_revision_items (organization_id, project_id, quote_revision_id, furniture_instance_id, lifecycle_status)
			SELECT organization_id, project_id, $1, furniture_instance_id, lifecycle_status FROM quote_revision_items WHERE quote_revision_id=$2`, id, otherQuote)
		fx.must(t, err)
		_, err = tx.Exec(fx.ctx, `INSERT INTO quote_revision_prices (quote_revision_id, project_id, organization_id) VALUES ($1, $2, $3)`, id, other, rlsOrgC)
		fx.must(t, err)
		_, err = tx.Exec(fx.ctx, `INSERT INTO quote_revision_price_items (quote_revision_id, furniture_instance_id, project_id, organization_id, price, list_price, purchase_price)
			SELECT $1, furniture_instance_id, project_id, organization_id, 1, 1, 1 FROM quote_revision_items WHERE quote_revision_id=$1`, id)
		fx.must(t, err)
		var total float64
		fx.must(t, tx.QueryRow(fx.ctx, `SELECT sum(price)::float8 FROM quote_revision_price_items WHERE quote_revision_id=$1`, id).Scan(&total))
		if total != 1767.6 {
			t.Errorf("copied %v", total)
		}
	})
	for organization, want := range map[string]int{rlsOrgA: 0, rlsOrgB: 0, rlsOrgC: 1} {
		withRLSActor(t, fx.app, organization, map[string]string{rlsOrgA: rlsUserA, rlsOrgB: rlsUserB, rlsOrgC: rlsUserC}[organization], func(tx pgx.Tx) {
			var visible int
			if err := tx.QueryRow(fx.ctx, `SELECT count(*) FROM quote_discount_requests`).Scan(&visible); err != nil || visible != want {
				t.Errorf("%s sees %d want %d, err=%v", organization, visible, want, err)
			}
		})
	}
	if _, err := fx.admin.Exec(fx.ctx, `DELETE FROM quote_discount_requests`); err == nil || !strings.Contains(err.Error(), "are kept") {
		t.Errorf("delete as the owner: %v", err)
	}
	raw, err := os.ReadFile("../../db/migration/000229_quote_discounts.down.sql")
	fx.must(t, err)
	if _, err := fx.admin.Exec(fx.ctx, string(raw)); err == nil || !strings.Contains(err.Error(), "cannot roll back 000229") {
		t.Fatalf("rolled back over facts: %v", err)
	}

	// The whole project leaves with its requests.
	approved, err := fx.discounts.Approve(fx.ctx, fx.decision(rlsUserC, runs, out.Request.ID, ""))
	if err != nil {
		t.Fatalf("approve: %+v %v", approved, err)
	}
	fx.exec(t, `INSERT INTO memberships (user_id, organization_id, roles, status) SELECT $1, $2, '{admin}', 'active'
		WHERE NOT EXISTS (SELECT 1 FROM memberships WHERE user_id=$1 AND organization_id=$2)`, rlsUserC, rlsOrgC)
	var membership string
	fx.must(t, fx.admin.QueryRow(fx.ctx, `SELECT id FROM memberships WHERE user_id=$1 AND organization_id=$2`, rlsUserC, rlsOrgC).Scan(&membership))
	fx.must(t, fx.store.WithinTenantTx(fx.ctx, storage.TenantActor{UserID: rlsUserC, OrganizationID: rlsOrgC, MembershipID: membership}, func(ctx context.Context) error {
		return fx.store.DeleteProject(ctx, fx.projectID)
	}))
	var left int
	if err := fx.admin.QueryRow(fx.ctx, `SELECT count(*) FROM quote_discount_requests`).Scan(&left); err != nil || left != 0 {
		t.Fatalf("left %d, err=%v", left, err)
	}
}

func TestQuoteDiscountsMigration(t *testing.T) {
	pool := multiOrgFreshMigrationDB(t)
	identityApplyThrough(t, pool, 228)
	guards := func() string {
		var out string
		if err := pool.QueryRow(context.Background(), `SELECT string_agg(md5(prosrc), ' ' ORDER BY proname) FROM pg_proc WHERE proname LIKE 'guard_quote_revision%'`).Scan(&out); err != nil {
			t.Fatal(err)
		}
		return out
	}
	before := guards()
	up, down := "000229_quote_discounts.up.sql", "000229_quote_discounts.down.sql"
	applyMigrationFile(t, pool, up)
	applyMigrationFile(t, pool, down)
	var left int
	if err := pool.QueryRow(context.Background(), `SELECT (SELECT count(*) FROM pg_class WHERE relname LIKE 'quote_discount%')
		+ (SELECT count(*) FROM pg_proc WHERE proname LIKE '%quote_discount%')
		+ (SELECT count(*) FROM rls_policy_inventory WHERE table_name LIKE 'quote_discount%')`).Scan(&left); err != nil || left != 0 || guards() != before {
		t.Fatalf("the way back left %d objects, err=%v", left, err)
	}
	applyMigrationFile(t, pool, up)
}
