package storage_test

import (
	"context"
	"maps"
	"testing"
	"time"

	"github.com/tiagofur/muebles-backend/internal/domain"
)

// Totales de la red de talleres (#1918): los lee el rol de la aplicación, sin
// taller activo, y no dicen de quién son.
func TestNetworkCountsFollowTheWork(t *testing.T) {
	fx := newInstallationOrderFixture(t)
	ctx := context.Background()
	expect := func(when, subject string, want map[string]float64) {
		t.Helper()
		got, err := fx.store.NetworkCounts(ctx, subject)
		if err != nil || !maps.Equal(got, want) {
			t.Errorf("%s: %s = %v, %v; want %v", when, subject, got, err, want)
		}
	}
	// waits reads who has to answer; the seconds depend on the clock.
	waits := func(when string, want ...string) {
		t.Helper()
		got, err := fx.store.NetworkCounts(ctx, "oldest_order_wait")
		if err != nil || len(got) != len(want) {
			t.Errorf("%s: waits for %v, %v; want %v", when, got, err, want)
		}
		for _, who := range want {
			if seconds, ok := got[who]; !ok || seconds < 0 || seconds > 600 {
				t.Errorf("%s: %s waits %v s (%v)", when, who, seconds, ok)
			}
		}
	}

	expect("accepted quote", "store_quotes", map[string]float64{"accepted": 1})
	expect("no order yet", "manufacturing_orders", map[string]float64{})
	expect("same version", "catalog_subscriptions", map[string]float64{"up_to_date": 1})
	expect("both partners", "relationships", map[string]float64{"active": float64(fx.count(t, `SELECT count(*) FROM organization_relationships`))})
	waits("no order yet")

	order := fx.mustSend(t)
	waits("sent", "factory")
	order = fx.mustMove(t, order, domain.ManufacturingOrderStartReview, "")
	order = fx.mustMove(t, order, domain.ManufacturingOrderRequestClarification, "¿Qué color?")
	expect("asked", "manufacturing_orders", map[string]float64{"clarification_required": 1})
	waits("asked", "store")
	order = fx.mustMove(t, order, domain.ManufacturingOrderRespond, "Blanco")
	order = fx.mustMove(t, order, domain.ManufacturingOrderStartReview, "")
	fx.mustMove(t, order, domain.ManufacturingOrderAccept, "")
	waits("accepted")
	fx.mustCreate(t, domain.InstallationByPartner, fx.partnership.ID)
	expect("entrusted", "installation_orders", map[string]float64{"assigned": 1})
	waits("entrusted", "installer")

	fx.publish(t, publicationModule)
	expect("newer version", "catalog_subscriptions", map[string]float64{"behind": 1})
	fx.exec(t, `UPDATE organization_relationships SET valid_to = NOW() + INTERVAL '1 second', terms_version = terms_version + 1, version = version + 1 WHERE id = $1`, fx.subscription.Relationship.ID)
	time.Sleep(1100 * time.Millisecond) // a relationship can't be given an end that already passed
	expect("relationship over", "catalog_subscriptions", map[string]float64{"suspended": 1})
	expect("relationship over", "relationships", map[string]float64{
		"active": float64(fx.count(t, `SELECT count(*) - 1 FROM organization_relationships`)), "expired": 1})
	expect("unknown", "users", map[string]float64{})
}

func TestInvitationAcceptanceTimes(t *testing.T) {
	fx := newRLSFixture(t)
	ctx := context.Background()
	limits := []float64{3600, 86400}
	before, err := fx.store.InvitationAcceptanceTimes(ctx, limits)
	if err != nil || len(before.Within) != 2 {
		t.Fatalf("before = %+v, %v", before, err)
	}
	for email, times := range map[string][2]string{"rapida": {"accepted", "30 minutes"}, "lenta": {"accepted", "2 days"}, "abierta": {"pending", ""}} {
		if _, err := fx.admin.Exec(ctx, `INSERT INTO invitations (organization_id, email, normalized_email, roles, status, token_hash, expires_at, created_at, accepted_at)
			VALUES ($1, $2::text, $2::text, '{vendedor}', $3, $2::text, NOW() + INTERVAL '1 day', NOW() - INTERVAL '3 days', NOW() - INTERVAL '3 days' + NULLIF($4, '')::interval)`,
			rlsOrgA, email+"@example.test", times[0], times[1]); err != nil {
			t.Fatal(err)
		}
	}
	after, err := fx.store.InvitationAcceptanceTimes(ctx, limits)
	if err != nil || after.Within[0]-before.Within[0] != 1 || after.Within[1]-before.Within[1] != 1 || after.Count-before.Count != 2 ||
		int(after.Seconds-before.Seconds+0.5) != 1800+2*86400 {
		t.Fatalf("before %+v, after %+v, %v", before, after, err)
	}
}
