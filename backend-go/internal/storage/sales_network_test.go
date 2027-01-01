package storage_test

import (
	"context"
	"testing"
	"time"

	"github.com/tiagofur/muebles-backend/internal/application"
	"github.com/tiagofur/muebles-backend/internal/domain"
)

// El resumen de la red de una fábrica (#459), con PostgreSQL real y el rol de la aplicación.

func (fx *manufacturingOrderFixture) network(t *testing.T, organization string) (partner *domain.SalesNetworkPartner, all []domain.SalesNetworkPartner) {
	t.Helper()
	fx.in(t, organization, func(ctx context.Context) {
		var err error
		if all, err = fx.store.ListSalesNetwork(ctx, domain.SalesNetworkPeriodDays); err != nil {
			t.Fatalf("network of %s: %v", organization, err)
		}
	})
	for i := range all {
		if all[i].StoreID == rlsOrgC {
			partner = &all[i]
		}
	}
	return partner, all
}

func TestSalesNetworkFollowsTheOrders(t *testing.T) {
	fx := newManufacturingOrderFixture(t)
	read := func(name string) domain.SalesNetworkPartner {
		t.Helper()
		partner, _ := fx.network(t, rlsOrgA)
		if partner == nil {
			t.Fatalf("%s: the store is missing", name)
		}
		if sum := partner.Accepted + partner.Rejected + partner.Cancelled + partner.Pending; sum != partner.Received {
			t.Errorf("%s: %d of %d received", name, sum, partner.Received)
		}
		return *partner
	}
	if got := read("no orders"); got.Status != domain.SalesNetworkActive || !got.Ready || got.CatalogVersion != int64(fx.published.Version) || got.CatalogBehind() ||
		got.Received != 0 || got.AverageAnswer() != nil || got.LastActivity != nil || got.OldestUnanswered != nil || got.Amounts != nil {
		t.Errorf("no orders: %+v", got)
	}

	order := fx.mustSend(t)
	// Three hours ago: the time of the answer is known.
	sentAt := func(number int, hours int) {
		fx.exec(t, `ALTER TABLE manufacturing_order_submissions DISABLE TRIGGER USER`)
		fx.exec(t, `UPDATE manufacturing_order_submissions SET submitted_at = NOW() - make_interval(hours => $3) WHERE order_id=$1 AND number=$2`, order.ID, number, hours)
		fx.exec(t, `ALTER TABLE manufacturing_order_submissions ENABLE TRIGGER USER`)
	}
	sentAt(1, 3)
	if got := read("sent"); got.NeedsAnswer != 1 || got.Pending != 1 || got.Received != 1 || got.OldestUnanswered == nil || time.Since(*got.OldestUnanswered) < 2*time.Hour || got.Amounts != nil {
		t.Errorf("sent: %+v", got)
	}
	order = fx.mustMove(t, order, domain.ManufacturingOrderStartReview, "")
	if got := read("in review"); got.NeedsAnswer != 1 || got.Answers != 0 {
		t.Errorf("in review: %+v", got)
	}
	order = fx.mustMove(t, order, domain.ManufacturingOrderRequestClarification, "¿Qué color?")
	if got := read("asked"); got.WaitsStore != 1 || got.NeedsAnswer != 0 || got.OldestUnanswered != nil || got.Answers != 1 || got.AverageAnswer().Round(time.Minute) != 3*time.Hour {
		t.Errorf("asked: %+v", got)
	}
	order = fx.mustMove(t, order, domain.ManufacturingOrderRespond, "Blanco")
	sentAt(2, 1)
	order = fx.mustMove(t, order, domain.ManufacturingOrderStartReview, "")
	order = fx.mustMove(t, order, domain.ManufacturingOrderAccept, "")
	got := read("accepted")
	if got.NeedsDate != 1 || got.Accepted != 1 || got.Answers != 2 || got.AverageAnswer().Round(time.Minute) != 2*time.Hour {
		t.Errorf("accepted: %+v", got)
	}
	if want := order.Current.Total; len(got.Amounts) != 1 || want == nil || got.Amounts[0].Total != *want || got.Amounts[0].Orders != 1 || got.WithoutTotal != 0 {
		t.Errorf("amounts: %+v, the order is worth %v", got.Amounts, want)
	}

	fx.day = time.Now().UTC().AddDate(0, 0, 7).Truncate(24 * time.Hour)
	order = fx.mustMove(t, order, domain.ManufacturingOrderSchedule, "")
	if got := read("scheduled"); got.Underway != 1 || got.NeedsDate != 0 || got.Late != 0 {
		t.Errorf("scheduled: %+v", got)
	}
	// The day itself is not late, wherever the factory is.
	late := func(days int) int64 {
		fx.exec(t, `ALTER TABLE manufacturing_orders DISABLE TRIGGER USER`)
		fx.exec(t, `UPDATE manufacturing_orders SET committed_date = (NOW() AT TIME ZONE 'America/Mexico_City')::date - $2::int WHERE id=$1`, order.ID, days)
		fx.exec(t, `ALTER TABLE manufacturing_orders ENABLE TRIGGER USER`)
		return read("late").Late
	}
	if today, yesterday := late(0), late(1); today != 0 || yesterday != 1 {
		t.Errorf("late today = %d, yesterday = %d", today, yesterday)
	}

	// Only the factory has a network; a stranger and the store read nothing of it.
	for _, other := range []string{rlsOrgB, rlsOrgC} {
		if _, all := fx.network(t, other); len(all) != 0 {
			t.Errorf("%s reads %+v", other, all)
		}
	}

	// A store that left stays while its orders count.
	stop := application.RelationshipCommand{RelationshipActor: fx.actor(rlsOrgA), RelationshipID: fx.subscription.Relationship.ID, Reason: "cierre"}
	fx.must(t, fx.admin.QueryRow(fx.ctx, `SELECT version FROM organization_relationships WHERE id=$1`, stop.RelationshipID).Scan(&stop.ExpectedVersion))
	_, err := fx.service.SuspendRelationship(fx.ctx, stop)
	fx.must(t, err)
	if got := read("suspended"); got.Status != domain.SalesNetworkSuspended || got.Ready {
		t.Errorf("suspended: %+v", got)
	}
	fx.exec(t, `ALTER TABLE organization_relationships DISABLE TRIGGER USER`)
	fx.exec(t, `UPDATE organization_relationships SET status='terminated' WHERE id=$1`, stop.RelationshipID)
	fx.exec(t, `ALTER TABLE organization_relationships ENABLE TRIGGER USER`)
	if got := read("ended"); got.Status != domain.SalesNetworkEnded || got.Underway != 1 {
		t.Errorf("ended: %+v", got)
	}
	// Past the period the orders are no longer received, and still underway.
	fx.exec(t, `ALTER TABLE manufacturing_orders DISABLE TRIGGER USER`)
	fx.exec(t, `UPDATE manufacturing_orders SET created_at = NOW() - INTERVAL '91 days' WHERE id=$1`, order.ID)
	fx.exec(t, `ALTER TABLE manufacturing_orders ENABLE TRIGGER USER`)
	if got := read("old"); got.Received != 0 || got.Amounts != nil || got.Underway != 1 {
		t.Errorf("old: %+v", got)
	}
}
