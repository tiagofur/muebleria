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

// Suscripción de las tiendas al catálogo de su fábrica (#454) con PostgreSQL
// real y el rol de la aplicación.

type subscriptionFixture struct {
	*publicationFixture
	subscriptions *application.CatalogSubscriptionService
	relationship  *domain.OrganizationRelationship
}

// The factory A sells through the store B with every permission.
func newSubscriptionFixture(t *testing.T) *subscriptionFixture {
	t.Helper()
	fx := &subscriptionFixture{publicationFixture: newPublicationFixture(t)}
	fx.subscriptions = application.NewCatalogSubscriptionService(fx.store)
	fx.relationship = fx.activate(t)
	fx.allow(t, "catalog:consume,catalog:receive_updates,quote:submit")
	return fx
}

// allow leaves the relationship with these permissions, as if both agreed.
func (fx *subscriptionFixture) allow(t *testing.T, capabilities string) {
	t.Helper()
	fx.exec(t, `ALTER TABLE organization_relationships DISABLE TRIGGER USER`)
	fx.exec(t, `UPDATE organization_relationships SET capabilities=$2::text[] WHERE id=$1`, fx.relationship.ID, "{"+capabilities+"}")
	fx.exec(t, `ALTER TABLE organization_relationships ENABLE TRIGGER USER`)
}

func (fx *subscriptionFixture) by(organizationID string, subscription *domain.StoreCatalogSubscription, publicationID string) application.CatalogSubscriptionCommand {
	cmd := application.CatalogSubscriptionCommand{RelationshipActor: fx.actor(organizationID), RelationshipID: fx.relationship.ID, PublicationID: publicationID}
	if subscription != nil {
		cmd.SubscriptionID, cmd.ExpectedVersion = subscription.ID, subscription.Version
	}
	return cmd
}

func (fx *subscriptionFixture) subscribe(t *testing.T, publicationID string) *domain.StoreCatalogSubscription {
	t.Helper()
	out, err := fx.subscriptions.Subscribe(fx.ctx, fx.by(rlsOrgB, nil, publicationID))
	if err != nil {
		t.Fatalf("subscribe: %v", err)
	}
	return out
}

// get runs what an HTTP read does inside the transaction of the request.
func (fx *subscriptionFixture) get(t *testing.T, organizationID, id string) (out *domain.StoreCatalogSubscription, err error) {
	t.Helper()
	fx.in(t, organizationID, func(ctx context.Context) { out, err = fx.subscriptions.Get(ctx, id) })
	return out, err
}

func (fx *subscriptionFixture) content(t *testing.T, organizationID, id, publicationID string) (out *application.StoreCatalogContent, err error) {
	t.Helper()
	fx.in(t, organizationID, func(ctx context.Context) {
		out, err = fx.subscriptions.Content(ctx, organizationID, id, publicationID, false)
	})
	return out, err
}

func (fx *subscriptionFixture) update(t *testing.T, id string) *application.CatalogUpdateReview {
	t.Helper()
	var out *application.CatalogUpdateReview
	var err error
	fx.in(t, rlsOrgB, func(ctx context.Context) { out, err = fx.subscriptions.ReviewUpdate(ctx, rlsOrgB, id) })
	if err != nil {
		t.Fatalf("update: %v", err)
	}
	return out
}

func (fx *subscriptionFixture) offers(t *testing.T, organizationID string) []application.CatalogFactoryOffer {
	t.Helper()
	var out []application.CatalogFactoryOffer
	var err error
	fx.in(t, organizationID, func(ctx context.Context) { out, err = fx.subscriptions.Offers(ctx, organizationID) })
	if err != nil {
		t.Fatalf("offers: %v", err)
	}
	return out
}

func TestCatalogSubscriptionLifecycle(t *testing.T) {
	fx := newSubscriptionFixture(t)
	if offers := fx.offers(t, rlsOrgB); len(offers) != 0 {
		t.Fatalf("a factory without publications offers %+v", offers)
	}
	first := fx.publish(t, publicationModule, publicationSecond)
	offers := fx.offers(t, rlsOrgB)
	if len(offers) != 1 || offers[0].Offer.PublicationID != first.ID || offers[0].Offer.Version != 1 || offers[0].Offer.ProductCount != 2 {
		t.Fatalf("offers = %+v", offers)
	}
	if offers := fx.offers(t, rlsOrgA); len(offers) != 0 {
		t.Fatalf("the factory is offered its own catalog: %+v", offers)
	}
	subscription := fx.subscribe(t, first.ID)
	if subscription.Status != domain.CatalogSubscriptionActive || subscription.CatalogVersion != 1 || subscription.Update != nil ||
		subscription.Store().ID != rlsOrgB || subscription.Factory().ID != rlsOrgA {
		t.Fatalf("subscription = %+v", subscription)
	}
	if offers := fx.offers(t, rlsOrgB); len(offers) != 0 {
		t.Fatalf("still offered = %+v", offers)
	}
	if _, err := fx.subscriptions.Subscribe(fx.ctx, fx.by(rlsOrgB, nil, first.ID)); !errors.Is(err, storage.ErrCatalogSubscriptionExists) {
		t.Fatalf("subscribed twice: %v", err)
	}

	// The factory renames a piece and withdraws the other: the store stays.
	fx.exec(t, `UPDATE modules SET name='Bajo renombrado', version=version+1 WHERE id=$1`, publicationModule)
	second := fx.publish(t, publicationModule)
	current, err := fx.content(t, rlsOrgB, subscription.ID, "")
	if err != nil || len(current.Items) != 2 || current.Items[0].Product.Name != "Bajo 60" || current.Items[0].SourceFingerprint != "" {
		t.Fatalf("content = %+v err=%v", current, err)
	}
	review := fx.update(t, subscription.ID)
	if review.Update == nil || review.Update.PublicationID != second.ID || !review.Breaking() || len(review.Changes) != 2 {
		t.Fatalf("update = %+v", review)
	}
	if next, err := fx.content(t, rlsOrgB, subscription.ID, second.ID); err != nil || len(next.Items) != 1 {
		t.Fatalf("offered content = %+v err=%v", next, err)
	}
	updated, err := fx.subscriptions.ApplyUpdate(fx.ctx, fx.by(rlsOrgB, subscription, second.ID))
	if err != nil || updated.CatalogVersion != 2 || updated.Version != 2 || updated.Update != nil || !updated.LastAppliedAt.After(subscription.LastAppliedAt) {
		t.Fatalf("updated = %+v err=%v", updated, err)
	}
	for name, tc := range map[string]struct {
		cmd  application.CatalogSubscriptionCommand
		want error
	}{
		"an old screen":          {fx.by(rlsOrgB, subscription, second.ID), storage.ErrVersionConflict},
		"back to an older one":   {fx.by(rlsOrgB, updated, first.ID), storage.ErrCatalogVersionUnavailable},
		"an invented version":    {fx.by(rlsOrgB, updated, rlsOrgC), storage.ErrCatalogVersionUnavailable},
		"the factory applies it": {fx.by(rlsOrgA, updated, second.ID), application.ErrCatalogSubscriptionNotOfStore},
		"a stranger applies it":  {fx.by(rlsOrgC, updated, second.ID), storage.ErrCatalogSubscriptionNotFound},
	} {
		if _, err := fx.subscriptions.ApplyUpdate(fx.ctx, tc.cmd); !errors.Is(err, tc.want) {
			t.Errorf("%s = %v want %v", name, err, tc.want)
		}
	}

	// Retired: the store keeps it, and it is nobody's update.
	third := func() *domain.CatalogPublication {
		fx.exec(t, `UPDATE modules SET name='Bajo final', version=version+1 WHERE id=$1`, publicationModule)
		return fx.publish(t, publicationModule)
	}()
	for _, publication := range []*domain.CatalogPublication{second, third} {
		if _, err := fx.catalog.Retire(fx.ctx, fx.command(publication)); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := fx.subscriptions.ApplyUpdate(fx.ctx, fx.by(rlsOrgB, updated, third.ID)); !errors.Is(err, storage.ErrCatalogVersionUnavailable) {
		t.Fatalf("applied a retired version: %v", err)
	}
	if _, err := fx.content(t, rlsOrgB, subscription.ID, third.ID); !errors.Is(err, storage.ErrCatalogVersionUnavailable) {
		t.Fatalf("read a retired version nobody used: %v", err)
	}
	seen, err := fx.get(t, rlsOrgA, subscription.ID)
	if err != nil || seen.CatalogVersion != 2 || seen.PublicationStatus != domain.CatalogPublicationRetired || seen.Update != nil || seen.Store().Name == "" {
		t.Fatalf("the factory sees %+v err=%v", seen, err)
	}

	ended, err := fx.subscriptions.End(fx.ctx, fx.by(rlsOrgB, updated, ""))
	if err != nil || ended.Status != domain.CatalogSubscriptionEnded || ended.EndedAt == nil || ended.CatalogVersion != 2 {
		t.Fatalf("ended = %+v err=%v", ended, err)
	}
	if _, err := fx.subscriptions.End(fx.ctx, fx.by(rlsOrgB, ended, "")); !errors.Is(err, application.ErrCatalogSubscriptionEnded) {
		t.Fatalf("ended twice: %v", err)
	}
	// Everything the store used still resolves.
	for _, publication := range []*domain.CatalogPublication{first, second} {
		if _, err := fx.content(t, rlsOrgB, subscription.ID, publication.ID); err != nil {
			t.Errorf("version %d no longer resolves: %v", publication.Version, err)
		}
	}
	var events []string
	if err := fx.admin.QueryRow(fx.ctx, `SELECT array_agg(organization_id::text || ':' || event_type) FROM security_audit_events
		WHERE event_type LIKE 'relationship_catalog_%'`).Scan(&events); err != nil {
		t.Fatal(err)
	}
	slices.Sort(events)
	want := []string{}
	for _, organization := range []string{rlsOrgA, rlsOrgB} {
		for _, event := range []string{"ended", "subscribed", "updated"} {
			want = append(want, organization+":relationship_catalog_"+event)
		}
	}
	slices.Sort(want)
	if !slices.Equal(events, want) {
		t.Fatalf("events = %v", events)
	}
}

func TestCatalogSubscriptionFollowsTheRelationship(t *testing.T) {
	fx := newSubscriptionFixture(t)
	first := fx.publish(t, publicationModule, publicationSecond)
	for name, tc := range map[string]struct {
		cmd  application.CatalogSubscriptionCommand
		want error
	}{
		"the factory": {fx.by(rlsOrgA, nil, first.ID), application.ErrRelationshipCapabilityDenied},
		"a stranger":  {fx.by(rlsOrgC, nil, first.ID), storage.ErrRelationshipNotFound},
		"no version":  {fx.by(rlsOrgB, nil, rlsOrgC), storage.ErrCatalogVersionUnavailable},
	} {
		if _, err := fx.subscriptions.Subscribe(fx.ctx, tc.cmd); !errors.Is(err, tc.want) {
			t.Errorf("%s subscribed: %v", name, err)
		}
	}
	fx.allow(t, "quote:submit")
	if offers := fx.offers(t, rlsOrgB); len(offers) != 0 {
		t.Fatalf("offered without the permission: %+v", offers)
	}
	if _, err := fx.subscriptions.Subscribe(fx.ctx, fx.by(rlsOrgB, nil, first.ID)); !errors.Is(err, application.ErrRelationshipCapabilityDenied) {
		t.Fatalf("subscribed without the permission: %v", err)
	}

	// Using the catalog does not bring its updates.
	fx.allow(t, "catalog:consume")
	subscription := fx.subscribe(t, first.ID)
	second := fx.publish(t, publicationModule)
	held, err := fx.get(t, rlsOrgB, subscription.ID)
	if err != nil || held.Update == nil || held.CanUpdate() {
		t.Fatalf("held = %+v err=%v", held, err)
	}
	if review := fx.update(t, subscription.ID); review.Update != nil || len(review.Changes) != 0 {
		t.Fatalf("reviewed without the permission: %+v", review)
	}
	if _, err := fx.content(t, rlsOrgB, subscription.ID, second.ID); !errors.Is(err, storage.ErrCatalogVersionUnavailable) {
		t.Fatalf("read an update without the permission: %v", err)
	}
	if _, err := fx.subscriptions.ApplyUpdate(fx.ctx, fx.by(rlsOrgB, subscription, second.ID)); !errors.Is(err, application.ErrRelationshipCapabilityDenied) {
		t.Fatalf("updated without the permission: %v", err)
	}

	fx.allow(t, "catalog:consume,catalog:receive_updates")
	suspended, err := fx.service.SuspendRelationship(fx.ctx, fx.latest(rlsOrgA))
	if err != nil {
		t.Fatal(err)
	}
	stopped, err := fx.get(t, rlsOrgB, subscription.ID)
	if err != nil || stopped.Status != domain.CatalogSubscriptionSuspended || stopped.Update != nil {
		t.Fatalf("stopped = %+v err=%v", stopped, err)
	}
	if _, err := fx.subscriptions.ApplyUpdate(fx.ctx, fx.by(rlsOrgB, subscription, second.ID)); !errors.Is(err, application.ErrRelationshipNotActive) {
		t.Fatalf("a suspended store updated: %v", err)
	}
	if _, err := fx.content(t, rlsOrgB, subscription.ID, second.ID); !errors.Is(err, storage.ErrCatalogVersionUnavailable) {
		t.Fatalf("a suspended store read the new version: %v", err)
	}
	if content, err := fx.content(t, rlsOrgB, subscription.ID, ""); err != nil || len(content.Items) != 2 {
		t.Fatalf("a suspended store lost what it uses: %v", err)
	}
	if _, err := fx.service.ReactivateRelationship(fx.ctx, fx.relationshipFixture.command(rlsOrgA, suspended)); err != nil {
		t.Fatal(err)
	}
	if again, err := fx.get(t, rlsOrgB, subscription.ID); err != nil || !again.CanUpdate() {
		t.Fatalf("reactivated = %+v err=%v", again, err)
	}
	if _, err := fx.service.TerminateRelationship(fx.ctx, fx.latest(rlsOrgA)); err != nil {
		t.Fatal(err)
	}
	if over, err := fx.get(t, rlsOrgB, subscription.ID); err != nil || over.Status != domain.CatalogSubscriptionEnded {
		t.Fatalf("over = %+v err=%v", over, err)
	}
	if _, err := fx.content(t, rlsOrgB, subscription.ID, ""); err != nil {
		t.Fatalf("a terminated store lost what it used: %v", err)
	}
}

// latest reads the relationship again before commanding it.
func (fx *subscriptionFixture) latest(organizationID string) application.RelationshipCommand {
	var relationship *domain.OrganizationRelationship
	actor := fx.actor(organizationID)
	_ = fx.store.WithinTenantTx(fx.ctx, storage.TenantActor{UserID: actor.UserID, OrganizationID: organizationID, MembershipID: actor.MembershipID}, func(ctx context.Context) (err error) {
		relationship, err = fx.store.GetOrganizationRelationship(ctx, fx.relationship.ID)
		return err
	})
	return fx.relationshipFixture.command(organizationID, relationship)
}

// The rules hold for statements written by hand under the application's role.
func TestCatalogSubscriptionDirectSQL(t *testing.T) {
	fx := newSubscriptionFixture(t)
	first := fx.publish(t, publicationModule, publicationSecond)
	insert := `INSERT INTO store_catalog_subscriptions (relationship_id, store_organization_id, factory_organization_id, current_publication_id)
		VALUES ('` + fx.relationship.ID + `', '%s', '%s', $1)`
	row := func(store, factory string) string {
		return strings.Replace(strings.Replace(insert, "%s", store, 1), "%s", factory, 1)
	}
	refuse := func(name, organization, user, sql, id, code string) {
		t.Helper()
		withRLSActor(t, fx.app, organization, user, func(tx pgx.Tx) {
			_, err := tx.Exec(fx.ctx, sql, id)
			var pgErr *pgconn.PgError
			if !errors.As(err, &pgErr) || pgErr.Code != code {
				t.Errorf("%s = %v want %s", name, err, code)
			}
		})
	}
	// contents counts the rows that the functions hand to an organization.
	contents := func(organization, user, publicationID string) (n int) {
		t.Helper()
		withRLSActor(t, fx.app, organization, user, func(tx pgx.Tx) {
			if err := tx.QueryRow(fx.ctx, `SELECT (SELECT count(*) FROM store_catalog_publication($1)) + (SELECT count(*) FROM store_catalog_publication_items($1))`, publicationID).Scan(&n); err != nil {
				t.Fatal(err)
			}
		})
		return n
	}
	if n := contents(rlsOrgB, rlsUserB, first.ID); n != 0 {
		t.Fatalf("a store without a subscription read %d rows by id", n)
	}
	refuse("the factory subscribes the store", rlsOrgA, rlsUserA, row(rlsOrgB, rlsOrgA), first.ID, "42501")
	refuse("a stranger uses the relationship", rlsOrgC, rlsUserC, row(rlsOrgC, rlsOrgA), first.ID, "42501")
	refuse("a version that does not exist", rlsOrgB, rlsUserB, row(rlsOrgB, rlsOrgA), rlsOrgC, "23514")

	subscription := fx.subscribe(t, first.ID)
	draft := fx.draft(t, publicationModule)
	set := func(assignments string) string {
		return `UPDATE store_catalog_subscriptions SET ` + assignments + `, version=version+1 WHERE id='` + subscription.ID + `' AND $1::uuid IS NOT NULL`
	}
	refuse("a draft", rlsOrgB, rlsUserB, set("current_publication_id=$1"), draft.ID, "23514")
	refuse("the same version", rlsOrgB, rlsUserB, set("current_publication_id=$1"), first.ID, "23514")
	refuse("skip the version", rlsOrgB, rlsUserB, `UPDATE store_catalog_subscriptions SET status='ended' WHERE id=$1`, subscription.ID, "23514")
	refuse("move to another store", rlsOrgB, rlsUserB, set("store_organization_id=$1"), rlsOrgC, "42501")
	refuse("delete it", rlsOrgB, rlsUserB, `DELETE FROM store_catalog_subscriptions WHERE id=$1`, subscription.ID, "42501")
	refuse("invent a used version", rlsOrgB, rlsUserB, `INSERT INTO store_catalog_applied_publications (subscription_id, publication_id, store_organization_id)
		VALUES ('`+subscription.ID+`', $1, '`+rlsOrgB+`')`, draft.ID, "42501")
	if n := contents(rlsOrgB, rlsUserB, draft.ID); n != 0 {
		t.Fatalf("the store read a draft: %d rows", n)
	}
	if n := contents(rlsOrgC, rlsUserC, first.ID); n != 0 {
		t.Fatalf("a stranger read the catalog: %d rows", n)
	}
	if n := contents(rlsOrgB, rlsUserB, first.ID); n != 3 {
		t.Fatalf("the store reads %d rows of its catalog", n)
	}

	second, err := fx.catalog.Publish(fx.ctx, fx.reviewed(t, draft))
	if err != nil {
		t.Fatal(err)
	}
	fx.allow(t, "catalog:consume")
	refuse("an update that was not agreed", rlsOrgB, rlsUserB, set("current_publication_id=$1"), second.ID, "42501")

	// The factory reads who uses its catalog and changes nothing; the private
	// tables stay closed to the store.
	withRLSActor(t, fx.app, rlsOrgA, rlsUserA, func(tx pgx.Tx) {
		var visible int
		if err := tx.QueryRow(fx.ctx, `SELECT count(*) FROM store_catalog_subscriptions`).Scan(&visible); err != nil || visible != 1 {
			t.Fatalf("the factory sees %d subscriptions, err=%v", visible, err)
		}
		tag, err := tx.Exec(fx.ctx, `UPDATE store_catalog_subscriptions SET status='ended', version=version+1`)
		if err != nil || tag.RowsAffected() != 0 {
			t.Fatalf("the factory changed %d subscriptions, err=%v", tag.RowsAffected(), err)
		}
	})
	withRLSActor(t, fx.app, rlsOrgB, rlsUserB, func(tx pgx.Tx) {
		var visible int
		if err := tx.QueryRow(fx.ctx, `SELECT (SELECT count(*) FROM catalog_publications) + (SELECT count(*) FROM catalog_publication_items)`).Scan(&visible); err != nil || visible != 0 {
			t.Fatalf("the store sees %d private rows, err=%v", visible, err)
		}
	})
	withRLSActor(t, fx.app, rlsOrgC, rlsUserC, func(tx pgx.Tx) {
		var visible int
		if err := tx.QueryRow(fx.ctx, `SELECT (SELECT count(*) FROM store_catalog_subscriptions) + (SELECT count(*) FROM offered_catalog_publication($1))
			+ (SELECT count(*) FROM subscribed_catalog_version($2))`, fx.relationship.ID, subscription.ID).Scan(&visible); err != nil || visible != 0 {
			t.Fatalf("a stranger sees %d rows, err=%v", visible, err)
		}
	})
}

func TestCatalogSubscriptionConcurrency(t *testing.T) {
	fx := newSubscriptionFixture(t)
	first := fx.publish(t, publicationModule, publicationSecond)
	race := func(want error, run func() error) {
		t.Helper()
		var wg sync.WaitGroup
		results := make([]error, 6)
		for i := range results {
			wg.Add(1)
			go func() { defer wg.Done(); results[i] = run() }()
		}
		wg.Wait()
		won := 0
		for _, err := range results {
			if err == nil {
				won++
			} else if !errors.Is(err, want) {
				t.Errorf("race: %v", err)
			}
		}
		if won != 1 {
			t.Fatalf("%d won", won)
		}
	}
	var subscription *domain.StoreCatalogSubscription
	var mu sync.Mutex
	race(storage.ErrCatalogSubscriptionExists, func() error {
		out, err := fx.subscriptions.Subscribe(fx.ctx, fx.by(rlsOrgB, nil, first.ID))
		if err == nil {
			mu.Lock()
			subscription = out
			mu.Unlock()
		}
		return err
	})
	second := fx.publish(t, publicationModule)
	race(storage.ErrVersionConflict, func() error {
		_, err := fx.subscriptions.ApplyUpdate(fx.ctx, fx.by(rlsOrgB, subscription, second.ID))
		return err
	})

	// A retirement that has not finished is not outrun: the update waits for it.
	third := func() *domain.CatalogPublication {
		fx.exec(t, `UPDATE modules SET name='Bajo final', version=version+1 WHERE id=$1`, publicationModule)
		return fx.publish(t, publicationModule)
	}()
	current, err := fx.get(t, rlsOrgB, subscription.ID)
	if err != nil {
		t.Fatal(err)
	}
	applied := make(chan error, 1)
	if err := pgx.BeginFunc(fx.ctx, fx.admin, func(tx pgx.Tx) error {
		if _, err := tx.Exec(fx.ctx, `UPDATE catalog_publications SET status='retired', retire_reason='x', revision=revision+1 WHERE id=$1`, third.ID); err != nil {
			return err
		}
		go func() {
			_, err := fx.subscriptions.ApplyUpdate(fx.ctx, fx.by(rlsOrgB, current, third.ID))
			applied <- err
		}()
		_, err := tx.Exec(fx.ctx, `SELECT pg_sleep(0.5)`)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if err := <-applied; !errors.Is(err, storage.ErrCatalogVersionUnavailable) {
		t.Fatalf("applied a version that was being retired: %v", err)
	}
}

// Without its evidence, the store does not move.
func TestCatalogSubscriptionFailsWhole(t *testing.T) {
	fx := newSubscriptionFixture(t)
	subscription := fx.subscribe(t, fx.publish(t, publicationModule, publicationSecond).ID)
	second := fx.publish(t, publicationModule)
	fx.exec(t, `CREATE FUNCTION refuse_subscription_audit() RETURNS TRIGGER LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'no audit'; END $$`)
	fx.exec(t, `CREATE TRIGGER refuse_subscription_audit BEFORE INSERT ON security_audit_events FOR EACH ROW EXECUTE FUNCTION refuse_subscription_audit()`)
	if _, err := fx.subscriptions.ApplyUpdate(fx.ctx, fx.by(rlsOrgB, subscription, second.ID)); err == nil {
		t.Fatal("updated without evidence")
	}
	var applied int
	if err := fx.admin.QueryRow(fx.ctx, `SELECT count(*) FROM store_catalog_applied_publications`).Scan(&applied); err != nil || applied != 1 {
		t.Fatalf("applied = %d err=%v", applied, err)
	}
	if kept, err := fx.get(t, rlsOrgB, subscription.ID); err != nil || kept.Version != 1 || kept.CatalogVersion != 1 {
		t.Fatalf("half an update: %+v err=%v", kept, err)
	}
	fx.exec(t, `DROP TRIGGER refuse_subscription_audit ON security_audit_events`)
	if out, err := fx.subscriptions.ApplyUpdate(fx.ctx, fx.by(rlsOrgB, subscription, second.ID)); err != nil || out.CatalogVersion != 2 {
		t.Fatalf("retry = %+v %v", out, err)
	}
}

func TestCatalogSubscriptionsMigration(t *testing.T) {
	pool := multiOrgFreshMigrationDB(t)
	ctx := context.Background()
	identityApplyThrough(t, pool, 219)
	up, down := "000220_store_catalog_subscriptions.up.sql", "000220_store_catalog_subscriptions.down.sql"
	applyMigrationFile(t, pool, up)
	applyMigrationFile(t, pool, down)
	var left int
	if err := pool.QueryRow(ctx, `SELECT (SELECT count(*) FROM pg_class WHERE relname LIKE 'store_catalog%')
		+ (SELECT count(*) FROM pg_proc WHERE proname LIKE '%store_catalog%' OR proname IN ('offered_catalog_publication', 'store_can_read_catalog_publication', 'subscribed_catalog_version'))
		+ (SELECT count(*) FROM rls_policy_inventory WHERE table_name LIKE 'store_catalog%')`).Scan(&left); err != nil || left != 0 {
		t.Fatalf("the way back left %d objects, err=%v", left, err)
	}
	applyMigrationFile(t, pool, up)

	raw, err := os.ReadFile("../../db/migration/" + down)
	if err != nil {
		t.Fatal(err)
	}
	fx := newSubscriptionFixture(t)
	fx.subscribe(t, fx.publish(t, publicationModule).ID)
	if _, err := fx.admin.Exec(ctx, string(raw)); err == nil || !strings.Contains(err.Error(), "cannot roll back 000220") {
		t.Fatalf("rolled back over facts: %v", err)
	}
}

// One row each: with the default estimate the list of subscriptions looked
// like a million rows and was compiled before every first run.
func TestCatalogSubscriptionEstimatesMigration(t *testing.T) {
	pool := multiOrgFreshMigrationDB(t)
	identityApplyThrough(t, pool, 223)
	up, down := "000224_catalog_subscription_estimates.up.sql", "000224_catalog_subscription_estimates.down.sql"
	for _, step := range []struct {
		file string
		rows float64
	}{{up, 3}, {down, 3000}, {up, 3}} {
		applyMigrationFile(t, pool, step.file)
		var rows float64
		if err := pool.QueryRow(context.Background(), `SELECT sum(prorows)::float8 FROM pg_proc
			WHERE proname IN ('offered_catalog_publication','store_catalog_publication','subscribed_catalog_version')`).Scan(&rows); err != nil || rows != step.rows {
			t.Fatalf("%s left estimates of %v rows, err=%v", step.file, rows, err)
		}
	}
}
