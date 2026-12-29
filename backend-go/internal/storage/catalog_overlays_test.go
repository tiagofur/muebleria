package storage_test

import (
	"context"
	"errors"
	"os"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"github.com/tiagofur/muebles-backend/internal/application"
	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/storage"
)

// Datos comerciales de cada tienda sobre los muebles de su fábrica (#454).

func (fx *subscriptionFixture) product(organizationID, subscriptionID string, version int64, overlay domain.StoreCatalogOverlay) application.StoreCatalogProductCommand {
	overlay.ProductID = publicationModule
	return application.StoreCatalogProductCommand{RelationshipActor: fx.actor(organizationID), SubscriptionID: subscriptionID, ExpectedVersion: version, Overlay: overlay}
}

// secondStore makes C another store of A, subscribed to the same version.
func (fx *subscriptionFixture) secondStore(t *testing.T, publicationID string) *domain.StoreCatalogSubscription {
	t.Helper()
	fx.exec(t, `UPDATE organizations SET type='store' WHERE id=$1`, rlsOrgC)
	proposal, err := fx.service.ProposeRelationship(fx.ctx, application.ProposeRelationshipCommand{RelationshipActor: fx.actor(rlsOrgA),
		Type: domain.RelationshipTypeSalesChannel, CounterpartySlug: "rls-c", Capabilities: domain.ConnectedStoreCapabilities()})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := fx.service.AcceptRelationship(fx.ctx, fx.relationshipFixture.command(rlsOrgC, proposal)); err != nil {
		t.Fatal(err)
	}
	cmd := fx.by(rlsOrgC, nil, publicationID)
	cmd.RelationshipID = proposal.ID
	out, err := fx.subscriptions.Subscribe(fx.ctx, cmd)
	if err != nil {
		t.Fatal(err)
	}
	return out
}

func TestStoreCatalogOverlayBelongsToEachStore(t *testing.T) {
	fx := newSubscriptionFixture(t)
	first := fx.publish(t, publicationModule, publicationSecond)
	frozen := fx.stored(t, first.ID)
	one, two := fx.subscribe(t, first.ID), fx.secondStore(t, first.ID)
	price, other := 1500.5, 900.0
	mine, err := fx.subscriptions.SetProduct(fx.ctx, fx.product(rlsOrgB, one.ID, 0, domain.StoreCatalogOverlay{DisplayName: "Roma", RetailPrice: &price, RetailCurrency: "MXN", Notes: "SECRETO"}))
	if err != nil || mine.Version != 1 || *mine.RetailPrice != price {
		t.Fatalf("mine = %+v err=%v", mine, err)
	}
	if _, err := fx.subscriptions.SetProduct(fx.ctx, fx.product(rlsOrgC, two.ID, 0, domain.StoreCatalogOverlay{DisplayName: "Milán", RetailPrice: &other, RetailCurrency: "USD"})); err != nil {
		t.Fatal(err)
	}
	shown := func(organizationID, id string) domain.StoreCatalogOverlay {
		t.Helper()
		content, err := fx.content(t, organizationID, id, "")
		if err != nil || len(content.Items) != 2 || content.Items[0].Product.Name != "Bajo 60" {
			t.Fatalf("content = %+v err=%v", content, err)
		}
		return content.Overlays[publicationModule]
	}
	if a, b := shown(rlsOrgB, one.ID), shown(rlsOrgC, two.ID); a.DisplayName != "Roma" || b.DisplayName != "Milán" || *b.RetailPrice != other {
		t.Fatalf("the stores show %+v and %+v", a, b)
	}
	if fx.stored(t, first.ID) != frozen {
		t.Fatal("a store changed the publication of the factory")
	}

	// A new version keeps what the store wrote, and says that it is affected.
	fx.exec(t, `UPDATE modules SET name='Bajo renombrado', version=version+1 WHERE id=$1`, publicationModule)
	second := fx.publish(t, publicationModule, publicationSecond)
	if review := fx.update(t, one.ID); !slices.Equal(review.CustomizedProductIDs, []string{publicationModule}) {
		t.Fatalf("review = %+v", review)
	}
	updated, err := fx.subscriptions.ApplyUpdate(fx.ctx, fx.by(rlsOrgB, one, second.ID))
	if err != nil {
		t.Fatal(err)
	}
	content, err := fx.content(t, rlsOrgB, one.ID, "")
	if err != nil || content.Items[0].Product.Name != "Bajo renombrado" || content.Overlays[publicationModule].DisplayName != "Roma" {
		t.Fatalf("after the update = %+v err=%v", content, err)
	}

	for name, tc := range map[string]struct {
		cmd  application.StoreCatalogProductCommand
		want error
	}{
		"twice for the first time": {fx.product(rlsOrgB, one.ID, 0, domain.StoreCatalogOverlay{}), storage.ErrVersionConflict},
		"an old screen":            {fx.product(rlsOrgB, one.ID, 7, domain.StoreCatalogOverlay{}), storage.ErrVersionConflict},
		"the factory":              {fx.product(rlsOrgA, one.ID, 1, domain.StoreCatalogOverlay{}), application.ErrCatalogSubscriptionNotOfStore},
		"the other store":          {fx.product(rlsOrgC, one.ID, 1, domain.StoreCatalogOverlay{}), storage.ErrCatalogSubscriptionNotFound},
		"a price without currency": {fx.product(rlsOrgB, one.ID, 1, domain.StoreCatalogOverlay{RetailPrice: &price}), application.ErrInvalidStoreCatalogProduct},
	} {
		if _, err := fx.subscriptions.SetProduct(fx.ctx, tc.cmd); !errors.Is(err, tc.want) {
			t.Errorf("%s = %v want %v", name, err, tc.want)
		}
	}
	if cleared, err := fx.subscriptions.SetProduct(fx.ctx, fx.product(rlsOrgB, one.ID, 1, domain.StoreCatalogOverlay{})); err != nil || cleared.DisplayName != "" || cleared.RetailPrice != nil || cleared.Version != 2 {
		t.Fatalf("cleared = %+v err=%v", cleared, err)
	}
	if _, err := fx.subscriptions.End(fx.ctx, fx.by(rlsOrgB, updated, "")); err != nil {
		t.Fatal(err)
	}
	if _, err := fx.subscriptions.SetProduct(fx.ctx, fx.product(rlsOrgB, one.ID, 2, domain.StoreCatalogOverlay{})); !errors.Is(err, application.ErrCatalogSubscriptionEnded) {
		t.Fatalf("changed after the end: %v", err)
	}
	var outside, own int
	if err := fx.admin.QueryRow(fx.ctx, `SELECT count(*) FILTER (WHERE organization_id = $1), count(*) FILTER (WHERE organization_id = $2)
		FROM security_audit_events WHERE event_type = 'store_catalog_product_changed'`, rlsOrgA, rlsOrgB).Scan(&outside, &own); err != nil || outside != 0 || own != 2 {
		t.Fatalf("events: factory %d, store %d, err=%v", outside, own, err)
	}
}

// The rules hold for statements written by hand under the application's role.
func TestStoreCatalogOverlayDirectSQL(t *testing.T) {
	fx := newSubscriptionFixture(t)
	subscription := fx.subscribe(t, fx.publish(t, publicationModule).ID)
	if _, err := fx.subscriptions.SetProduct(fx.ctx, fx.product(rlsOrgB, subscription.ID, 0, domain.StoreCatalogOverlay{DisplayName: "Roma"})); err != nil {
		t.Fatal(err)
	}
	insert := func(store string) string {
		return `INSERT INTO store_catalog_overlays (store_organization_id, factory_organization_id, product_id) VALUES ('` + store + `', '` + rlsOrgA + `', $1)`
	}
	for name, tc := range map[string]struct{ organization, user, sql, id, code string }{
		"a product it does not have":  {rlsOrgB, rlsUserB, insert(rlsOrgB), publicationSecond, "23514"},
		"a store without the catalog": {rlsOrgC, rlsUserC, insert(rlsOrgC), publicationModule, "23514"},
		"the factory writes for it":   {rlsOrgA, rlsUserA, insert(rlsOrgB), publicationModule, "42501"},
		"move to another product":     {rlsOrgB, rlsUserB, `UPDATE store_catalog_overlays SET product_id=$1, version=version+1`, publicationSecond, "42501"},
		"skip the version":            {rlsOrgB, rlsUserB, `UPDATE store_catalog_overlays SET hidden=true WHERE product_id=$1`, publicationModule, "23514"},
		"a price without currency":    {rlsOrgB, rlsUserB, `UPDATE store_catalog_overlays SET retail_price=1, version=version+1 WHERE product_id=$1`, publicationModule, "23514"},
		"delete it":                   {rlsOrgB, rlsUserB, `DELETE FROM store_catalog_overlays WHERE product_id=$1`, publicationModule, "42501"},
	} {
		withRLSActor(t, fx.app, tc.organization, tc.user, func(tx pgx.Tx) {
			_, err := tx.Exec(fx.ctx, tc.sql, tc.id)
			var pgErr *pgconn.PgError
			if !errors.As(err, &pgErr) || pgErr.Code != tc.code {
				t.Errorf("%s = %v want %s", name, err, tc.code)
			}
		})
	}
	for organization, user := range map[string]string{rlsOrgA: rlsUserA, rlsOrgC: rlsUserC} {
		withRLSActor(t, fx.app, organization, user, func(tx pgx.Tx) {
			var visible int
			if err := tx.QueryRow(fx.ctx, `SELECT count(*) FROM store_catalog_overlays`).Scan(&visible); err != nil || visible != 0 {
				t.Errorf("%s reads the data of the store: %d %v", organization, visible, err)
			}
		})
	}
}

func TestStoreCatalogOverlayConcurrencyAndRollback(t *testing.T) {
	fx := newSubscriptionFixture(t)
	subscription := fx.subscribe(t, fx.publish(t, publicationModule).ID)
	for version := range int64(2) { // the first time, and a change
		var wg sync.WaitGroup
		results := make([]error, 6)
		for i := range results {
			wg.Add(1)
			go func() {
				defer wg.Done()
				_, results[i] = fx.subscriptions.SetProduct(fx.ctx, fx.product(rlsOrgB, subscription.ID, version, domain.StoreCatalogOverlay{Hidden: true}))
			}()
		}
		wg.Wait()
		won := 0
		for _, err := range results {
			if err == nil {
				won++
			} else if !errors.Is(err, storage.ErrVersionConflict) {
				t.Errorf("race: %v", err)
			}
		}
		if won != 1 {
			t.Fatalf("%d won from version %d", won, version)
		}
	}
	fx.exec(t, `CREATE FUNCTION refuse_overlay_audit() RETURNS TRIGGER LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'no audit'; END $$`)
	fx.exec(t, `CREATE TRIGGER refuse_overlay_audit BEFORE INSERT ON security_audit_events FOR EACH ROW EXECUTE FUNCTION refuse_overlay_audit()`)
	if _, err := fx.subscriptions.SetProduct(fx.ctx, fx.product(rlsOrgB, subscription.ID, 2, domain.StoreCatalogOverlay{DisplayName: "Roma"})); err == nil {
		t.Fatal("changed without evidence")
	}
	var name string
	var version int64
	if err := fx.admin.QueryRow(fx.ctx, `SELECT display_name, version FROM store_catalog_overlays`).Scan(&name, &version); err != nil || name != "" || version != 2 {
		t.Fatalf("half a change: %q %d %v", name, version, err)
	}

	raw, err := os.ReadFile("../../db/migration/000221_store_catalog_overlays.down.sql")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := fx.admin.Exec(fx.ctx, string(raw)); err == nil || !strings.Contains(err.Error(), "cannot roll back 000221") {
		t.Fatalf("rolled back over facts: %v", err)
	}
}

func TestStoreCatalogOverlaysMigration(t *testing.T) {
	pool := multiOrgFreshMigrationDB(t)
	identityApplyThrough(t, pool, 220)
	up, down := "000221_store_catalog_overlays.up.sql", "000221_store_catalog_overlays.down.sql"
	applyMigrationFile(t, pool, up)
	applyMigrationFile(t, pool, down)
	var left int
	if err := pool.QueryRow(context.Background(), `SELECT (SELECT count(*) FROM pg_class WHERE relname LIKE 'store_catalog_overlay%')
		+ (SELECT count(*) FROM pg_proc WHERE proname = 'guard_store_catalog_overlay')
		+ (SELECT count(*) FROM rls_policy_inventory WHERE table_name = 'store_catalog_overlays')`).Scan(&left); err != nil || left != 0 {
		t.Fatalf("the way back left %d objects, err=%v", left, err)
	}
	applyMigrationFile(t, pool, up)
}
