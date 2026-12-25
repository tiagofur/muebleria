package storage_test

import (
	"context"
	"errors"
	"os"
	"reflect"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/storage"
)

// #1863 delivery 1 — the edits made inside a furniture are kept by the working
// copy, frozen by the revision and never lost by a writer that ignores them.

func innerEditsFixture() *domain.DesignInnerEdits {
	height := 520.0
	return &domain.DesignInnerEdits{
		Components: map[string][]domain.DesignInnerOccurrence{
			"mod-shelf": {
				{ComponentInstanceID: "shelf-2", PositionMm: &[3]*float64{nil, nil, &height}},
				{ComponentInstanceID: "shelf-1"},
			},
			"mod-rail": {},
		},
		Hardware: map[string]domain.DesignInnerHardwareChange{
			"hp-1": {CatalogHardwareID: "hw-2", OffsetMm: &[2]float64{0, 37}},
		},
	}
}

func innerEditsItem(seed *dadSeed, edits *domain.DesignInnerEdits) storage.UpdateDesignWorkingCopyItemCommand {
	item := dadItem(seed.fi1.ID, nil, nil)
	item.InnerEdits = edits
	return item
}

func assertInnerEdits(t *testing.T, step string, got, want *domain.DesignInnerEdits) {
	t.Helper()
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("%s: inner edits = %+v, want %+v", step, got, want)
	}
}

func TestDesignInnerEditsLifecycle(t *testing.T) {
	seed := dadSetup(t, "Ediciones internas #1863")
	want := innerEditsFixture()
	put := func(edits *domain.DesignInnerEdits) {
		t.Helper()
		if _, err := dadPut(t, seed, nil, innerEditsItem(seed, edits)); err != nil {
			t.Fatalf("put: %v", err)
		}
	}
	current := func() *domain.DesignInnerEdits { return dadRead(t, seed).Items[0].InnerEdits }

	put(want)
	assertInnerEdits(t, "stored", current(), want)
	put(nil)
	assertInnerEdits(t, "a writer that omits them", current(), want)

	revision, err := fiTxAnd(t, seed.fx, fiActorA(), func(ctx context.Context) (*domain.DesignRevision, error) {
		return seed.fx.store.PublishDesignRevision(ctx, storage.PublishDesignRevisionCommand{
			DesignID: seed.design.ID, SourceType: domain.DesignRevisionSourceSketchup, ActorUserID: rlsUserA,
		})
	})
	if err != nil {
		t.Fatalf("publish: %v", err)
	}
	assertInnerEdits(t, "publish result", revision.Items[0].InnerEdits, want)

	put(&domain.DesignInnerEdits{})
	assertInnerEdits(t, "explicit clear", current(), nil)

	frozen, err := fiTxAnd(t, seed.fx, fiActorA(), func(ctx context.Context) ([]domain.DesignRevisionItem, error) {
		return seed.fx.store.ListDesignRevisionItems(ctx, revision.ID)
	})
	if err != nil {
		t.Fatalf("read revision: %v", err)
	}
	assertInnerEdits(t, "frozen revision", frozen[0].InnerEdits, want)

	if err := fiTx(t, seed.fx.store, fiActorA(), func(ctx context.Context) error {
		_, err := ResetWorkingCopyCurrent(ctx, seed.fx.store, storage.ResetDesignWorkingCopyCommand{
			DesignID: seed.design.ID, RevisionID: revision.ID, ActorUserID: rlsUserA,
		})
		return err
	}); err != nil {
		t.Fatalf("reset: %v", err)
	}
	assertInnerEdits(t, "reset to the revision", current(), want)

	// Deleting the furniture keeps its edits for the re-placement (#977).
	if _, err := dadPut(t, seed, nil); err != nil {
		t.Fatalf("drop: %v", err)
	}
	summaries, err := fiTxAnd(t, seed.fx, fiActorA(), func(ctx context.Context) ([]storage.FurnitureInstanceSummary, error) {
		return seed.fx.store.ListFurnitureInstanceSummariesByProject(ctx, fiSharedProject, true)
	})
	if err != nil {
		t.Fatalf("summaries: %v", err)
	}
	for _, summary := range summaries {
		if summary.Instance.ID == seed.fi1.ID {
			if summary.Instance.AuthoringSnapshot == nil {
				t.Fatal("dropped item left no snapshot")
			}
			assertInnerEdits(t, "recovery snapshot", summary.Instance.AuthoringSnapshot.InnerEdits, want)
			return
		}
	}
	t.Fatal("furniture instance not listed")
}

// The edits name parts of one definition: another definition starts clean, and
// a malformed set never replaces the stored one.
func TestDesignInnerEditsDefinitionChangeAndRejection(t *testing.T) {
	fx := setupDesignQuoteFixture(t)
	put := func(definitionID string, edits *domain.DesignInnerEdits) error {
		return fiTx(t, fx.store, fiActorA(), func(ctx context.Context) error {
			_, err := UpdateWorkingCopyCurrent(ctx, fx.store, storage.UpdateDesignWorkingCopyCommand{
				DesignID: fx.designID, SourceType: domain.DesignRevisionSourceSketchup, ActorUserID: rlsUserA,
				Items: []storage.UpdateDesignWorkingCopyItemCommand{{
					FurnitureInstanceID: fx.instances[0], FurnitureDefinitionID: definitionID,
					Parameters: map[string]any{}, InnerEdits: edits,
				}},
			})
			return err
		})
	}
	current := func() *domain.DesignInnerEdits {
		t.Helper()
		var edits *domain.DesignInnerEdits
		if err := fiTx(t, fx.store, fiActorA(), func(ctx context.Context) error {
			wc, err := fx.store.GetDesignWorkingCopy(ctx, fx.designID)
			if err == nil {
				edits = wc.Items[0].InnerEdits
			}
			return err
		}); err != nil {
			t.Fatalf("read: %v", err)
		}
		return edits
	}
	want := innerEditsFixture()
	if err := put(csModule, want); err != nil {
		t.Fatalf("put: %v", err)
	}
	bad := &domain.DesignInnerEdits{Hardware: map[string]domain.DesignInnerHardwareChange{"hp-1": {}}}
	if err := put(csModule, bad); !errors.Is(err, domain.ErrInvalidDesignCommand) {
		t.Fatalf("malformed set must be rejected, got %v", err)
	}
	assertInnerEdits(t, "after the rejection", current(), want)
	if err := put("", nil); err != nil {
		t.Fatalf("change definition: %v", err)
	}
	assertInnerEdits(t, "after changing definition", current(), nil)
}

// Fresh and upgraded databases land the same columns; a direct SQL writer can
// only store the {components, hardware} envelope.
func TestDesignInnerEditsMigrationFreshUpgradeAndDown(t *testing.T) {
	const org, project, design, unit = "90000000-0000-0000-0000-0000000000aa", "90000000-0000-0000-0000-0000000000e1",
		"90000000-0000-0000-0000-0000000000dd", "90000000-0000-0000-0000-0000000000f1"
	ctx := context.Background()
	pool := multiOrgFreshMigrationDB(t)
	identityApplyThrough(t, pool, 206)
	multiOrgExec(t, pool, `
		INSERT INTO organizations (id, name, slug) VALUES ('`+org+`', 'Migr Org', 'migr-org');
		INSERT INTO customers (id, organization_id, name) VALUES ('90000000-0000-0000-0000-0000000000cc', '`+org+`', 'Cliente Migr');
		INSERT INTO projects (id, name, customer_id, status, organization_id, sales_organization_id, manufacturing_organization_id)
			VALUES ('`+project+`', 'Migr Project', '90000000-0000-0000-0000-0000000000cc', 'draft', '`+org+`', '`+org+`', '`+org+`');
		INSERT INTO designs (id, organization_id, project_id, name, status) VALUES ('`+design+`', '`+org+`', '`+project+`', 'Migr Design', 'active');
		INSERT INTO furniture_instances (id, organization_id, project_id, origin) VALUES ('`+unit+`', '`+org+`', '`+project+`', 'quote');
		INSERT INTO design_working_copies (design_id, organization_id, project_id, source_type) VALUES ('`+design+`', '`+org+`', '`+project+`', 'manual');
		INSERT INTO design_working_items (organization_id, project_id, design_id, furniture_instance_id, parameters, material_choices, transform)
			VALUES ('`+org+`', '`+project+`', '`+design+`', '`+unit+`', '{}', '{}', '{}');`)
	apply := func(direction string) {
		t.Helper()
		sql, err := os.ReadFile("../../db/migration/000207_design_item_inner_edits." + direction + ".sql")
		if err != nil {
			t.Fatal(err)
		}
		multiOrgExec(t, pool, string(sql))
	}
	apply("up")
	var existing string
	if err := pool.QueryRow(ctx, `SELECT inner_edits::text FROM design_working_items WHERE design_id = $1`, design).Scan(&existing); err != nil || existing != "{}" {
		t.Fatalf("an existing item must read as unedited: %q %v", existing, err)
	}
	write := func(value string) error {
		_, err := pool.Exec(ctx, `UPDATE design_working_items SET inner_edits = $1::jsonb WHERE design_id = $2`, value, design)
		return err
	}
	for _, bad := range []string{`[]`, `null`, `"x"`, `{"other":{}}`, `{"components":[]}`, `{"hardware":null}`} {
		if err := write(bad); err == nil {
			t.Errorf("inner_edits accepted %s", bad)
		}
	}
	if err := write(`{"components":{"m":[]},"hardware":{}}`); err != nil {
		t.Errorf("valid envelope rejected: %v", err)
	}
	apply("down")
	var columns int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM information_schema.columns WHERE column_name = 'inner_edits'`).Scan(&columns); err != nil || columns != 0 {
		t.Fatalf("down left %d columns: %v", columns, err)
	}
	apply("up")
}

// Direct SQL under the application role: another organization neither sees nor
// changes the edits, and a published revision is immutable for its own.
func TestDesignInnerEditsRuntimeRoleIsolation(t *testing.T) {
	seed := dadSetup(t, "Ediciones internas RLS #1863")
	if _, err := dadPut(t, seed, nil, innerEditsItem(seed, innerEditsFixture())); err != nil {
		t.Fatalf("put: %v", err)
	}
	revision, err := fiTxAnd(t, seed.fx, fiActorA(), func(ctx context.Context) (*domain.DesignRevision, error) {
		return seed.fx.store.PublishDesignRevision(ctx, storage.PublishDesignRevisionCommand{
			DesignID: seed.design.ID, SourceType: domain.DesignRevisionSourceSketchup, ActorUserID: rlsUserA,
		})
	})
	if err != nil {
		t.Fatalf("publish: %v", err)
	}
	exec := func(actor storage.TenantActor, sql, id string) (rows int64, err error) {
		t.Helper()
		_ = runConnectStoreSQL(t, seed.fx.app, actor, func(tx pgx.Tx) error {
			tag, execErr := tx.Exec(context.Background(), sql, id)
			rows, err = tag.RowsAffected(), execErr
			return execErr
		})
		return rows, err
	}
	const workingSQL = `UPDATE design_working_items SET inner_edits = '{}' WHERE design_id = $1`
	const revisionSQL = `UPDATE design_revision_items SET inner_edits = '{}' WHERE design_revision_id = $1`
	if rows, err := exec(fiActorA(), workingSQL, seed.design.ID); err != nil || rows != 1 {
		t.Fatalf("the owner must reach its working item: rows=%d err=%v", rows, err)
	}
	if rows, _ := exec(fiActorB(), workingSQL, seed.design.ID); rows != 0 {
		t.Fatalf("another organization changed %d working items", rows)
	}
	if rows, _ := exec(fiActorA(), revisionSQL, revision.ID); rows != 0 {
		t.Fatalf("a published revision was altered (%d rows)", rows)
	}
}
