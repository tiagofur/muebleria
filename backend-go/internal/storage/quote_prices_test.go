package storage_test

import (
	"context"
	"errors"
	"fmt"
	"math"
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

// Precios con los que una tienda cotiza (#455), con PostgreSQL real y el rol de
// la aplicación.

type quotePriceFixture struct {
	*quoteCatalogFixture
	partner *application.PartnerPriceService
	retail  *application.StoreRetailService
	book    *domain.FactoryPriceBook
	number  int
}

// The store C sells copies of BJ-60, whose sides grow with the width, and of
// BJ-80. The factory's board costs 100 per m² and its list says twice the cost
// plus 30 of labor for BJ-60, and 555 for BJ-80. The costs the store has in its
// own copy are absurd, so that no price can come from them.
func newQuotePriceFixture(t *testing.T) *quotePriceFixture {
	t.Helper()
	fx := &quotePriceFixture{quoteCatalogFixture: newQuoteCatalogFixture(t)}
	fx.partner, fx.retail = application.NewPartnerPriceService(fx.store), application.NewStoreRetailService(fx.store)
	fx.exec(t, `UPDATE components SET length_formula='W' WHERE code='LAT'`)
	fx.exec(t, `UPDATE board_parts SET quantity=1, length_mm=1000, width_mm=1000 WHERE organization_id = ANY($1::uuid[])`, []string{rlsOrgA, rlsOrgC})
	fx.exec(t, `INSERT INTO material_boards (code, name, width_mm, length_mm, thickness_mm, board_price, organization_id) SELECT 'NEGRO', 'Negro', 1830, 2440, 18, 1, id FROM organizations WHERE id = ANY($1::uuid[])`, []string{rlsOrgA, rlsOrgC})
	fx.exec(t, `INSERT INTO option_group_members (option_group_id, entity_id, organization_id) SELECT g.id, b.id, b.organization_id FROM option_groups g
		JOIN material_boards b ON b.organization_id=g.organization_id AND b.code='NEGRO' WHERE g.code='CUERPO' AND g.organization_id = ANY($1::uuid[])`, []string{rlsOrgA, rlsOrgC})
	fx.exec(t, `UPDATE material_boards SET width_mm=1000, length_mm=1000, waste_percent=0, board_price=CASE WHEN organization_id=$2 THEN 77777 WHEN code='NEGRO' THEN 200 ELSE 100 END
		WHERE organization_id = ANY($1::uuid[])`, []string{rlsOrgA, rlsOrgC}, rlsOrgC)
	fx.exec(t, `UPDATE modules SET base_labor_cost=30 WHERE organization_id=$1`, rlsOrgA)
	fx.exec(t, `UPDATE modules SET base_labor_cost=66666 WHERE organization_id=$1`, rlsOrgC)
	fx.use(t, fx.publish(t, publicationModule, publicationSecond))
	copies := fx.copies(t)
	if err := fx.decide(rlsOrgC, link(copies["BJ-60"]), link(copies["BJ-80"])); err != nil {
		t.Fatalf("link: %v", err)
	}
	fx.book = (&priceBookFixture{publicationFixture: fx.publicationFixture, prices: application.NewFactoryPriceBookService(fx.store), published: fx.published}).
		activatePrices(t, domain.FactoryPriceTerms{PublicationID: fx.published.ID, Name: "Distribuidores", Currency: "MXN", Factor: pesos(2),
			Lines: []domain.FactoryPriceLine{{ProductID: publicationSecond, Price: pesos(555)}}})
	return fx
}

// use moves the store to a version.
func (fx *quotePriceFixture) use(t *testing.T, published *domain.CatalogPublication) {
	t.Helper()
	out, err := fx.subscriptions.ApplyUpdate(fx.ctx, fx.by(rlsOrgC, fx.subscription, published.ID))
	if err != nil {
		t.Fatalf("use the version: %v", err)
	}
	fx.published, fx.subscription = published, out
}

func (fx *quotePriceFixture) buys(version int64, terms domain.PartnerPriceTerms) error {
	_, err := fx.partner.Assign(fx.ctx, application.PartnerPriceCommand{RelationshipActor: fx.actor(rlsOrgA),
		RelationshipID: fx.subscription.Relationship.ID, ExpectedVersion: version, Terms: terms})
	return err
}

func (fx *quotePriceFixture) sells(version int64, terms domain.StoreRetailTerms) error {
	_, err := fx.retail.Change(fx.ctx, application.StoreRetailCommand{RelationshipActor: fx.actor(rlsOrgC),
		RelationshipID: fx.subscription.Relationship.ID, ExpectedVersion: version, Terms: terms})
	return err
}

func (fx *quotePriceFixture) must(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

// piece is a new project of the store with one unit, changed by the SQL given.
func (fx *quotePriceFixture) piece(t *testing.T, code string, changes ...string) string {
	t.Helper()
	fx.number++
	id := fx.project(t, fx.number, rlsOrgA, code)
	for _, sql := range changes {
		fx.exec(t, sql, id)
	}
	return id
}

func shownPrice(price *float64, missing domain.QuotePriceGap) string {
	if price == nil {
		return string(missing)
	}
	return fmt.Sprint(*price)
}

// quoted is the last revision as "bought/sold" of each unit.
func (fx *quotePriceFixture) quoted(t *testing.T, projectID string) string {
	t.Helper()
	all := fx.revisions(t, rlsOrgC, projectID)
	prices := all[len(all)-1].Prices
	if prices == nil {
		return "none"
	}
	out := []string{}
	for _, unit := range prices.Units {
		out = append(out, shownPrice(unit.Purchase, unit.PurchaseMissing)+"/"+shownPrice(unit.Price, unit.PriceMissing))
	}
	return strings.Join(out, " ")
}

func (fx *quotePriceFixture) wants(t *testing.T, name, projectID, want string) {
	t.Helper()
	live := fx.live(t, rlsOrgC, projectID, nil)
	fx.mustQuote(t, projectID)
	if got := fx.quoted(t, projectID); got != want {
		t.Errorf("%s = %s want %s", name, got, want)
	}
	// While it was open the project said the price of its quote.
	all := fx.revisions(t, rlsOrgC, projectID)
	sold := all[len(all)-1].CommercialSnapshot
	switch atRetail := live != nil && live.Total != nil; {
	case atRetail != (sold.Retail != nil):
		t.Errorf("%s: live %+v, quoted at %+v", name, live, sold.Retail)
	case atRetail && math.Abs(*live.Total-sold.Breakdown.SalePrice) > 0.001:
		t.Errorf("%s: live %v, quoted %v", name, *live.Total, sold.Breakdown.SalePrice)
	}
}

// live is the price of a project that is still open, with changes that were
// not saved.
func (fx *quotePriceFixture) live(t *testing.T, organization, projectID string, change func(*domain.Project)) *domain.ProjectRetailSale {
	t.Helper()
	var out *domain.ProjectRetailSale
	fx.in(t, organization, func(ctx context.Context) {
		project, err := fx.store.GetProjectByID(ctx, projectID)
		if err != nil {
			t.Fatal(err)
		}
		catalog, err := fx.store.GetFullCatalog(ctx)
		if err != nil {
			t.Fatal(err)
		}
		if err := fx.store.MarkDesignDimsAuthoritative(ctx, project); err != nil {
			t.Fatal(err)
		}
		if change != nil {
			change(project)
		}
		if out, err = fx.store.PriceProjectAtRetail(ctx, *project, catalog); err != nil {
			t.Fatalf("live price: %v", err)
		}
	})
	return out
}

const (
	preset45   = `UPDATE project_items SET measure_preset_id=(SELECT p.id FROM module_presets p WHERE p.module_id=project_items.module_id AND p.name='45') WHERE project_id=$1`
	custom700  = `UPDATE project_items SET custom_dims='{"widthMm":700,"heightMm":720,"depthMm":560}' WHERE project_id=$1`
	blackBoard = `UPDATE project_item_choices SET choice_entity_id=(SELECT id FROM material_boards WHERE organization_id=project_item_choices.organization_id AND code='NEGRO')
		WHERE project_item_id IN (SELECT id FROM project_items WHERE project_id=$1)`
)

func TestStoreQuotePricesFollowTheUnit(t *testing.T) {
	fx := newQuotePriceFixture(t)
	fx.wants(t, "before anyone decides", fx.piece(t, "BJ-60"), "none")
	fx.must(t, fx.buys(0, domain.PartnerPriceTerms{PriceBookID: fx.book.ID, DiscountPercent: 10}))
	fx.wants(t, "without retail prices", fx.piece(t, "BJ-60"), "147.96/no_retail_prices")
	fx.must(t, fx.sells(0, domain.StoreRetailTerms{Currency: "MXN", MarkupPercent: 50, TaxPercent: 16}))
	// 2 × 100 × (two sides of width × 0.56 m) + 30, less 10 %, plus 50 %.
	fx.wants(t, "60 wide", fx.piece(t, "BJ-60"), "147.96/221.94")
	fx.wants(t, "45 wide", fx.piece(t, "BJ-60", preset45), "117.72/176.58")
	fx.wants(t, "70 wide", fx.piece(t, "BJ-60", custom700), "168.12/252.18")
	fx.wants(t, "the other board", fx.piece(t, "BJ-60", blackBoard), "268.92/403.38")
	fx.wants(t, "a fixed price", fx.piece(t, "BJ-80"), "499.5/749.25")

	// The price the store wrote covers the published measures and no others.
	set := func(version int64, price float64, currency string) {
		t.Helper()
		if _, err := fx.subscriptions.SetProduct(fx.ctx, fx.product(rlsOrgC, fx.subscription.ID, version, domain.StoreCatalogOverlay{RetailPrice: &price, RetailCurrency: currency})); err != nil {
			t.Fatal(err)
		}
	}
	set(0, 800, "MXN")
	fx.wants(t, "written by the store", fx.piece(t, "BJ-60", preset45), "117.72/800")
	fx.wants(t, "written, special measures", fx.piece(t, "BJ-60", custom700), "168.12/252.18")
	set(1, 800, "USD")
	fx.wants(t, "written in dollars", fx.piece(t, "BJ-60"), "147.96/other_currency")
	set(2, 800, "MXN")

	// What was not published has no price and stops nothing.
	own := domain.StoreCatalogCopyDecision{ModuleID: fx.copies(t)["BJ-80"].ModuleID, Decision: domain.CatalogCopyOwn, Version: fx.copies(t)["BJ-80"].Version}
	fx.must(t, fx.decide(rlsOrgC, own))
	mixed := fx.piece(t, "BJ-60")
	fx.exec(t, `INSERT INTO project_items (project_id, module_id, quantity, organization_id) SELECT $1, id, 2, organization_id FROM modules WHERE organization_id=$2 AND code='BJ-80'`, mixed, rlsOrgC)
	fx.exec(t, `INSERT INTO project_item_choices (project_item_id, option_group_code, choice_entity_id, organization_id) SELECT i.id, 'CUERPO', b.id, b.organization_id
		FROM project_items i JOIN material_boards b ON b.organization_id=i.organization_id AND b.code='BLANCO' JOIN modules m ON m.id=i.module_id WHERE i.project_id=$1 AND m.code='BJ-80'`, mixed)
	fx.mustQuote(t, mixed)
	prices := fx.revisions(t, rlsOrgC, mixed)[0].Prices
	gaps := 0
	for _, unit := range prices.Units {
		if unit.PurchaseMissing == domain.QuotePriceNotInCatalog && unit.PriceMissing == domain.QuotePriceNotInCatalog {
			gaps++
		}
	}
	if len(prices.Units) != 3 || gaps != 2 || prices.PurchaseTotal() != nil || prices.RetailTotal() != nil {
		t.Errorf("mixed = %+v", prices)
	}
	// Work the store makes by itself has no factory.
	fx.number++
	fx.wants(t, "own work", fx.project(t, fx.number, rlsOrgC, "BJ-60"), "none")

	// The factory stops giving prices: the store still has the one it wrote.
	fx.must(t, fx.buys(1, domain.PartnerPriceTerms{}))
	fx.wants(t, "without the factory's prices", fx.piece(t, "BJ-60"), "no_purchase_price/800")
	fx.must(t, fx.buys(2, domain.PartnerPriceTerms{PriceBookID: fx.book.ID}))
	fx.relationship = &fx.subscription.Relationship
	if _, err := fx.service.SuspendRelationship(fx.ctx, fx.latest(rlsOrgA)); err != nil {
		t.Fatalf("suspend: %v", err)
	}
	fx.wants(t, "suspended", fx.piece(t, "BJ-60"), "none")
}

// What the list of the factory does not cover is asked to the factory.
func TestStoreQuotePricesOutsideTheList(t *testing.T) {
	fx := newQuotePriceFixture(t)
	fixed := (&priceBookFixture{publicationFixture: fx.publicationFixture, prices: application.NewFactoryPriceBookService(fx.store), published: fx.published}).
		activatePrices(t, domain.FactoryPriceTerms{PublicationID: fx.published.ID, Name: "Fijos", Currency: "MXN", Lines: []domain.FactoryPriceLine{{ProductID: publicationModule, Price: pesos(400)}, {ProductID: publicationSecond, Price: pesos(500)}}})
	fx.must(t, fx.buys(0, domain.PartnerPriceTerms{PriceBookID: fixed.ID}))
	fx.must(t, fx.sells(0, domain.StoreRetailTerms{Currency: "MXN", MarkupPercent: 50}))
	fx.wants(t, "published measures", fx.piece(t, "BJ-60", preset45), "400/600")
	fx.wants(t, "special measures", fx.piece(t, "BJ-60", custom700), "needs_factory_quote/needs_factory_quote")
	// The store updates to a version the list was not made for.
	fx.exec(t, `UPDATE modules SET width_mm=610, version=version+1 WHERE organization_id = ANY($1::uuid[]) AND code='BJ-60'`, []string{rlsOrgA, rlsOrgC})
	fx.use(t, fx.publish(t, publicationModule))
	fx.wants(t, "changed since the list", fx.piece(t, "BJ-60"), "no_purchase_price/no_purchase_price")
}

func TestStoreQuotePricesNeverMove(t *testing.T) {
	fx := newQuotePriceFixture(t)
	fx.must(t, fx.buys(0, domain.PartnerPriceTerms{PriceBookID: fx.book.ID, VisibleToSellers: true, TaxIncluded: false}))
	sale := domain.StorePromotion{Name: "Invierno", DiscountPercent: 10, StartsAt: time.Now().Add(-time.Hour), EndsAt: time.Now().Add(time.Hour)}
	fx.must(t, fx.sells(0, domain.StoreRetailTerms{Currency: "MXN", MarkupPercent: 100, TaxPercent: 16, Promotions: []domain.StorePromotion{sale}}))
	projectID := fx.project(t, 1, rlsOrgA, "BJ-60", "BJ-60")
	quoteID := fx.mustQuote(t, projectID)
	first := fx.revisions(t, rlsOrgC, projectID)[0].Prices
	if first == nil || first.Purchase == nil || first.Retail == nil || first.Purchase.Version != 1 || !first.Purchase.VisibleToSellers || first.Purchase.Currency != "MXN" ||
		first.Retail.Version != 1 || first.Retail.TaxPercent != 16 || first.RelationshipID != fx.subscription.Relationship.ID || len(first.Units) != 2 {
		t.Fatalf("first = %+v", first)
	}
	// 164.4 each, twice that, less the promotion.
	unit := first.Units[0]
	if *unit.Purchase != 164.4 || *unit.ListPrice != 328.8 || *unit.Price != 295.92 || unit.PromotionName != "Invierno" || unit.PromotionPercent != 10 || unit.Fixed ||
		*first.PurchaseTotal() != 328.8 || math.Abs(*first.RetailTotal()-591.84) > 0.001 {
		t.Fatalf("unit = %+v", unit)
	}
	written := func() string {
		t.Helper()
		var out string
		if err := fx.admin.QueryRow(fx.ctx, `SELECT (SELECT row_to_json(p)::text FROM quote_revision_prices p WHERE quote_revision_id=$1)
			|| (SELECT string_agg(row_to_json(i)::text, '|' ORDER BY furniture_instance_id) FROM quote_revision_price_items i WHERE quote_revision_id=$1)`, quoteID).Scan(&out); err != nil {
			t.Fatal(err)
		}
		return out
	}
	before := written()
	fx.changeStatus(t, quoteID, "published")
	fx.must(t, fx.buys(1, domain.PartnerPriceTerms{PriceBookID: fx.book.ID, DiscountPercent: 50}))
	fx.must(t, fx.sells(1, domain.StoreRetailTerms{Currency: "MXN", MarkupPercent: 0}))
	fx.exec(t, `UPDATE material_boards SET board_price=board_price*3 WHERE organization_id=$1`, rlsOrgA)
	fx.changeStatus(t, quoteID, "accepted")
	if after := written(); after != before {
		t.Fatalf("the quote moved:\n%s\n%s", before, after)
	}
	// The next revision uses what is in force, and the first stays.
	fx.exec(t, `UPDATE material_boards SET board_price=board_price*2 WHERE organization_id=$1`, rlsOrgC)
	fx.must(t, fx.store.WithinTenantTx(fx.ctx, storage.TenantActor{UserID: rlsUserC, OrganizationID: rlsOrgC}, func(ctx context.Context) error {
		_, err := fx.store.PriceRefreshQuoteRevision(ctx, storage.PriceRefreshQuoteCommand{ProjectID: projectID, BaseQuoteRevisionID: quoteID, ActorUserID: rlsUserC})
		return err
	}))
	all := fx.revisions(t, rlsOrgC, projectID)
	if next := all[1].Prices; next == nil || next.Purchase.Version != 2 || next.Retail.Version != 2 || fx.quoted(t, projectID) != "82.2/82.2 82.2/82.2" {
		t.Fatalf("next = %s %+v", fx.quoted(t, projectID), next)
	}
	if written() != before || *all[0].Prices.Units[0].Purchase != 164.4 {
		t.Fatal("the first revision moved")
	}
	// The factory reads the quote without the prices of the store.
	for _, theirs := range fx.revisions(t, rlsOrgA, projectID) {
		if theirs.Prices != nil || theirs.Catalog == nil {
			t.Errorf("the factory reads %+v", theirs.Prices)
		}
	}
}

// #455: what the customer pays is what the store set for the public.
func TestStoreQuoteSellsAtRetailPrices(t *testing.T) {
	fx := newQuotePriceFixture(t)
	fx.must(t, fx.buys(0, domain.PartnerPriceTerms{PriceBookID: fx.book.ID}))
	calculated := fx.piece(t, "BJ-60")
	fx.mustQuote(t, calculated)
	before := fx.revisions(t, rlsOrgC, calculated)[0].CommercialSnapshot
	if before.Retail != nil || before.Breakdown.SalePrice < 60000 {
		t.Fatalf("without retail prices = %+v", before.Breakdown)
	}
	fx.must(t, fx.sells(0, domain.StoreRetailTerms{Currency: "MXN", MarkupPercent: 100, TaxPercent: 16}))
	fx.number++
	projectID := fx.project(t, fx.number, rlsOrgA, "BJ-60", "BJ-60")
	fx.exec(t, `UPDATE projects SET labor_fixed_cost=250, margin_factor=3 WHERE id=$1`, projectID)
	quoteID := fx.mustQuote(t, projectID)
	sold := fx.revisions(t, rlsOrgC, projectID)[0]
	snapshot := sold.CommercialSnapshot
	// 2 × 328.8, and the fixed labor of the project.
	if snapshot.Breakdown.SalePrice != 907.6 || snapshot.Retail == nil || *snapshot.Retail != (domain.QuoteCommercialRetail{PolicyVersion: 1, TaxPercent: 16}) ||
		*sold.Prices.RetailTotal() != 657.6 || snapshot.Breakdown.DirectCost == 0 {
		t.Fatalf("sold = %+v %+v", snapshot.Breakdown, snapshot.Retail)
	}
	for _, line := range snapshot.Lines {
		if line.Amounts.SalePrice != 328.8 {
			t.Errorf("line = %+v", line.Amounts)
		}
	}
	for _, theirs := range fx.revisions(t, rlsOrgA, projectID) {
		if !theirs.CommercialAmountsWithheld || theirs.CommercialSnapshot.Retail != nil || theirs.CommercialSnapshot.Breakdown.SalePrice != 0 {
			t.Errorf("the factory reads %+v", theirs.CommercialSnapshot)
		}
	}
	if raw := fx.revisions(t, rlsOrgC, calculated)[0].CommercialSnapshot; raw.Retail != nil || raw.Breakdown.SalePrice != before.Breakdown.SalePrice {
		t.Errorf("the earlier quote moved: %+v", raw.Breakdown)
	}

	// A preview says the new total and leaves nothing behind.
	fx.changeStatus(t, quoteID, "published")
	refresh := func(dryRun bool) (*storage.PriceRefreshQuoteResult, error) {
		var out *storage.PriceRefreshQuoteResult
		err := fx.store.WithinTenantTx(fx.ctx, storage.TenantActor{UserID: rlsUserC, OrganizationID: rlsOrgC}, func(ctx context.Context) (err error) {
			out, err = fx.store.PriceRefreshQuoteRevision(ctx, storage.PriceRefreshQuoteCommand{ProjectID: projectID, BaseQuoteRevisionID: quoteID, ActorUserID: rlsUserC, DryRun: dryRun})
			return err
		})
		return out, err
	}
	// The costs of the copy no longer decide the price.
	fx.exec(t, `UPDATE material_boards SET board_price=board_price*2 WHERE organization_id=$1`, rlsOrgC)
	if out, err := refresh(true); err != nil || out.Changed || out.NewSaleTotal != 907.6 {
		t.Fatalf("preview without a change = %+v %v", out, err)
	}
	if _, err := refresh(false); !errors.Is(err, domain.ErrPriceRefreshNoChange) {
		t.Fatalf("refresh without a change: %v", err)
	}
	fx.must(t, fx.sells(1, domain.StoreRetailTerms{Currency: "MXN", MarkupPercent: 0, TaxPercent: 16, TaxIncluded: true}))
	if out, err := refresh(true); err != nil || !out.Changed || out.PreviousSaleTotal != 907.6 || out.Revision != nil || len(fx.revisions(t, rlsOrgC, projectID)) != 1 {
		t.Fatalf("preview = %+v %v", out, err)
	}
	preview, _ := refresh(true)
	out, err := refresh(false)
	if err != nil || out.NewSaleTotal != preview.NewSaleTotal {
		t.Fatalf("refresh = %+v %v, the preview said %v", out, err, preview.NewSaleTotal)
	}
	all := fx.revisions(t, rlsOrgC, projectID)
	if len(all) != 2 || all[1].CommercialSnapshot.Retail.PolicyVersion != 2 || !all[1].CommercialSnapshot.Retail.TaxIncluded ||
		math.Abs(all[1].CommercialSnapshot.Breakdown.SalePrice-631.42) > 0.001 || out.NewSaleTotal != 631.42 || all[0].CommercialSnapshot.Breakdown.SalePrice != 907.6 {
		t.Fatalf("%d revisions, sold at %+v %+v, refresh %+v", len(all), all[len(all)-1].CommercialSnapshot.Breakdown, all[len(all)-1].CommercialSnapshot.Retail, out)
	}

	// The estimate of a design calculates, so it says that it cannot tell.
	const design = "54000000-0000-0000-0000-0000000000e1"
	fx.exec(t, `INSERT INTO designs (id, organization_id, project_id, name) VALUES ($1, $2, $3, 'Cocina')`, design, rlsOrgC, projectID)
	fx.in(t, rlsOrgC, func(ctx context.Context) {
		projection, err := fx.store.GetDesignCommercialProjection(ctx, projectID, design)
		if err != nil || projection.Amounts != nil || !slices.Contains(projection.Issues, "retail_prices_need_a_quote") {
			t.Errorf("projection = %+v %v", projection, err)
		}
	})

	// All of the quote or nothing: a unit without price leaves the calculation.
	copies := fx.copies(t)
	fx.must(t, fx.decide(rlsOrgC, domain.StoreCatalogCopyDecision{ModuleID: copies["BJ-80"].ModuleID, Decision: domain.CatalogCopyOwn, Version: copies["BJ-80"].Version}))
	fx.number++
	mixed := fx.project(t, fx.number, rlsOrgA, "BJ-60", "BJ-80")
	fx.mustQuote(t, mixed)
	if got := fx.revisions(t, rlsOrgC, mixed)[0].CommercialSnapshot; got.Retail != nil || got.Breakdown.SalePrice < 60000 {
		t.Errorf("mixed = %+v", got.Breakdown)
	}
	dollars := fx.piece(t, "BJ-60")
	fx.exec(t, `UPDATE projects SET currency='USD' WHERE id=$1`, dollars)
	fx.mustQuote(t, dollars)
	if got := fx.revisions(t, rlsOrgC, dollars)[0].CommercialSnapshot; got.Retail != nil || got.Currency != "USD" {
		t.Errorf("in dollars = %+v", got)
	}
}

func TestStoreQuotePricesDirectSQL(t *testing.T) {
	fx := newQuotePriceFixture(t)
	old := fx.piece(t, "BJ-60")
	oldID := fx.mustQuote(t, old)
	fx.must(t, fx.buys(0, domain.PartnerPriceTerms{PriceBookID: fx.book.ID}))
	fx.must(t, fx.sells(0, domain.StoreRetailTerms{Currency: "MXN", MarkupPercent: 50}))
	projectID := fx.piece(t, "BJ-60")
	fx.mustQuote(t, projectID)
	var bought, sold string
	fx.must(t, fx.admin.QueryRow(fx.ctx, `SELECT (SELECT id::text FROM partner_price_policies), (SELECT id::text FROM store_retail_policies)`).Scan(&bought, &sold))
	header := `INSERT INTO quote_revision_prices (quote_revision_id, project_id, organization_id, purchase_policy_id, retail_policy_id)
		VALUES ('` + oldID + `', '` + old + `', '` + rlsOrgC + `', '` + bought + `', '` + sold + `')`
	for name, tc := range map[string]struct{ organization, user, sql, code string }{
		"prices for an older quote": {rlsOrgC, rlsUserC, header, "23514"},
		"the factory writes them":   {rlsOrgA, rlsUserA, header, "42501"},
		"choose the version":        {rlsOrgC, rlsUserC, `INSERT INTO quote_revision_prices (purchase_version) VALUES (9)`, "42501"},
		"a unit afterwards": {rlsOrgC, rlsUserC, `INSERT INTO quote_revision_price_items (quote_revision_id, furniture_instance_id, project_id, organization_id, purchase_price, price_missing)
			SELECT quote_revision_id, furniture_instance_id, project_id, organization_id, 1, 'no_retail_prices' FROM quote_revision_price_items LIMIT 1`, "23514"},
		"change the version": {rlsOrgC, rlsUserC, `UPDATE quote_revision_prices SET purchase_version=9`, "42501"},
		"change a price":     {rlsOrgC, rlsUserC, `UPDATE quote_revision_price_items SET price=1`, "42501"},
		"delete the prices":  {rlsOrgC, rlsUserC, `DELETE FROM quote_revision_prices`, "42501"},
		"delete a price":     {rlsOrgC, rlsUserC, `DELETE FROM quote_revision_price_items`, "42501"},
	} {
		withRLSActor(t, fx.app, tc.organization, tc.user, func(tx pgx.Tx) {
			_, err := tx.Exec(fx.ctx, tc.sql)
			var pgErr *pgconn.PgError
			if !errors.As(err, &pgErr) || pgErr.Code != tc.code {
				t.Errorf("%s = %v want %s", name, err, tc.code)
			}
		})
	}
	for _, sql := range []string{`UPDATE quote_revision_prices SET purchase_version=9`, `UPDATE quote_revision_price_items SET price=1`, `DELETE FROM quote_revision_prices`} {
		if _, err := fx.admin.Exec(fx.ctx, sql); err == nil || !strings.Contains(err.Error(), "immutable") {
			t.Errorf("%s as the owner: %v", sql, err)
		}
	}
	for organization, want := range map[string]int{rlsOrgA: 0, rlsOrgB: 0, rlsOrgC: 2} {
		withRLSActor(t, fx.app, organization, map[string]string{rlsOrgA: rlsUserA, rlsOrgB: rlsUserB, rlsOrgC: rlsUserC}[organization], func(tx pgx.Tx) {
			var visible, costs int
			if err := tx.QueryRow(fx.ctx, `SELECT (SELECT count(*) FROM quote_revision_prices) + (SELECT count(*) FROM quote_revision_price_items)`).Scan(&visible); err != nil || visible != want {
				t.Errorf("%s sees %d want %d, err=%v", organization, visible, want, err)
			}
			// The costs answer to nobody once the quote is written.
			if err := tx.QueryRow(fx.ctx, `SELECT count(*) FROM quote_revisions q, quote_purchase_terms(q.id)`).Scan(&costs); err != nil || costs != 0 {
				t.Errorf("%s reads %d costs, err=%v", organization, costs, err)
			}
		})
	}

	// They leave with the whole project, and only so.
	fx.exec(t, `INSERT INTO memberships (id, user_id, organization_id, roles, status) SELECT '54000000-0000-0000-0000-0000000000d1', $1, $2, '{admin}', 'active'
		WHERE NOT EXISTS (SELECT 1 FROM memberships WHERE user_id=$1 AND organization_id=$2)`, rlsUserC, rlsOrgC)
	var membership string
	fx.must(t, fx.admin.QueryRow(fx.ctx, `SELECT id FROM memberships WHERE user_id=$1 AND organization_id=$2`, rlsUserC, rlsOrgC).Scan(&membership))
	fx.must(t, fx.store.WithinTenantTx(fx.ctx, storage.TenantActor{UserID: rlsUserC, OrganizationID: rlsOrgC, MembershipID: membership}, func(ctx context.Context) error {
		return fx.store.DeleteProject(ctx, projectID)
	}))
	var left int
	if err := fx.admin.QueryRow(fx.ctx, `SELECT (SELECT count(*) FROM quote_revision_prices) + (SELECT count(*) FROM quote_revision_price_items)`).Scan(&left); err != nil || left != 0 {
		t.Fatalf("left %d, err=%v", left, err)
	}
}

func TestStoreQuotePricesConcurrencyAndRollback(t *testing.T) {
	fx := newQuotePriceFixture(t)
	fx.must(t, fx.buys(0, domain.PartnerPriceTerms{PriceBookID: fx.book.ID}))
	fx.must(t, fx.sells(0, domain.StoreRetailTerms{Currency: "MXN", MarkupPercent: 100}))
	// Quotes while both sides change their prices: each one is whole, with the
	// price of the version it names.
	const quotes = 6
	projects := make([]string, quotes)
	for i := range projects {
		projects[i] = fx.piece(t, "BJ-60")
	}
	var wg sync.WaitGroup
	errs := make([]error, quotes+2)
	run := func(i int, do func() error) { wg.Add(1); go func() { defer wg.Done(); errs[i] = do() }() }
	for i, id := range projects {
		run(i, func() error { _, err := fx.quote(id); return err })
	}
	run(quotes, func() error {
		return fx.buys(1, domain.PartnerPriceTerms{PriceBookID: fx.book.ID, DiscountPercent: 50})
	})
	run(quotes+1, func() error { return fx.sells(1, domain.StoreRetailTerms{Currency: "MXN", MarkupPercent: 0}) })
	wg.Wait()
	for i, err := range errs {
		if err != nil {
			t.Errorf("race %d: %v", i, err)
		}
	}
	for _, id := range projects {
		quote := fx.revisions(t, rlsOrgC, id)[0]
		prices := quote.Prices
		if quote.CommercialSnapshot.Retail == nil || quote.CommercialSnapshot.Retail.PolicyVersion != prices.Retail.Version || quote.CommercialSnapshot.Breakdown.SalePrice != *prices.RetailTotal() {
			t.Errorf("sold at other prices: %+v %+v", quote.CommercialSnapshot.Retail, prices.Retail)
		}
		cost := map[int64]float64{1: 164.4, 2: 82.2}[prices.Purchase.Version]
		if *prices.Units[0].Purchase != cost || *prices.Units[0].Price != cost*float64(3-prices.Retail.Version) {
			t.Errorf("a mixed quote: %+v %+v %s", prices.Purchase, prices.Retail, fx.quoted(t, id))
		}
	}

	// Without the prices there is no quote either.
	fx.exec(t, `CREATE FUNCTION refuse_quote_price() RETURNS TRIGGER LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'no price'; END $$`)
	fx.exec(t, `CREATE TRIGGER refuse_quote_price BEFORE INSERT ON quote_revision_price_items FOR EACH ROW EXECUTE FUNCTION refuse_quote_price()`)
	last := fx.piece(t, "BJ-60")
	if _, err := fx.quote(last); err == nil {
		t.Fatal("quoted without the prices")
	}
	if got := fx.revisions(t, rlsOrgC, last); len(got) != 0 {
		t.Fatalf("half a quote: %+v", got)
	}
	raw, err := os.ReadFile("../../db/migration/000228_quote_revision_prices.down.sql")
	fx.must(t, err)
	if _, err := fx.admin.Exec(fx.ctx, string(raw)); err == nil || !strings.Contains(err.Error(), "cannot roll back 000228") {
		t.Fatalf("rolled back over facts: %v", err)
	}
}

func TestQuoteRevisionPricesMigration(t *testing.T) {
	pool := multiOrgFreshMigrationDB(t)
	identityApplyThrough(t, pool, 227)
	up, down := "000228_quote_revision_prices.up.sql", "000228_quote_revision_prices.down.sql"
	applyMigrationFile(t, pool, up)
	applyMigrationFile(t, pool, down)
	var left int
	if err := pool.QueryRow(context.Background(), `SELECT (SELECT count(*) FROM pg_class WHERE relname LIKE 'quote_revision_price%')
		+ (SELECT count(*) FROM pg_proc WHERE proname LIKE '%quote_revision_price%' OR proname = 'quote_purchase_terms')
		+ (SELECT count(*) FROM rls_policy_inventory WHERE table_name LIKE 'quote_revision_price%')`).Scan(&left); err != nil || left != 0 {
		t.Fatalf("the way back left %d objects, err=%v", left, err)
	}
	applyMigrationFile(t, pool, up)
}
