package storage_test

import (
	"context"
	"os"
	"testing"
	"time"

	"github.com/tiagofur/muebles-backend/internal/domain"
)

// #1832 (A4) — aggregate_revision versions exactly the content the project
// PUT rewrites, and LockProjectAggregate serializes competing saves.

const revisionProjectA = "50000000-0000-4000-8000-000000001832"

func seedRevisionProject(t *testing.T, fx *rlsFixture) {
	t.Helper()
	if _, err := fx.admin.Exec(context.Background(), `
		INSERT INTO projects (id, name, customer_id, status, margin_factor, labor_fixed_cost, organization_id, sales_organization_id, manufacturing_organization_id)
		VALUES ($1, 'Revision project', '30000000-0000-0000-0000-00000000000a', 'draft', 1.5, 800, $2, $2, $2)`,
		revisionProjectA, rlsOrgA); err != nil {
		t.Fatalf("seed project: %v", err)
	}
}

func readRevision(t *testing.T, fx *rlsFixture) int64 {
	t.Helper()
	var rev int64
	if err := fx.admin.QueryRow(context.Background(), `SELECT aggregate_revision FROM projects WHERE id = $1`, revisionProjectA).Scan(&rev); err != nil {
		t.Fatal(err)
	}
	return rev
}

func TestProjectAggregateRevision_BumpedByAggregateWritersOnly(t *testing.T) {
	fx := newRLSFixture(t)
	seedRevisionProject(t, fx)

	if got := readRevision(t, fx); got != 1 {
		t.Fatalf("a new project starts at revision 1, got %d", got)
	}

	// The aggregate save bumps it, and the read model exposes it.
	if err := fiTx(t, fx.store, fiActorA(), func(txCtx context.Context) error {
		p, err := fx.store.GetProjectByID(txCtx, revisionProjectA)
		if err != nil {
			return err
		}
		if p.AggregateRevision != 1 {
			t.Errorf("GetProjectByID revision = %d, want 1", p.AggregateRevision)
		}
		p.Name = "Revision project v2"
		return fx.store.UpdateProject(txCtx, revisionProjectA, p)
	}); err != nil {
		t.Fatal(err)
	}
	if got := readRevision(t, fx); got != 2 {
		t.Fatalf("UpdateProject must bump to 2, got %d", got)
	}

	// Adding a quote line outside the aggregate save bumps it too.
	var itemID string
	if err := fiTx(t, fx.store, fiActorA(), func(txCtx context.Context) error {
		item := &domain.ProjectItem{ModuleID: fiModuleA, Quantity: 1}
		if err := fx.store.AddProjectItem(txCtx, revisionProjectA, item); err != nil {
			return err
		}
		itemID = item.ID
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if got := readRevision(t, fx); got != 3 {
		t.Fatalf("AddProjectItem must bump to 3, got %d", got)
	}

	// A command that owns its own state does not: a floor scan is restored
	// from the locked row by the PUT, it is not a conflict.
	if err := fiTx(t, fx.store, fiActorA(), func(txCtx context.Context) error {
		return fx.store.SetProjectItemFloorStatus(txCtx, revisionProjectA, itemID, "cut")
	}); err != nil {
		t.Fatal(err)
	}
	if got := readRevision(t, fx); got != 3 {
		t.Fatalf("a floor scan must not bump the aggregate revision, got %d", got)
	}
}

// Two saves that both read revision N: the second waits on the row lock of
// the first and, once it commits, sees N+1 — the handler answers it 412.
func TestProjectAggregateRevision_LockSerializesCompetingSaves(t *testing.T) {
	fx := newRLSFixture(t)
	seedRevisionProject(t, fx)

	firstLocked := make(chan struct{})
	releaseFirst := make(chan struct{})
	firstDone := make(chan error, 1)
	go func() {
		firstDone <- fiTx(t, fx.store, fiActorA(), func(txCtx context.Context) error {
			if _, err := fx.store.LockProjectAggregate(txCtx, revisionProjectA); err != nil {
				return err
			}
			close(firstLocked)
			<-releaseFirst
			p, err := fx.store.GetProjectByID(txCtx, revisionProjectA)
			if err != nil {
				return err
			}
			p.Name = "first writer"
			return fx.store.UpdateProject(txCtx, revisionProjectA, p)
		})
	}()
	<-firstLocked

	secondSaw := make(chan int64, 1)
	secondDone := make(chan error, 1)
	go func() {
		secondDone <- fiTx(t, fx.store, fiActorA(), func(txCtx context.Context) error {
			rev, err := fx.store.LockProjectAggregate(txCtx, revisionProjectA)
			secondSaw <- rev
			return err
		})
	}()

	select {
	case rev := <-secondSaw:
		t.Fatalf("the second save must wait for the first one's lock, it read revision %d", rev)
	case <-time.After(300 * time.Millisecond):
	}
	close(releaseFirst)
	if err := <-firstDone; err != nil {
		t.Fatalf("first save: %v", err)
	}
	if err := <-secondDone; err != nil {
		t.Fatalf("second lock: %v", err)
	}
	if rev := <-secondSaw; rev != 2 {
		t.Fatalf("after the first save commits the second must see revision 2 (its expected 1 is stale), got %d", rev)
	}
}

func TestProjectAggregateRevisionMigrationDownAndReplay(t *testing.T) {
	fx := newRLSFixture(t)
	seedRevisionProject(t, fx)
	ctx := context.Background()
	down, err := os.ReadFile("../../db/migration/000205_project_aggregate_revision.down.sql")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := fx.admin.Exec(ctx, string(down)); err != nil {
		t.Fatalf("down 000205: %v", err)
	}
	var cols int
	if err := fx.admin.QueryRow(ctx, `SELECT count(*) FROM information_schema.columns WHERE table_name = 'projects' AND column_name = 'aggregate_revision'`).Scan(&cols); err != nil || cols != 0 {
		t.Fatalf("down must drop aggregate_revision: %d %v", cols, err)
	}
	up, err := os.ReadFile("../../db/migration/000205_project_aggregate_revision.up.sql")
	if err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 2; i++ {
		if _, err := fx.admin.Exec(ctx, string(up)); err != nil {
			t.Fatalf("replay up 000205 (#%d): %v", i+1, err)
		}
	}
	if got := readRevision(t, fx); got != 1 {
		t.Fatalf("an upgraded row starts at revision 1, got %d", got)
	}
	if _, err := fx.admin.Exec(ctx, `UPDATE projects SET aggregate_revision = 0 WHERE id = $1`, revisionProjectA); err == nil {
		t.Fatal("aggregate_revision must stay >= 1")
	}
}
