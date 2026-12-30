package storage_test

import (
	"context"
	"errors"
	"os"
	"reflect"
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

// Pedidos de una tienda a su fábrica (#456), con PostgreSQL real y el rol de la
// aplicación.

type manufacturingOrderFixture struct {
	*quoteDiscountFixture
	orders *application.ManufacturingOrderService
	// day is what the factory commits to.
	day time.Time
}

// The quote of the discounts, with its three units, already accepted.
func newManufacturingOrderFixture(t *testing.T) *manufacturingOrderFixture {
	t.Helper()
	fx := &manufacturingOrderFixture{quoteDiscountFixture: newQuoteDiscountFixture(t)}
	fx.day = time.Now().UTC().AddDate(0, 1, 0).Truncate(24 * time.Hour)
	fx.orders = application.NewManufacturingOrderService(fx.store)
	fx.accept(t, fx.projectID, fx.quoteID)
	return fx
}

func (fx *manufacturingOrderFixture) accept(t *testing.T, projectID, quoteID string) {
	t.Helper()
	fx.in(t, rlsOrgC, func(ctx context.Context) {
		cmd := storage.QuoteRevisionLifecycleCommand{ProjectID: projectID, QuoteRevisionID: quoteID, ActorUserID: rlsUserC}
		if _, err := fx.store.PublishQuoteRevision(ctx, cmd); err != nil {
			t.Fatalf("publish: %v", err)
		}
		if _, err := fx.store.AcceptQuoteRevision(ctx, cmd); err != nil {
			t.Fatalf("accept: %v", err)
		}
	})
}

func (fx *manufacturingOrderFixture) by(organizationID, user string, roles []domain.UserRole) application.ManufacturingOrderActor {
	actor := fx.actor(organizationID)
	if user != "" {
		actor = application.RelationshipActor{UserID: user, OrganizationID: organizationID, RequestID: "order-request"}
	}
	return application.ManufacturingOrderActor{RelationshipActor: actor, Roles: roles}
}

func (fx *manufacturingOrderFixture) send(quoteID string) (*domain.ManufacturingOrder, error) {
	day := time.Date(2027, 3, 4, 0, 0, 0, 0, time.UTC)
	return fx.orders.Submit(fx.ctx, application.SubmitManufacturingOrderCommand{ManufacturingOrderActor: fx.by(rlsOrgC, discountSeller, sells),
		RelationshipID: fx.subscription.Relationship.ID, QuoteRevisionID: quoteID, RequestedDate: &day, Note: "  Para marzo  "})
}

func (fx *manufacturingOrderFixture) mustSend(t *testing.T) *domain.ManufacturingOrder {
	t.Helper()
	out, err := fx.send(fx.quoteID)
	if err != nil {
		t.Fatalf("submit: %v", err)
	}
	return out
}

func (fx *manufacturingOrderFixture) move(order *domain.ManufacturingOrder, action domain.ManufacturingOrderAction, note string) (*domain.ManufacturingOrder, error) {
	// What both sides do, the store does here; see moveAs.
	side := domain.ManufacturingOrderStore
	if _, ok := domain.ManufacturingOrderMoveOf(action, side); !ok {
		side = domain.ManufacturingOrderFactory
	}
	return fx.moveAs(side, order, action, note)
}

func (fx *manufacturingOrderFixture) moveAs(side domain.ManufacturingOrderSide, order *domain.ManufacturingOrder, action domain.ManufacturingOrderAction, note string) (*domain.ManufacturingOrder, error) {
	move, _ := domain.ManufacturingOrderMoveOf(action, side)
	cmd := application.ManufacturingOrderCommand{ManufacturingOrderActor: fx.by(rlsOrgA, "", runs), OrderID: order.ID, ExpectedVersion: order.Version, Action: action, Note: note}
	if side == domain.ManufacturingOrderStore {
		cmd.ManufacturingOrderActor = fx.by(rlsOrgC, "", runs)
	}
	if action == domain.ManufacturingOrderRespond {
		cmd.QuoteRevisionID = fx.quoteID
	}
	if move.NeedsDate {
		cmd.CommittedDate = &fx.day
	}
	return fx.orders.Move(fx.ctx, cmd)
}

func (fx *manufacturingOrderFixture) mustMove(t *testing.T, order *domain.ManufacturingOrder, action domain.ManufacturingOrderAction, note string) *domain.ManufacturingOrder {
	t.Helper()
	out, err := fx.move(order, action, note)
	if err != nil {
		t.Fatalf("%s: %v", action, err)
	}
	return out
}

func (fx *manufacturingOrderFixture) count(t *testing.T, sql string, args ...any) int {
	t.Helper()
	var out int
	fx.must(t, fx.admin.QueryRow(fx.ctx, sql, args...).Scan(&out))
	return out
}

func TestManufacturingOrderPinsWhatWasSentAndBothWorkshopsReadIt(t *testing.T) {
	fx := newManufacturingOrderFixture(t)
	releases := fx.count(t, `SELECT count(*) FROM production_releases`)
	sent := fx.mustSend(t)
	if sent.Status != domain.ManufacturingOrderSubmitted || sent.Version != 1 || sent.Current.Total != nil || len(sent.Current.Items) != 3 || sent.Current.Items[0].Price != nil {
		t.Fatalf("the seller sees %+v", sent)
	}
	get := func(organization string, roles []domain.UserRole) *domain.ManufacturingOrder {
		t.Helper()
		out, err := fx.orders.Get(fx.ctx, fx.by(organization, "", roles), sent.ID)
		if err != nil {
			t.Fatalf("%s reads: %v", organization, err)
		}
		return out
	}
	store, factory := get(rlsOrgC, runs), get(rlsOrgA, runs)
	// The three units as the store buys them, and never what it charges.
	var want float64
	fx.must(t, fx.admin.QueryRow(fx.ctx, `SELECT sum(purchase_price)::float8 FROM quote_revision_price_items WHERE quote_revision_id=$1`, fx.quoteID).Scan(&want))
	for _, order := range []*domain.ManufacturingOrder{store, factory} {
		c := order.Current
		if c.Total == nil || *c.Total != want || c.CatalogVersion != int64(fx.published.Version) || c.CatalogPublicationID != fx.published.ID || c.PriceVersion != 1 ||
			c.QuoteRevisionID != fx.quoteID || c.SubmittedBy != "Quien Vende" || c.Note != "Para marzo" || c.RequestedDate == nil || c.RequestedDate.Format(time.DateOnly) != "2027-03-04" {
			t.Fatalf("order = %+v", c)
		}
	}
	if production := get(rlsOrgA, []domain.UserRole{domain.RoleGerenteProduccion}); production.Current.Total != nil {
		t.Error("production reads what the store pays")
	}
	for organization, roles := range map[string][]domain.UserRole{rlsOrgA: sells, rlsOrgC: {domain.RoleProduccion}, rlsOrgB: runs} {
		if out, err := fx.orders.Get(fx.ctx, fx.by(organization, "", roles), sent.ID); err == nil {
			t.Errorf("%s reads %+v", organization, out)
		}
	}

	// Another catalog and other prices change nothing of the order.
	fx.exec(t, `UPDATE modules SET name = name || ' nuevo', version = version + 1 WHERE organization_id=$1`, rlsOrgA)
	fx.use(t, fx.publish(t, publicationModule, publicationSecond))
	fx.must(t, fx.buys(1, domain.PartnerPriceTerms{PriceBookID: fx.book.ID, DiscountPercent: 10}))
	if now := get(rlsOrgC, runs); !reflect.DeepEqual(now, store) {
		t.Errorf("the order changed: %+v\n%+v", now, store)
	}

	order := fx.mustMove(t, sent, domain.ManufacturingOrderStartReview, "")
	order = fx.mustMove(t, order, domain.ManufacturingOrderAccept, "")
	if order.Status != domain.ManufacturingOrderAccepted || order.Version != 3 || len(order.Events) != 3 || order.Events[2].By != domain.ManufacturingOrderFactory {
		t.Fatalf("accepted = %+v", order)
	}
	if fx.count(t, `SELECT count(*) FROM production_releases`) != releases {
		t.Error("accepting released to production")
	}
	// The evidence stays in both workshops.
	for _, event := range []string{"submitted", "review_started", "accepted"} {
		if n := fx.count(t, `SELECT count(DISTINCT organization_id) FROM security_audit_events WHERE event_type='relationship_order_' || $1`, event); n != 2 {
			t.Errorf("%s is in %d workshops", event, n)
		}
	}
	if fx.count(t, `SELECT count(*) FROM security_audit_events WHERE event_type LIKE 'relationship_order_%' AND details ? 'undeclared_fields'`) != 0 {
		t.Error("undeclared details")
	}
}

func TestManufacturingOrderIsOnePerProject(t *testing.T) {
	fx := newManufacturingOrderFixture(t)
	var wait sync.WaitGroup
	results := make([]error, 6)
	for i := range results {
		wait.Add(1)
		go func() {
			defer wait.Done()
			_, results[i] = fx.send(fx.quoteID)
		}()
	}
	wait.Wait()
	created := 0
	for _, err := range results {
		if err == nil {
			created++
		} else if !errors.Is(err, domain.ErrManufacturingOrderExists) {
			t.Errorf("another submission: %v", err)
		}
	}
	if created != 1 || fx.count(t, `SELECT count(*) FROM manufacturing_orders`) != 1 || fx.count(t, `SELECT count(*) FROM manufacturing_order_items`) != 3 {
		t.Fatalf("created %d", created)
	}
	page, err := fx.orders.List(fx.ctx, fx.by(rlsOrgC, "", runs), storage.ManufacturingOrderQuery{State: "open", ProjectID: fx.projectID, Limit: 10})
	if err != nil || len(page.Items) != 1 {
		t.Fatalf("list = %+v %v", page, err)
	}
	// A cancelled one leaves its place, and stays.
	fx.mustMove(t, &page.Items[0], domain.ManufacturingOrderCancel, "El cliente lo pensó mejor")
	again := fx.mustSend(t)
	for state, want := range map[string]string{"open": again.ID, "closed": page.Items[0].ID} {
		page, err := fx.orders.List(fx.ctx, fx.by(rlsOrgA, "", runs), storage.ManufacturingOrderQuery{State: state, Limit: 10})
		if err != nil || len(page.Items) != 1 || page.Items[0].ID != want {
			t.Errorf("%s = %+v %v", state, page, err)
		}
	}
	first, err := fx.orders.List(fx.ctx, fx.by(rlsOrgC, "", runs), storage.ManufacturingOrderQuery{Limit: 1})
	if err != nil || len(first.Items) != 1 || first.NextCursor == "" {
		t.Fatalf("first page = %+v %v", first, err)
	}
	second, err := fx.orders.List(fx.ctx, fx.by(rlsOrgC, "", runs), storage.ManufacturingOrderQuery{Limit: 1, Cursor: first.NextCursor})
	if err != nil || len(second.Items) != 1 || second.NextCursor != "" || second.Items[0].ID == first.Items[0].ID {
		t.Fatalf("second page = %+v %v", second, err)
	}
	if page, err := fx.orders.List(fx.ctx, fx.by(rlsOrgC, "", runs), storage.ManufacturingOrderQuery{Sides: []domain.ManufacturingOrderSide{domain.ManufacturingOrderFactory}, Limit: 10}); err != nil || len(page.Items) != 0 {
		t.Errorf("the store as a factory: %+v %v", page, err)
	}
	if page, err := fx.orders.List(fx.ctx, fx.by(rlsOrgB, "", runs), storage.ManufacturingOrderQuery{Limit: 10}); err != nil || len(page.Items) != 0 {
		t.Errorf("a stranger lists %+v %v", page, err)
	}
	if _, err := fx.orders.List(fx.ctx, fx.by(rlsOrgA, "", sells), storage.ManufacturingOrderQuery{Sides: []domain.ManufacturingOrderSide{domain.ManufacturingOrderFactory}, Limit: 10}); !errors.Is(err, domain.ErrManufacturingOrderDenied) {
		t.Errorf("a seller of the factory lists: %v", err)
	}
}

func TestManufacturingOrderClarificationKeepsEverySubmission(t *testing.T) {
	fx := newManufacturingOrderFixture(t)
	order := fx.mustMove(t, fx.mustSend(t), domain.ManufacturingOrderStartReview, "")
	if _, err := fx.move(order, domain.ManufacturingOrderRequestClarification, "  "); !errors.Is(err, domain.ErrInvalidManufacturingOrder) {
		t.Fatalf("a question without text: %v", err)
	}
	// The customer accepts another quote while the factory reviews.
	old := fx.quoteID
	discounted, err := fx.discounts.Apply(fx.ctx, fx.command(rlsUserC, runs, 10, ""))
	fx.must(t, err)
	fx.quoteID = discounted.Revision.ID
	fx.accept(t, fx.projectID, fx.quoteID)
	if _, err := fx.move(order, domain.ManufacturingOrderAccept, ""); !errors.Is(err, domain.ErrManufacturingOrderQuoteReplaced) {
		t.Fatalf("accept a replaced quote: %v", err)
	}
	order = fx.mustMove(t, order, domain.ManufacturingOrderRequestClarification, "¿Cuál de las dos cotizaciones vale?")
	if !order.QuoteReplaced || order.LastNote != "¿Cuál de las dos cotizaciones vale?" || order.Current.QuoteRevisionID != old {
		t.Fatalf("clarification = %+v", order)
	}
	current := fx.quoteID
	fx.quoteID = old
	if _, err := fx.move(order, domain.ManufacturingOrderRespond, "Ésta"); !errors.Is(err, domain.ErrManufacturingOrderQuote) {
		t.Fatalf("answer with the replaced quote: %v", err)
	}
	fx.quoteID = current
	order = fx.mustMove(t, order, domain.ManufacturingOrderRespond, "La nueva")
	if order.Status != domain.ManufacturingOrderResubmitted || order.QuoteReplaced || len(order.Submissions) != 2 ||
		order.Submissions[0].QuoteRevisionID != old || order.Submissions[1].QuoteRevisionID != current || order.Current.Number != 2 || len(order.Submissions[0].Items) != 3 {
		t.Fatalf("resubmitted = %+v", order)
	}
	order = fx.mustMove(t, order, domain.ManufacturingOrderStartReview, "")
	order = fx.mustMove(t, order, domain.ManufacturingOrderAccept, "Lista en tres semanas")
	path := []string{}
	for _, event := range order.Events {
		path = append(path, string(event.To))
	}
	if strings.Join(path, " ") != "submitted factory_review clarification_required resubmitted factory_review accepted" {
		t.Fatalf("path = %v", path)
	}
	if _, err := fx.move(order, domain.ManufacturingOrderCancel, "Tarde"); !errors.Is(err, domain.ErrManufacturingOrderStatusConflict) {
		t.Errorf("cancel what was accepted: %v", err)
	}
}

func TestManufacturingOrderRefusals(t *testing.T) {
	fx := newManufacturingOrderFixture(t)
	relationship := fx.subscription.Relationship.ID
	_, draftQuote := fx.newQuote(t)
	submit := func(change func(*application.SubmitManufacturingOrderCommand)) error {
		cmd := application.SubmitManufacturingOrderCommand{ManufacturingOrderActor: fx.by(rlsOrgC, "", runs), RelationshipID: relationship, QuoteRevisionID: fx.quoteID}
		change(&cmd)
		_, err := fx.orders.Submit(fx.ctx, cmd)
		return err
	}
	for name, c := range map[string]struct {
		change func(*application.SubmitManufacturingOrderCommand)
		want   error
	}{
		"the id of a factory is not a relationship": {func(c *application.SubmitManufacturingOrderCommand) { c.RelationshipID = rlsOrgA }, application.ErrFactoryNotAuthorized},
		"a quote nobody accepted":                   {func(c *application.SubmitManufacturingOrderCommand) { c.QuoteRevisionID = draftQuote }, domain.ErrManufacturingOrderQuote},
		"the factory sends for its store": {func(c *application.SubmitManufacturingOrderCommand) {
			c.ManufacturingOrderActor = fx.by(rlsOrgA, "", runs)
		}, application.ErrFactoryNotAuthorized},
		"a stranger": {func(c *application.SubmitManufacturingOrderCommand) {
			c.ManufacturingOrderActor = fx.by(rlsOrgB, "", runs)
		}, application.ErrFactoryNotAuthorized},
		"production of the store": {func(c *application.SubmitManufacturingOrderCommand) {
			c.Roles = []domain.UserRole{domain.RoleProduccion}
		}, domain.ErrManufacturingOrderDenied},
		"a long note": {func(c *application.SubmitManufacturingOrderCommand) { c.Note = strings.Repeat("ñ", 1001) }, domain.ErrInvalidManufacturingOrder},
	} {
		if err := submit(c.change); !errors.Is(err, c.want) {
			t.Errorf("%s: %v", name, err)
		}
	}

	// A unit without a purchase price stops the whole order, and says which.
	fixed := (&priceBookFixture{publicationFixture: fx.publicationFixture, prices: application.NewFactoryPriceBookService(fx.store), published: fx.published}).
		activatePrices(t, domain.FactoryPriceTerms{PublicationID: fx.published.ID, Name: "Fijos", Currency: "MXN", Lines: []domain.FactoryPriceLine{{ProductID: publicationModule, Price: pesos(400)}, {ProductID: publicationSecond, Price: pesos(500)}}})
	fx.must(t, fx.buys(1, domain.PartnerPriceTerms{PriceBookID: fixed.ID}))
	special := fx.piece(t, "BJ-60", custom700)
	quote := fx.mustQuote(t, special)
	fx.accept(t, special, quote)
	var stopped *domain.ManufacturingOrderNotReadyError
	if err := submit(func(c *application.SubmitManufacturingOrderCommand) { c.QuoteRevisionID = quote }); !errors.As(err, &stopped) || len(stopped.Units) != 1 ||
		stopped.Units[0].Reason != domain.QuotePriceNeedsFactory || stopped.Units[0].Name == "" {
		t.Errorf("a unit without price: %v %+v", err, stopped)
	}
	// Neither directly in the database.
	withRLSActor(t, fx.app, rlsOrgC, rlsUserC, func(tx pgx.Tx) {
		_, err := tx.Exec(context.Background(), `SELECT submit_manufacturing_order($1, $2, NULL, NULL)`, relationship, quote)
		wantConstraint(t, err, "manufacturing_orders_units")
	})

	order := fx.mustSend(t)
	if _, err := fx.move(order, domain.ManufacturingOrderAccept, ""); !errors.Is(err, domain.ErrManufacturingOrderStatusConflict) {
		t.Errorf("accept without reviewing: %v", err)
	}
	reviewed := fx.mustMove(t, order, domain.ManufacturingOrderStartReview, "")
	if _, err := fx.move(order, domain.ManufacturingOrderStartReview, ""); !errors.Is(err, storage.ErrVersionConflict) {
		t.Errorf("a stale version: %v", err)
	}
	for name, actor := range map[string]application.ManufacturingOrderActor{
		"the store": fx.by(rlsOrgC, "", runs), "a seller of the factory": fx.by(rlsOrgA, "", sells), "engineering": fx.by(rlsOrgA, "", []domain.UserRole{domain.RoleIngeniero}),
	} {
		if _, err := fx.orders.Move(fx.ctx, application.ManufacturingOrderCommand{ManufacturingOrderActor: actor, OrderID: order.ID, ExpectedVersion: reviewed.Version, Action: domain.ManufacturingOrderAccept}); !errors.Is(err, domain.ErrManufacturingOrderDenied) {
			t.Errorf("%s accepts: %v", name, err)
		}
	}
	if _, err := fx.orders.Move(fx.ctx, application.ManufacturingOrderCommand{ManufacturingOrderActor: fx.by(rlsOrgB, "", runs), OrderID: order.ID, ExpectedVersion: 2, Action: domain.ManufacturingOrderAccept}); !errors.Is(err, domain.ErrManufacturingOrderNotFound) {
		t.Errorf("a stranger accepts: %v", err)
	}
	// If the evidence cannot be written there is no change.
	fx.exec(t, `CREATE FUNCTION no_order_audit() RETURNS TRIGGER LANGUAGE plpgsql AS $$ BEGIN IF NEW.event_type LIKE 'relationship_order_%' THEN RAISE EXCEPTION 'no evidence'; END IF; RETURN NEW; END $$`)
	fx.exec(t, `CREATE TRIGGER no_order_audit BEFORE INSERT ON security_audit_events FOR EACH ROW EXECUTE FUNCTION no_order_audit()`)
	if _, err := fx.move(reviewed, domain.ManufacturingOrderAccept, ""); err == nil {
		t.Error("accepted without evidence")
	}
	fx.exec(t, `DROP TRIGGER no_order_audit ON security_audit_events`)
	if fx.count(t, `SELECT count(*) FROM manufacturing_orders WHERE status='factory_review' AND version=2`) != 1 {
		t.Error("the failed change stayed")
	}
}

func TestManufacturingOrderWithAStoppedRelationship(t *testing.T) {
	fx := newManufacturingOrderFixture(t)
	order := fx.mustMove(t, fx.mustSend(t), domain.ManufacturingOrderStartReview, "")
	other, quote := fx.newQuote(t)
	fx.accept(t, other, quote)
	var current *domain.OrganizationRelationship
	fx.in(t, rlsOrgA, func(ctx context.Context) {
		var err error
		current, err = fx.store.GetOrganizationRelationship(ctx, fx.subscription.Relationship.ID)
		fx.must(t, err)
	})
	if _, err := fx.service.SuspendRelationship(fx.ctx, fx.relationshipFixture.command(rlsOrgA, current)); err != nil {
		t.Fatal(err)
	}
	if _, err := fx.send(quote); !errors.Is(err, application.ErrRelationshipNotActive) {
		t.Errorf("a new order: %v", err)
	}
	withRLSActor(t, fx.app, rlsOrgC, rlsUserC, func(tx pgx.Tx) {
		_, err := tx.Exec(context.Background(), `SELECT submit_manufacturing_order($1, $2, NULL, NULL)`, current.ID, quote)
		wantConstraint(t, err, "manufacturing_orders_factory")
	})
	if _, err := fx.move(order, domain.ManufacturingOrderAccept, ""); !errors.Is(err, application.ErrRelationshipNotActive) {
		t.Errorf("accept: %v", err)
	}
	if kept, err := fx.orders.Get(fx.ctx, fx.by(rlsOrgC, "", runs), order.ID); err != nil || kept.Status != domain.ManufacturingOrderFactoryReview {
		t.Fatalf("the order that existed: %+v %v", kept, err)
	}
	if out := fx.mustMove(t, order, domain.ManufacturingOrderReject, "Ya no trabajamos juntos"); out.Status != domain.ManufacturingOrderRejected {
		t.Fatalf("reject = %+v", out)
	}
}

// What was accepted is finished even when the workshops stop working together,
// and the store follows it only when the factory shares it.
func TestManufacturingOrderProgress(t *testing.T) {
	fx := newManufacturingOrderFixture(t)
	order := fx.mustMove(t, fx.mustSend(t), domain.ManufacturingOrderStartReview, "")
	order = fx.mustMove(t, order, domain.ManufacturingOrderAccept, "Dale")
	if _, err := fx.move(order, domain.ManufacturingOrderStartProduction, ""); !errors.Is(err, domain.ErrManufacturingOrderStatusConflict) {
		t.Errorf("start without a date: %v", err)
	}
	schedule := application.ManufacturingOrderCommand{ManufacturingOrderActor: fx.by(rlsOrgA, "", runs), OrderID: order.ID, ExpectedVersion: order.Version, Action: domain.ManufacturingOrderSchedule}
	past := time.Now().AddDate(0, 0, -10)
	for name, day := range map[string]*time.Time{"no date": nil, "a past date": &past} {
		schedule.CommittedDate = day
		if _, err := fx.orders.Move(fx.ctx, schedule); !errors.Is(err, domain.ErrInvalidManufacturingOrder) {
			t.Errorf("schedule with %s: %v", name, err)
		}
	}
	schedule.CommittedDate, schedule.ManufacturingOrderActor = &fx.day, fx.by(rlsOrgC, "", runs)
	if _, err := fx.orders.Move(fx.ctx, schedule); !errors.Is(err, domain.ErrManufacturingOrderDenied) {
		t.Errorf("the store schedules: %v", err)
	}
	order = fx.mustMove(t, order, domain.ManufacturingOrderSchedule, "")
	if order.Status != domain.ManufacturingOrderScheduled || order.CommittedDate == nil || !order.CommittedDate.Equal(fx.day) {
		t.Fatalf("scheduled = %+v", order)
	}
	if _, err := fx.move(order, domain.ManufacturingOrderReschedule, "La misma"); !errors.Is(err, domain.ErrInvalidManufacturingOrder) {
		t.Errorf("the same date again: %v", err)
	}
	first := fx.day
	fx.day = fx.day.AddDate(0, 0, 7)
	if _, err := fx.move(order, domain.ManufacturingOrderReschedule, ""); !errors.Is(err, domain.ErrInvalidManufacturingOrder) {
		t.Errorf("another date without saying why: %v", err)
	}
	order = fx.mustMove(t, order, domain.ManufacturingOrderReschedule, "Falta material")
	if last := order.Events[len(order.Events)-1]; order.Status != domain.ManufacturingOrderScheduled || !order.CommittedDate.Equal(fx.day) ||
		!last.CommittedDate.Equal(fx.day) || !order.Events[len(order.Events)-2].CommittedDate.Equal(first) {
		t.Fatalf("rescheduled = %+v", order)
	}

	stores := func() *domain.ManufacturingOrder {
		t.Helper()
		out, err := fx.orders.Get(fx.ctx, fx.by(rlsOrgC, "", runs), order.ID)
		fx.must(t, err)
		return out
	}
	if seen := stores(); !seen.ProgressShared || seen.Status != domain.ManufacturingOrderScheduled || seen.CommittedDate == nil || len(seen.Events) != 5 {
		t.Fatalf("the store follows %+v", seen)
	}
	if fx.count(t, `SELECT count(*) FROM security_audit_events WHERE event_type='relationship_order_rescheduled'`) != 2 {
		t.Error("the evidence is not in both workshops")
	}

	// The factory stops sharing the progress, and then the relationship.
	fx.relationship = &fx.subscription.Relationship
	fx.allow(t, "catalog:consume,quote:submit,quote:view,manufacturing_order:create,manufacturing_order:review")
	order = fx.mustMove(t, order, domain.ManufacturingOrderStartProduction, "")
	if _, err := fx.service.SuspendRelationship(fx.ctx, fx.latest(rlsOrgA)); err != nil {
		t.Fatal(err)
	}
	order = fx.mustMove(t, order, domain.ManufacturingOrderMarkReady, "")
	order = fx.mustMove(t, order, domain.ManufacturingOrderComplete, "")
	if order.Status != domain.ManufacturingOrderCompleted || len(order.Events) != 8 {
		t.Fatalf("completed = %+v", order)
	}
	if seen := stores(); seen.ProgressShared || seen.Status != domain.ManufacturingOrderAccepted || seen.Version != 3 || seen.CommittedDate != nil || seen.LastNote != "Dale" || len(seen.Events) != 3 {
		t.Fatalf("the store reads what is not shared: %+v", seen)
	}
	for _, c := range []struct{ organization, state string }{{rlsOrgC, "open"}, {rlsOrgA, "closed"}} {
		page, err := fx.orders.List(fx.ctx, fx.by(c.organization, "", runs), storage.ManufacturingOrderQuery{State: c.state, Limit: 10})
		if err != nil || len(page.Items) != 1 {
			t.Errorf("%s %s = %+v %v", c.organization, c.state, page, err)
		}
	}
	for _, event := range []string{"production_started", "ready", "completed"} {
		if n := fx.count(t, `SELECT count(*) FROM security_audit_events WHERE event_type='relationship_order_' || $1 AND organization_id=$2`, event, rlsOrgC); n != 0 {
			t.Errorf("the trail of the store has %s", event)
		}
	}
	if fx.count(t, `SELECT count(*) FROM production_releases`) != 0 {
		t.Error("the order released to production")
	}
	raw, err := os.ReadFile("../../db/migration/000234_manufacturing_order_progress.down.sql")
	fx.must(t, err)
	if _, err := fx.admin.Exec(fx.ctx, string(raw)); err == nil || !strings.Contains(err.Error(), "cannot roll back 000234") {
		t.Fatalf("rolled back over facts: %v", err)
	}
}

// The factory cancels what it accepted until it starts to produce, and the
// project can order again. A store that does not follow the progress learns of
// the cancellation only.
func TestManufacturingOrderCancelledByTheFactory(t *testing.T) {
	fx := newManufacturingOrderFixture(t)
	cancel := func(order *domain.ManufacturingOrder, note string) (*domain.ManufacturingOrder, error) {
		return fx.moveAs(domain.ManufacturingOrderFactory, order, domain.ManufacturingOrderCancel, note)
	}
	accepted := func() *domain.ManufacturingOrder {
		t.Helper()
		order := fx.mustMove(t, fx.mustSend(t), domain.ManufacturingOrderStartReview, "")
		if _, err := cancel(order, "Antes de aceptar se rechaza"); !errors.Is(err, domain.ErrManufacturingOrderStatusConflict) {
			t.Errorf("the factory cancels what it did not accept: %v", err)
		}
		return fx.mustMove(t, order, domain.ManufacturingOrderAccept, "Dale")
	}
	order := accepted()
	if _, err := cancel(order, " "); !errors.Is(err, domain.ErrInvalidManufacturingOrder) {
		t.Errorf("cancel without saying why: %v", err)
	}
	if out, err := cancel(order, "El cliente desistió"); err != nil || out.Status != domain.ManufacturingOrderCancelled {
		t.Fatalf("cancel the accepted: %+v %v", out, err)
	}

	fx.relationship = &fx.subscription.Relationship
	fx.allow(t, "catalog:consume,quote:submit,quote:view,manufacturing_order:create,manufacturing_order:review")
	order = fx.mustMove(t, accepted(), domain.ManufacturingOrderSchedule, "")
	if _, err := fx.move(order, domain.ManufacturingOrderCancel, "La tienda"); !errors.Is(err, domain.ErrManufacturingOrderStatusConflict) {
		t.Errorf("the store cancels what is scheduled: %v", err)
	}
	out, err := cancel(order, "Sin material")
	if err != nil || out.Status != domain.ManufacturingOrderCancelled || out.CommittedDate != nil || out.Version != 5 || len(out.Events) != 5 {
		t.Fatalf("cancel the scheduled: %+v %v", out, err)
	}
	seen, err := fx.orders.Get(fx.ctx, fx.by(rlsOrgC, "", runs), order.ID)
	if err != nil || seen.Status != domain.ManufacturingOrderCancelled || seen.Version != 4 || seen.LastNote != "Sin material" || len(seen.Events) != 4 {
		t.Fatalf("the store reads %+v %v", seen, err)
	}
	if n := fx.count(t, `SELECT count(*) FROM security_audit_events WHERE event_type='relationship_order_cancelled' AND organization_id=$1`, rlsOrgC); n != 2 {
		t.Errorf("the trail of the store has %d cancellations", n)
	}
	if n := fx.count(t, `SELECT count(*) FROM security_audit_events WHERE event_type LIKE 'relationship_order_%' AND organization_id=$1
		AND (details ? 'committed_date' OR details->>'order_version' = '5')`, rlsOrgC); n != 0 {
		t.Error("the trail tells the store of the schedule")
	}

	order = fx.mustMove(t, fx.mustMove(t, accepted(), domain.ManufacturingOrderSchedule, ""), domain.ManufacturingOrderStartProduction, "")
	if _, err := cancel(order, "Tarde"); !errors.Is(err, domain.ErrManufacturingOrderStatusConflict) {
		t.Errorf("cancel in production: %v", err)
	}
}

func wantConstraint(t *testing.T, err error, constraint string) {
	t.Helper()
	var refused *pgconn.PgError
	if !errors.As(err, &refused) || refused.ConstraintName != constraint {
		t.Errorf("want %s, got %v", constraint, err)
	}
}

func TestManufacturingOrderTablesAreClosed(t *testing.T) {
	fx := newManufacturingOrderFixture(t)
	order := fx.mustSend(t)
	tables := []string{"manufacturing_orders", "manufacturing_order_submissions", "manufacturing_order_items", "manufacturing_order_events"}
	for organization, user := range map[string]string{rlsOrgA: rlsUserA, rlsOrgB: rlsUserB, rlsOrgC: rlsUserC} {
		for _, table := range tables {
			withRLSActor(t, fx.app, organization, user, func(tx pgx.Tx) {
				var rows int
				if err := tx.QueryRow(context.Background(), `SELECT count(*) FROM `+table).Scan(&rows); err != nil || (rows > 0) != (organization != rlsOrgB) {
					t.Errorf("%s reads %d of %s: %v", organization, rows, table, err)
				}
			})
			for _, sql := range []string{`DELETE FROM ` + table, `INSERT INTO ` + table + ` SELECT * FROM ` + table, `UPDATE ` + table + ` SET project_id = project_id`} {
				if table == "manufacturing_order_items" {
					sql = strings.ReplaceAll(sql, "project_id", "product_id")
				}
				withRLSActor(t, fx.app, organization, user, func(tx pgx.Tx) {
					var refused *pgconn.PgError
					if _, err := tx.Exec(context.Background(), sql); !errors.As(err, &refused) || refused.Code != "42501" {
						t.Errorf("%s: %s: %v", organization, sql, err)
					}
				})
			}
		}
		// The functions check the person, the side and the step by themselves.
		for to, constraint := range map[string]string{"factory_review": "manufacturing_orders_status", "accepted": "manufacturing_orders_status", "resubmitted": "manufacturing_orders_status"} {
			if organization == rlsOrgA && to == "factory_review" {
				continue
			}
			if organization == rlsOrgB {
				constraint = "manufacturing_orders_actor"
			}
			withRLSActor(t, fx.app, organization, user, func(tx pgx.Tx) {
				_, err := tx.Exec(context.Background(), `SELECT move_manufacturing_order($1, 1, $2, 'x', NULL, NULL, NULL)`, order.ID, to)
				wantConstraint(t, err, constraint)
			})
		}
	}
	// Not even the owner of the tables rewrites the history.
	for _, sql := range []string{`DELETE FROM manufacturing_order_events`, `UPDATE manufacturing_order_items SET price = 1`, `UPDATE manufacturing_order_submissions SET total = 1`,
		`DELETE FROM manufacturing_orders`, `DELETE FROM projects WHERE id = (SELECT project_id FROM manufacturing_orders)`, `UPDATE manufacturing_orders SET status='accepted', version=version+1`} {
		if _, err := fx.admin.Exec(fx.ctx, sql); err == nil {
			t.Errorf("%s ran", sql)
		}
	}
	raw, err := os.ReadFile("../../db/migration/000233_manufacturing_orders.down.sql")
	fx.must(t, err)
	if _, err := fx.admin.Exec(fx.ctx, string(raw)); err == nil || !strings.Contains(err.Error(), "cannot roll back 000233") {
		t.Fatalf("rolled back over facts: %v", err)
	}

	// The database and the server have the same steps.
	statuses := []domain.ManufacturingOrderStatus{"submitted", "factory_review", "clarification_required", "resubmitted", "accepted", "rejected", "cancelled", "scheduled", "in_production", "ready_to_ship", "completed"}
	server := map[string]string{}
	for _, action := range []domain.ManufacturingOrderAction{"start_review", "request_clarification", "respond", "accept", "reject", "cancel",
		"schedule", "reschedule", "start_production", "mark_ready", "complete"} {
		for _, side := range []domain.ManufacturingOrderSide{domain.ManufacturingOrderStore, domain.ManufacturingOrderFactory} {
			move, _ := domain.ManufacturingOrderMoveOf(action, side)
			for _, from := range move.From {
				to := move.To
				if to == "" {
					to = from
				}
				server[string(from)+">"+string(to)] = string(side)
			}
		}
	}
	for _, from := range statuses {
		for _, to := range statuses {
			var mover string
			fx.must(t, fx.admin.QueryRow(fx.ctx, `SELECT COALESCE(manufacturing_order_mover($1, $2), '')`, string(from), string(to)).Scan(&mover))
			if mover != server[string(from)+">"+string(to)] {
				t.Errorf("%s > %s: database %q, server %q", from, to, mover, server[string(from)+">"+string(to)])
			}
		}
	}
}

func TestManufacturingOrderProgressMigration(t *testing.T) {
	pool := multiOrgFreshMigrationDB(t)
	identityApplyThrough(t, pool, 233)
	functions := func() string {
		t.Helper()
		var out string
		if err := pool.QueryRow(context.Background(), `SELECT string_agg(oid::regprocedure::text || md5(prosrc) || COALESCE(proacl::text, ''), ' ' ORDER BY oid::regprocedure::text)
			FROM pg_proc WHERE proname LIKE '%manufacturing_order%'`).Scan(&out); err != nil {
			t.Fatal(err)
		}
		return out
	}
	before := functions()
	up, down := "000234_manufacturing_order_progress.up.sql", "000234_manufacturing_order_progress.down.sql"
	applyMigrationFile(t, pool, up)
	applyMigrationFile(t, pool, down)
	if after := functions(); after != before {
		t.Fatalf("the way back left\n%s\nwant\n%s", after, before)
	}
	applyMigrationFile(t, pool, up)
}

func TestManufacturingOrdersMigration(t *testing.T) {
	pool := multiOrgFreshMigrationDB(t)
	identityApplyThrough(t, pool, 232)
	up, down := "000233_manufacturing_orders.up.sql", "000233_manufacturing_orders.down.sql"
	applyMigrationFile(t, pool, up)
	applyMigrationFile(t, pool, down)
	var left int
	if err := pool.QueryRow(context.Background(), `SELECT (SELECT count(*) FROM pg_class WHERE relname LIKE 'manufacturing_order%')
		+ (SELECT count(*) FROM pg_proc WHERE proname LIKE '%manufacturing_order%')
		+ (SELECT count(*) FROM rls_policy_inventory WHERE table_name LIKE 'manufacturing_order%')`).Scan(&left); err != nil || left != 0 {
		t.Fatalf("the way back left %d objects, err=%v", left, err)
	}
	applyMigrationFile(t, pool, up)
}

// What stores sold before there were orders: the report says only what is
// recorded, and creates nothing.
func TestManufacturingOrderReportsWhatWasNeverOrdered(t *testing.T) {
	fx := newManufacturingOrderFixture(t)
	marked, _ := fx.newQuote(t)
	quoting, _ := fx.newQuote(t)
	lost, _ := fx.newQuote(t)
	old, oldQuote := fx.newQuote(t)
	fx.accept(t, old, oldQuote)
	fx.exec(t, `UPDATE projects SET commercial_status='won' WHERE id=$1`, marked)
	fx.exec(t, `UPDATE projects SET commercial_status='lost', status='accepted' WHERE id=$1`, lost)
	// As the quotes from before the published catalog.
	fx.exec(t, `ALTER TABLE quote_revision_catalogs DISABLE TRIGGER USER`)
	fx.exec(t, `ALTER TABLE quote_revision_catalog_items DISABLE TRIGGER USER`)
	fx.exec(t, `DELETE FROM quote_revision_catalogs WHERE quote_revision_id=$1`, oldQuote)
	fx.exec(t, `ALTER TABLE quote_revision_catalogs ENABLE TRIGGER USER`)
	fx.exec(t, `ALTER TABLE quote_revision_catalog_items ENABLE TRIGGER USER`)

	factory := fx.by(rlsOrgA, "", runs)
	report := func(actor application.ManufacturingOrderActor) map[string]domain.OrderEvidence {
		t.Helper()
		// One by one, so that the cursor is proved too.
		out, cursor := map[string]domain.OrderEvidence{}, ""
		for {
			page, err := fx.orders.WithoutOrder(fx.ctx, actor, cursor, 1)
			if err != nil {
				t.Fatalf("report: %v", err)
			}
			for _, item := range page.Items {
				if _, twice := out[item.ProjectID]; twice || item.StoreID != rlsOrgC {
					t.Fatalf("item = %+v", item)
				}
				out[item.ProjectID] = item.Evidence()
			}
			if cursor = page.NextCursor; cursor == "" {
				return out
			}
		}
	}
	want := map[string]domain.OrderEvidence{fx.projectID: domain.OrderEvidenceReadyToSend, old: domain.OrderEvidenceQuoteWithoutCatalog, marked: domain.OrderEvidenceSoldWithoutQuote}
	if got := report(factory); !reflect.DeepEqual(got, want) {
		t.Fatalf("report = %v, want %v (still quoting: %s)", got, want, quoting)
	}
	if got := report(fx.by(rlsOrgC, "", runs)); len(got) != 0 {
		t.Fatalf("the store reads %v", got)
	}
	if _, err := fx.orders.WithoutOrder(fx.ctx, fx.by(rlsOrgA, "", sells), "", 10); !errors.Is(err, domain.ErrManufacturingOrderDenied) {
		t.Fatalf("a seller of the factory: %v", err)
	}
	if orders := fx.count(t, `SELECT count(*) FROM manufacturing_orders`); orders != 0 {
		t.Fatalf("the report created %d orders", orders)
	}
	// Once ordered it leaves the report, also when the factory says no.
	order := fx.mustMove(t, fx.mustSend(t), domain.ManufacturingOrderStartReview, "")
	fx.mustMove(t, order, domain.ManufacturingOrderReject, "No llegamos")
	delete(want, fx.projectID)
	if got := report(factory); !reflect.DeepEqual(got, want) {
		t.Fatalf("after ordering = %v, want %v", got, want)
	}
	now := time.Now()
	if got := (domain.ProjectWithoutOrder{ReleasedAt: &now, QuoteRevisionNumber: 1, UsesFactoryCatalog: true}).Evidence(); got != domain.OrderEvidenceReleased {
		t.Fatalf("released = %s", got)
	}
}
