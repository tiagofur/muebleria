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

// Publicaciones del catálogo (#454) con PostgreSQL real y el rol de la aplicación.

const (
	publicationModule = "50000000-0000-0000-0000-000000000001"
	publicationSecond = "54000000-0000-0000-0000-000000000002"
	publicationBoard  = "54000000-0000-0000-0000-000000000003"
	publicationGroup  = "54000000-0000-0000-0000-000000000004"
)

type publicationFixture struct {
	*relationshipFixture
	catalog *application.CatalogPublicationService
}

// The factory A has two pieces of furniture, each with one body board.
func newPublicationFixture(t *testing.T) *publicationFixture {
	t.Helper()
	fx := &publicationFixture{relationshipFixture: newRelationshipFixture(t)}
	fx.catalog = application.NewCatalogPublicationService(fx.store)
	fx.exec(t, `UPDATE modules SET code='BJ-60', name='Bajo 60', width_mm=600, height_mm=720, depth_mm=560, base_labor_cost=987654, notes='SECRETO' WHERE id=$1`, publicationModule)
	fx.exec(t, `INSERT INTO modules (id, code, name, width_mm, height_mm, depth_mm, organization_id) VALUES ($1, 'BJ-80', 'Bajo 80', 800, 720, 560, $2)`, publicationSecond, rlsOrgA)
	fx.exec(t, `INSERT INTO material_boards (id, code, name, manufacturer, width_mm, length_mm, thickness_mm, board_price, organization_id)
		VALUES ($1, 'BLANCO', 'Blanco', 'SECRETO', 1830, 2440, 18, 987654, $2)`, publicationBoard, rlsOrgA)
	fx.exec(t, `INSERT INTO option_groups (id, code, name, kind, required, organization_id) VALUES ($1, 'CUERPO', 'Cuerpo', 'board', true, $2)`, publicationGroup, rlsOrgA)
	fx.exec(t, `INSERT INTO option_group_members (option_group_id, entity_id, organization_id) VALUES ($1, $2, $3)`, publicationGroup, publicationBoard, rlsOrgA)
	fx.exec(t, `INSERT INTO board_parts (module_id, code, description, quantity, length_mm, width_mm, option_role, organization_id)
		SELECT id, 'SECRETO', 'SECRETO', 2, 700, 560, 'CUERPO', organization_id FROM modules WHERE id = ANY($1::uuid[])`, []string{publicationModule, publicationSecond})
	return fx
}

func (fx *publicationFixture) command(publication *domain.CatalogPublication, products ...string) application.CatalogPublicationCommand {
	cmd := application.CatalogPublicationCommand{RelationshipActor: fx.actor(rlsOrgA), ProductIDs: products, Reason: "fin de temporada"}
	if publication != nil {
		cmd.PublicationID, cmd.ExpectedRevision = publication.ID, publication.Revision
	}
	return cmd
}

func (fx *publicationFixture) draft(t *testing.T, products ...string) *domain.CatalogPublication {
	t.Helper()
	out, err := fx.catalog.CreateDraft(fx.ctx, fx.command(nil, products...))
	if err != nil {
		t.Fatalf("draft: %v", err)
	}
	return out
}

func (fx *publicationFixture) review(t *testing.T, id string) *application.CatalogPublicationReview {
	t.Helper()
	out, err := fx.catalog.Review(fx.ctx, fx.actor(rlsOrgA), id)
	if err != nil {
		t.Fatalf("review: %v", err)
	}
	return out
}

func (fx *publicationFixture) reviewed(t *testing.T, draft *domain.CatalogPublication) application.CatalogPublicationCommand {
	t.Helper()
	cmd := fx.command(draft)
	cmd.ReviewedFingerprint = fx.review(t, draft.ID).SourceFingerprint
	return cmd
}

func (fx *publicationFixture) publish(t *testing.T, products ...string) *domain.CatalogPublication {
	t.Helper()
	out, err := fx.catalog.Publish(fx.ctx, fx.reviewed(t, fx.draft(t, products...)))
	if err != nil {
		t.Fatalf("publish: %v", err)
	}
	return out
}

// stored is everything the database keeps of the publications.
func (fx *publicationFixture) stored(t *testing.T, id string) string {
	t.Helper()
	var out string
	if err := fx.admin.QueryRow(fx.ctx, `SELECT row_to_json(p)::text || COALESCE((SELECT string_agg(row_to_json(i)::text, '|' ORDER BY position)
		FROM catalog_publication_items i WHERE i.publication_id = p.id), '') FROM catalog_publications p WHERE id = $1`, id).Scan(&out); err != nil {
		t.Fatal(err)
	}
	return out
}

func TestCatalogPublicationLifecycle(t *testing.T) {
	fx := newPublicationFixture(t)
	draft := fx.draft(t, publicationSecond, publicationModule, publicationModule)
	if draft.Status != domain.CatalogPublicationDraft || draft.Version != 0 || draft.Revision != 1 || len(draft.ProductIDs) != 2 {
		t.Fatalf("draft = %+v", draft)
	}
	if _, err := fx.catalog.CreateDraft(fx.ctx, fx.command(nil)); !errors.Is(err, storage.ErrCatalogPublicationDraftExists) {
		t.Fatalf("a second draft: %v", err)
	}
	reviewed := fx.reviewed(t, draft)
	first, err := fx.catalog.Publish(fx.ctx, reviewed)
	if err != nil || first.Status != domain.CatalogPublicationPublished || first.Version != 1 || first.PublishedAt == nil || first.ContentFingerprint == "" {
		t.Fatalf("published = %+v err=%v", first, err)
	}
	frozen := fx.stored(t, first.ID)
	for _, private := range []string{"SECRETO", "987654"} {
		if strings.Contains(frozen, private) {
			t.Fatalf("the publication keeps %s: %s", private, frozen)
		}
	}
	if _, err := fx.catalog.UpdateDraft(fx.ctx, fx.command(first, publicationModule)); !errors.Is(err, application.ErrCatalogPublicationStatusConflict) {
		t.Fatalf("a published version was edited: %v", err)
	}

	// The factory goes on working: what it published stays as it was.
	fx.exec(t, `UPDATE modules SET name='Bajo renombrado', version=version+1 WHERE id=$1`, publicationModule)
	fx.exec(t, `DELETE FROM modules WHERE id=$1`, publicationSecond)
	if fx.stored(t, first.ID) != frozen {
		t.Fatal("editing the catalog changed a published version")
	}
	content, err := fx.catalog.Content(fx.ctx, fx.actor(rlsOrgA), first.ID)
	if err != nil || len(content.Items) != 2 || content.Items[0].Product.Name != "Bajo 60" {
		t.Fatalf("content = %+v err=%v", content, err)
	}

	next := fx.draft(t, publicationModule, publicationSecond)
	review := fx.review(t, next.ID)
	if review.Base == nil || review.Base.ID != first.ID || !review.Breaking() || len(review.Changes) != 2 ||
		len(review.Issues) != 1 || review.Issues[0].Code != domain.CatalogIssueProductMissing {
		t.Fatalf("review = %+v", review)
	}
	var notReady *application.CatalogPublicationNotReadyError
	if _, err := fx.catalog.Publish(fx.ctx, fx.reviewed(t, next)); !errors.As(err, &notReady) {
		t.Fatalf("published a product that does not exist: %v", err)
	}
	next, err = fx.catalog.UpdateDraft(fx.ctx, fx.command(next, publicationModule))
	if err != nil || next.Revision != 2 {
		t.Fatalf("updated = %+v err=%v", next, err)
	}
	stale := fx.reviewed(t, next)
	fx.exec(t, `UPDATE modules SET width_mm=650, version=version+1 WHERE id=$1`, publicationModule)
	if _, err := fx.catalog.Publish(fx.ctx, stale); !errors.Is(err, application.ErrCatalogPublicationStale) {
		t.Fatalf("published something nobody reviewed: %v", err)
	}
	second, err := fx.catalog.Publish(fx.ctx, fx.reviewed(t, next))
	if err != nil || second.Version != 2 {
		t.Fatalf("second = %+v err=%v", second, err)
	}
	if fx.stored(t, first.ID) != frozen {
		t.Fatal("publishing changed the earlier version")
	}
	same := fx.draft(t, publicationModule)
	if review := fx.review(t, same.ID); len(review.Changes) != 0 || len(review.Issues) != 1 || review.Issues[0].Code != domain.CatalogIssueUnchanged {
		t.Fatalf("an identical draft = %+v", review)
	}

	retired, err := fx.catalog.Retire(fx.ctx, fx.command(second))
	if err != nil || retired.Status != domain.CatalogPublicationRetired || retired.RetiredAt == nil || retired.RetireReason != "fin de temporada" {
		t.Fatalf("retired = %+v err=%v", retired, err)
	}
	if content, err := fx.catalog.Content(fx.ctx, fx.actor(rlsOrgA), second.ID); err != nil || content.Items[0].Product.WidthMm != 650 {
		t.Fatalf("a retired version does not resolve: %+v %v", content, err)
	}
	// A draft is compared with what the stores can still choose.
	if review := fx.review(t, same.ID); review.Base == nil || review.Base.ID != first.ID {
		t.Fatalf("base after retiring = %+v", review.Base)
	}
	if _, err := fx.catalog.Retire(fx.ctx, fx.command(retired)); !errors.Is(err, application.ErrCatalogPublicationStatusConflict) {
		t.Fatalf("retired twice: %v", err)
	}

	page, err := fx.catalog.List(fx.ctx, fx.actor(rlsOrgA), storage.CatalogPublicationQuery{Limit: 2})
	if err != nil || len(page.Items) != 2 || page.Items[0].ID != same.ID || page.NextCursor == "" {
		t.Fatalf("page = %+v err=%v", page, err)
	}
	page, err = fx.catalog.List(fx.ctx, fx.actor(rlsOrgA), storage.CatalogPublicationQuery{Limit: 2, Cursor: page.NextCursor})
	if err != nil || len(page.Items) != 1 || page.Items[0].ID != first.ID || page.NextCursor != "" {
		t.Fatalf("last page = %+v err=%v", page, err)
	}

	var events []string
	if err := fx.admin.QueryRow(fx.ctx, `SELECT array_agg(event_type || ':' || COALESCE(details->>'version', '') ORDER BY created_at, id)
		FROM security_audit_events WHERE organization_id=$1 AND event_type LIKE 'catalog_publication_%'`, rlsOrgA).Scan(&events); err != nil {
		t.Fatal(err)
	}
	slices.Sort(events)
	if !slices.Equal(events, []string{"catalog_publication_draft_created:", "catalog_publication_draft_created:", "catalog_publication_draft_created:",
		"catalog_publication_draft_updated:", "catalog_publication_published:1", "catalog_publication_published:2", "catalog_publication_retired:2"}) {
		t.Fatalf("events = %v", events)
	}
}

func TestCatalogPublicationBelongsToTheFactory(t *testing.T) {
	fx := newPublicationFixture(t)
	published := fx.publish(t, publicationModule)
	fx.activate(t)
	// Being connected does not open the publications: that needs a subscription.
	for _, organization := range []string{rlsOrgB, rlsOrgC} {
		if _, err := fx.catalog.Get(fx.ctx, fx.actor(organization), published.ID); !errors.Is(err, storage.ErrCatalogPublicationNotFound) {
			t.Errorf("%s read another catalog: %v", organization, err)
		}
		if _, err := fx.catalog.Content(fx.ctx, fx.actor(organization), published.ID); !errors.Is(err, storage.ErrCatalogPublicationNotFound) {
			t.Errorf("%s read another content: %v", organization, err)
		}
		cmd := fx.command(published)
		cmd.RelationshipActor = fx.actor(organization)
		if _, err := fx.catalog.Retire(fx.ctx, cmd); err == nil {
			t.Errorf("%s retired another catalog", organization)
		}
	}
	store := fx.command(nil, publicationModule)
	store.RelationshipActor = fx.actor(rlsOrgB)
	if _, err := fx.catalog.CreateDraft(fx.ctx, store); !errors.Is(err, application.ErrCatalogPublicationNotAFactory) {
		t.Fatalf("a store published: %v", err)
	}
}

// The rules hold for statements written by hand under the application's role.
func TestCatalogPublicationDirectSQL(t *testing.T) {
	fx := newPublicationFixture(t)
	published := fx.publish(t, publicationModule)
	draft := fx.draft(t, publicationModule)
	item := `INSERT INTO catalog_publication_items (organization_id, publication_id, position, product_id, product, checksum, source_version, source_fingerprint)
		VALUES ('` + rlsOrgA + `', $1, 5, '` + publicationSecond + `', '{}', 'x', 1, 'x')`
	publishSQL := `UPDATE catalog_publications SET status='published', manifest='{}', content_fingerprint='x', source_fingerprint='x', revision=revision+1 WHERE id=$1`
	for name, tc := range map[string]struct {
		organization, user, sql, id, code string
	}{
		"edit a published manifest":  {rlsOrgA, rlsUserA, `UPDATE catalog_publications SET manifest='{"a":1}', revision=revision+1 WHERE id=$1`, published.ID, "23514"},
		"retire changing the notes":  {rlsOrgA, rlsUserA, `UPDATE catalog_publications SET status='retired', retire_reason='x', notes='x', revision=revision+1 WHERE id=$1`, published.ID, "42501"},
		"retire without a reason":    {rlsOrgA, rlsUserA, `UPDATE catalog_publications SET status='retired', revision=revision+1 WHERE id=$1`, published.ID, "23514"},
		"back to draft":              {rlsOrgA, rlsUserA, `UPDATE catalog_publications SET status='draft', manifest=NULL, revision=revision+1 WHERE id=$1`, published.ID, "23514"},
		"choose the number":          {rlsOrgA, rlsUserA, `UPDATE catalog_publications SET version=9, revision=revision+1 WHERE id=$1`, published.ID, "42501"},
		"skip the revision":          {rlsOrgA, rlsUserA, `UPDATE catalog_publications SET notes='x' WHERE id=$1`, draft.ID, "23514"},
		"publish without products":   {rlsOrgA, rlsUserA, publishSQL, draft.ID, "23514"},
		"insert a published row":     {rlsOrgA, rlsUserA, `INSERT INTO catalog_publications (organization_id, status) SELECT organization_id, 'published' FROM catalog_publications WHERE id=$1`, draft.ID, "42501"},
		"delete a publication":       {rlsOrgA, rlsUserA, `DELETE FROM catalog_publications WHERE id=$1`, published.ID, "42501"},
		"add a product":              {rlsOrgA, rlsUserA, item, published.ID, "42501"},
		"edit a product":             {rlsOrgA, rlsUserA, `UPDATE catalog_publication_items SET checksum='x' WHERE publication_id=$1`, published.ID, "42501"},
		"delete a product":           {rlsOrgA, rlsUserA, `DELETE FROM catalog_publication_items WHERE publication_id=$1`, published.ID, "42501"},
		"add a product from a store": {rlsOrgB, rlsUserB, item, draft.ID, "42501"},
		"a store starts a draft":     {rlsOrgB, rlsUserB, `INSERT INTO catalog_publications (organization_id, notes) VALUES ('` + rlsOrgB + `', $1)`, "x", "23514"},
		"a draft for another org":    {rlsOrgB, rlsUserB, `INSERT INTO catalog_publications (organization_id, notes) VALUES ('` + rlsOrgC + `', $1)`, "x", "42501"},
	} {
		withRLSActor(t, fx.app, tc.organization, tc.user, func(tx pgx.Tx) {
			_, err := tx.Exec(fx.ctx, tc.sql, tc.id)
			var pgErr *pgconn.PgError
			if !errors.As(err, &pgErr) || pgErr.Code != tc.code {
				t.Errorf("%s = %v want %s", name, err, tc.code)
			}
		})
	}
	withRLSActor(t, fx.app, rlsOrgB, rlsUserB, func(tx pgx.Tx) {
		var visible int
		if err := tx.QueryRow(fx.ctx, `SELECT (SELECT count(*) FROM catalog_publications) + (SELECT count(*) FROM catalog_publication_items)`).Scan(&visible); err != nil || visible != 0 {
			t.Fatalf("a store sees %d rows, err=%v", visible, err)
		}
		tag, err := tx.Exec(fx.ctx, `UPDATE catalog_publications SET notes='x', revision=revision+1 WHERE id=$1`, draft.ID)
		if err != nil || tag.RowsAffected() != 0 {
			t.Fatalf("a store edited the draft: %d %v", tag.RowsAffected(), err)
		}
	})
}

func TestCatalogPublicationConcurrency(t *testing.T) {
	fx := newPublicationFixture(t)
	race := func(run func() error) (won int, errs []error) {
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
			} else {
				errs = append(errs, err)
			}
		}
		return won, errs
	}
	won, errs := race(func() error { _, err := fx.catalog.CreateDraft(fx.ctx, fx.command(nil, publicationModule)); return err })
	for _, err := range errs {
		if !errors.Is(err, storage.ErrCatalogPublicationDraftExists) {
			t.Errorf("draft race: %v", err)
		}
	}
	page, err := fx.catalog.List(fx.ctx, fx.actor(rlsOrgA), storage.CatalogPublicationQuery{Limit: 10})
	if err != nil || won != 1 || len(page.Items) != 1 {
		t.Fatalf("%d drafts won, page = %+v err=%v", won, page, err)
	}
	cmd := fx.reviewed(t, &page.Items[0])
	won, errs = race(func() error { _, err := fx.catalog.Publish(fx.ctx, cmd); return err })
	for _, err := range errs {
		if !errors.Is(err, storage.ErrVersionConflict) {
			t.Errorf("publish race: %v", err)
		}
	}
	var versions, items, events int
	if err := fx.admin.QueryRow(fx.ctx, `SELECT (SELECT max(version) FROM catalog_publications), (SELECT count(*) FROM catalog_publication_items),
		(SELECT count(*) FROM security_audit_events WHERE event_type='catalog_publication_published')`).Scan(&versions, &items, &events); err != nil {
		t.Fatal(err)
	}
	if won != 1 || versions != 1 || items != 1 || events != 1 {
		t.Fatalf("won=%d version=%d items=%d events=%d", won, versions, items, events)
	}
}

// Without its evidence, nothing is published.
func TestCatalogPublicationFailsWhole(t *testing.T) {
	fx := newPublicationFixture(t)
	draft := fx.draft(t, publicationModule)
	cmd := fx.reviewed(t, draft)
	fx.exec(t, `CREATE FUNCTION refuse_publication_audit() RETURNS TRIGGER LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'no audit'; END $$`)
	fx.exec(t, `CREATE TRIGGER refuse_publication_audit BEFORE INSERT ON security_audit_events FOR EACH ROW EXECUTE FUNCTION refuse_publication_audit()`)
	if _, err := fx.catalog.Publish(fx.ctx, cmd); err == nil {
		t.Fatal("published without evidence")
	}
	stored := fx.stored(t, draft.ID)
	if !strings.Contains(stored, `"status":"draft"`) || strings.Contains(stored, "publication_id") {
		t.Fatalf("half a publication: %s", stored)
	}
	fx.exec(t, `DROP TRIGGER refuse_publication_audit ON security_audit_events`)
	if out, err := fx.catalog.Publish(fx.ctx, cmd); err != nil || out.Version != 1 {
		t.Fatalf("retry = %+v %v", out, err)
	}
}

func TestCatalogPublicationsMigration(t *testing.T) {
	pool := multiOrgFreshMigrationDB(t)
	ctx := context.Background()
	identityApplyThrough(t, pool, 218)
	up, down := "000219_catalog_publications.up.sql", "000219_catalog_publications.down.sql"
	applyMigrationFile(t, pool, up)
	applyMigrationFile(t, pool, down)
	var left int
	if err := pool.QueryRow(ctx, `SELECT (SELECT count(*) FROM pg_class WHERE relname LIKE 'catalog_publication%')
		+ (SELECT count(*) FROM pg_proc WHERE proname LIKE 'guard_catalog_publication%')
		+ (SELECT count(*) FROM rls_policy_inventory WHERE table_name LIKE 'catalog_publication%')`).Scan(&left); err != nil || left != 0 {
		t.Fatalf("the way back left %d objects, err=%v", left, err)
	}
	applyMigrationFile(t, pool, up)
	const factory = "a0000000-0000-0000-0000-000000000001"
	for _, sql := range []string{
		`INSERT INTO organizations (id, name, slug, type, status) VALUES ('` + factory + `', 'F', 'f', 'factory', 'provisioning')`,
		`INSERT INTO catalog_publications (organization_id) VALUES ('` + factory + `')`,
	} {
		if _, err := pool.Exec(ctx, sql); err != nil {
			t.Fatal(err)
		}
	}
	raw, err := os.ReadFile("../../db/migration/" + down)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, string(raw)); err == nil || !strings.Contains(err.Error(), "cannot roll back 000219") {
		t.Fatalf("rolled back over facts: %v", err)
	}
}
