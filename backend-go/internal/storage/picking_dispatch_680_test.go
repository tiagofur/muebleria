package storage_test

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/storage"
)

// #680 on real PostgreSQL under the runtime role (no BYPASSRLS): the dispatch
// of a picking list moves stock, list state and reservations together.

type pickingFixture struct {
	isolationRuntimeFixture
	t     *testing.T
	admin *pgxpool.Pool
}

func newPickingFixture(t *testing.T) pickingFixture {
	t.Helper()
	base := runtimeIsolationSetup(t)
	admin, err := pgxpool.New(context.Background(), storage.TestMigrationDatabaseURL(t, base.store.Pool.Config().ConnConfig.Database))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(admin.Close)
	return pickingFixture{isolationRuntimeFixture: base, t: t, admin: admin}
}

// project creates an obra of org A; reservations (kind herrajes) are active.
func (f pickingFixture) project(reserved ...domain.MaterialReservation) string {
	f.t.Helper()
	id := uuid.NewString()
	var planning any
	if len(reserved) > 0 {
		for i := range reserved {
			reserved[i].ID = fmt.Sprintf("res-%d", i+1)
			reserved[i].Kind, reserved[i].Status = "herrajes", domain.MaterialReservationActive
			reserved[i].ReservedAt = time.Now().UTC()
		}
		raw, err := json.Marshal(domain.MaterialPlanning{ID: "mp-" + id, ProjectID: id, Reservations: reserved, CreatedAt: time.Now().UTC()})
		if err != nil {
			f.t.Fatal(err)
		}
		planning = string(raw)
	}
	if _, err := f.admin.Exec(context.Background(), `
		INSERT INTO projects (id, name, customer_id, status, organization_id, material_planning)
		VALUES ($1, 'Obra 680', 'c1000000-0000-0000-0000-00000000000a', 'draft', $2, $3::jsonb)`, id, f.orgA, planning); err != nil {
		f.t.Fatal(err)
	}
	return id
}

func (f pickingFixture) stock(material string, qty float64) {
	f.t.Helper()
	f.record(domain.StockMovement{Kind: domain.StockKindHerrajes, MaterialID: material, Type: domain.StockMovementEntrada, Delta: qty})
}

func (f pickingFixture) record(mov domain.StockMovement) domain.StockMovement {
	f.t.Helper()
	return isolationFamilyValue(f.t, f.isolationRuntimeFixture, f.orgA, func(ctx context.Context) (domain.StockMovement, error) {
		return f.store.RecordStockMovement(ctx, mov)
	})
}

func need(material string, qty float64) domain.PickingDispatchLine {
	return domain.PickingDispatchLine{MaterialID: material, Quantity: qty}
}

func (f pickingFixture) dispatchAs(org, project string, lines ...domain.PickingDispatchLine) (*domain.PickingCommandResult, error) {
	var out *domain.PickingCommandResult
	user := isolationFamilyActor(f.t, f.isolationRuntimeFixture, org).UserID
	err := isolationFamilyError(f.t, f.isolationRuntimeFixture, org, func(ctx context.Context) (err error) {
		out, err = f.store.DispatchPicking(ctx, domain.PickingDispatchCommand{
			ProjectID: project, Material: domain.StockKindHerrajes, Lines: lines, ByUserID: &user, At: time.Now().UTC(),
		})
		return err
	})
	return out, err
}

func (f pickingFixture) dispatch(project string, lines ...domain.PickingDispatchLine) (*domain.PickingCommandResult, error) {
	return f.dispatchAs(f.orgA, project, lines...)
}

func (f pickingFixture) revertAs(org, project string) (*domain.PickingCommandResult, error) {
	var out *domain.PickingCommandResult
	err := isolationFamilyError(f.t, f.isolationRuntimeFixture, org, func(ctx context.Context) (err error) {
		out, err = f.store.RevertPicking(ctx, domain.PickingRevertCommand{ProjectID: project, Material: domain.StockKindHerrajes})
		return err
	})
	return out, err
}

// state is everything a dispatch may touch, as one comparable text.
func (f pickingFixture) state() string {
	f.t.Helper()
	var out string
	if err := f.admin.QueryRow(context.Background(), `
		SELECT concat_ws(E'\n',
			(SELECT string_agg(concat_ws('|', organization_id, material_id, quantity), ',' ORDER BY organization_id, material_id) FROM material_stock),
			(SELECT string_agg(concat_ws('|', id, delta, reverts_id), ',' ORDER BY id) FROM stock_movements),
			(SELECT string_agg(concat_ws('|', project_id, material, status, marked_at, marked_by), ',' ORDER BY project_id, material) FROM project_picking),
			(SELECT string_agg(concat_ws('|', id, material_planning), ',' ORDER BY id) FROM projects))`).Scan(&out); err != nil {
		f.t.Fatal(err)
	}
	return out
}

func (f pickingFixture) balance(material, want string) {
	f.t.Helper()
	var ok bool
	if err := f.admin.QueryRow(context.Background(), `SELECT quantity = $2::numeric FROM material_stock WHERE material_id=$1 AND organization_id=$3`, material, want, f.orgA).Scan(&ok); err != nil || !ok {
		f.t.Fatalf("%s: balance is not %s (err=%v)\n%s", material, want, err, f.state())
	}
}

func (f pickingFixture) picking(project string) string {
	f.t.Helper()
	var status string
	err := f.admin.QueryRow(context.Background(), `SELECT status FROM project_picking WHERE project_id=$1 AND material='herrajes'`, project).Scan(&status)
	if errors.Is(err, pgx.ErrNoRows) {
		return ""
	}
	if err != nil {
		f.t.Fatal(err)
	}
	return status
}

func (f pickingFixture) reservations(project string) string {
	f.t.Helper()
	var out string
	if err := f.admin.QueryRow(context.Background(), `
		SELECT string_agg(concat_ws(':', r->>'material_id', r->>'quantity', r->>'status'), ' ' ORDER BY r->>'id')
		FROM projects, jsonb_array_elements(material_planning->'reservations') r WHERE id=$1`, project).Scan(&out); err != nil {
		f.t.Fatal(err)
	}
	return out
}

func TestPickingDispatch_680(t *testing.T) {
	f := newPickingFixture(t)

	t.Run("stock, list and reservations move together and revert links each movement", func(t *testing.T) {
		f.stock("full-a", 10)
		f.stock("full-b", 0.3)
		p := f.project(domain.MaterialReservation{MaterialID: "full-a", Quantity: 6}, domain.MaterialReservation{MaterialID: "full-b", Quantity: 0.1})
		out, err := f.dispatch(p, need("full-b", 0.1), need("full-a", 4), need("full-b", 0.2), need("untracked", 3))
		if err != nil {
			t.Fatal(err)
		}
		f.balance("full-a", "6")
		f.balance("full-b", "0")
		if len(out.Movements) != 2 || len(out.UntrackedMaterialIDs) != 1 || out.UntrackedMaterialIDs[0] != "untracked" {
			t.Fatalf("result: %+v", out)
		}
		if got := f.reservations(p); got != "full-a:2:active full-b:0.1:consumed" {
			t.Fatalf("reservations: %s", got)
		}
		if f.picking(p) != domain.PickingStatusDespachado || out.Planning == nil {
			t.Fatalf("list %q, planning %+v", f.picking(p), out.Planning)
		}

		reverted, err := f.revertAs(f.orgA, p)
		if err != nil {
			t.Fatal(err)
		}
		f.balance("full-a", "10")
		f.balance("full-b", "0.3")
		linked := map[string]bool{}
		for _, m := range reverted.Movements {
			linked[*m.RevertsID] = true
		}
		for _, m := range out.Movements {
			if !linked[m.ID] {
				t.Fatalf("movement %s was not reverted: %+v", m.ID, reverted.Movements)
			}
		}
		if f.picking(p) != domain.PickingStatusPendiente || f.reservations(p) != "full-a:2:active full-b:0.1:consumed" {
			t.Fatal("a revert reopens the list and keeps the reservation history")
		}
		// The list can leave again, debiting the full quantity.
		if _, err := f.dispatch(p, need("full-a", 4)); err != nil {
			t.Fatal(err)
		}
		f.balance("full-a", "6")
	})

	t.Run("the state decides: no second dispatch, no revert of a pending list", func(t *testing.T) {
		f.stock("twice", 10)
		p := f.project()
		if _, err := f.revertAs(f.orgA, p); !errors.Is(err, domain.ErrPickingNotDispatched) {
			t.Fatalf("revert of a pending list: %v", err)
		}
		if _, err := f.dispatch(p, need("twice", 4)); err != nil {
			t.Fatal(err)
		}
		before := f.state()
		if _, err := f.dispatch(p, need("twice", 4)); !errors.Is(err, domain.ErrPickingAlreadyDispatched) {
			t.Fatalf("second dispatch: %v", err)
		}
		if f.state() != before {
			t.Fatal("a refused dispatch changed something")
		}
	})

	t.Run("one short line leaves every other line untouched", func(t *testing.T) {
		f.stock("short-a", 10)
		f.stock("short-b", 1)
		p := f.project(domain.MaterialReservation{MaterialID: "short-a", Quantity: 5})
		before := f.state()
		if _, err := f.dispatch(p, need("short-a", 5), need("short-b", 2)); !errors.Is(err, domain.ErrStockInsufficient) {
			t.Fatalf("short line: %v", err)
		}
		if f.state() != before {
			t.Fatal("a short line must leave the pre-state")
		}
	})

	t.Run("material an interrupted dispatch already debited is not debited again", func(t *testing.T) {
		f.stock("half-a", 10)
		f.stock("half-b", 10)
		p := f.project()
		f.record(domain.StockMovement{Kind: domain.StockKindHerrajes, MaterialID: "half-a", Type: domain.StockMovementDespacho, Delta: -4, ProjectID: &p})
		if _, err := f.dispatch(p, need("half-a", 4), need("half-b", 3)); err != nil {
			t.Fatal(err)
		}
		f.balance("half-a", "6")
		f.balance("half-b", "7")
		if _, err := f.revertAs(f.orgA, p); err != nil {
			t.Fatal(err)
		}
		f.balance("half-a", "10")
		f.balance("half-b", "10")
	})

	t.Run("another workshop neither sees nor moves the list", func(t *testing.T) {
		f.stock("tenant", 10)
		p := f.project()
		before := f.state()
		if _, err := f.dispatchAs(f.orgB, p, need("tenant", 1)); !errors.Is(err, domain.ErrPickingProjectNotFound) {
			t.Fatalf("foreign dispatch: %v", err)
		}
		if f.state() != before {
			t.Fatal("a foreign dispatch changed something")
		}
		if _, err := f.dispatch(p, need("tenant", 1)); err != nil {
			t.Fatal(err)
		}
		before = f.state()
		if _, err := f.revertAs(f.orgB, p); !errors.Is(err, domain.ErrPickingProjectNotFound) {
			t.Fatalf("foreign revert: %v", err)
		}
		if f.state() != before {
			t.Fatal("a foreign revert changed something")
		}
	})
}

// A failure injected at every write of both commands leaves the pre-state.
func TestPickingDispatch_680_FaultAtEveryWrite(t *testing.T) {
	f := newPickingFixture(t)
	f.stock("fault-a", 10)
	f.stock("fault-b", 10)
	ctx := context.Background()
	if _, err := f.admin.Exec(ctx, `CREATE FUNCTION fail_680() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'fault 680'; END; $$`); err != nil {
		t.Fatal(err)
	}
	inject := func(t *testing.T, on string, run func() error) {
		t.Helper()
		if _, err := f.admin.Exec(ctx, `CREATE TRIGGER fail_680 BEFORE `+on+` EXECUTE FUNCTION fail_680()`); err != nil {
			t.Fatal(err)
		}
		before := f.state()
		err := run()
		after := f.state()
		table := strings.Fields(strings.SplitN(on, " ON ", 2)[1])[0]
		if _, dropErr := f.admin.Exec(ctx, `DROP TRIGGER fail_680 ON `+table); dropErr != nil {
			t.Fatal(dropErr)
		}
		if err == nil || !strings.Contains(err.Error(), "fault 680") {
			t.Fatalf("the fault did not fire: %v", err)
		}
		if after != before {
			t.Fatalf("partial effects survived\nbefore:\n%s\nafter:\n%s", before, after)
		}
	}
	p := f.project(domain.MaterialReservation{MaterialID: "fault-a", Quantity: 2})
	dispatch := func() error {
		_, err := f.dispatch(p, need("fault-a", 2), need("fault-b", 3))
		return err
	}
	revert := func() error { _, err := f.revertAs(f.orgA, p); return err }
	writes := map[string]string{
		"second balance": `UPDATE ON material_stock FOR EACH ROW WHEN (NEW.material_id = 'fault-b')`,
		"second ledger":  `INSERT ON stock_movements FOR EACH ROW WHEN (NEW.material_id = 'fault-b')`,
		"list state":     `INSERT OR UPDATE ON project_picking FOR EACH ROW`,
	}
	for name, on := range writes {
		t.Run("dispatch/"+name, func(t *testing.T) { inject(t, on, dispatch) })
	}
	t.Run("dispatch/reservations", func(t *testing.T) { inject(t, `UPDATE ON projects FOR EACH ROW`, dispatch) })
	if err := dispatch(); err != nil {
		t.Fatalf("the same dispatch must succeed once the fault is gone: %v", err)
	}
	for name, on := range writes {
		t.Run("revert/"+name, func(t *testing.T) { inject(t, on, revert) })
	}
	if err := revert(); err != nil {
		t.Fatalf("the same revert must succeed once the fault is gone: %v", err)
	}
	f.balance("fault-a", "10")
	f.balance("fault-b", "10")
}

func TestPickingDispatch_680_Concurrency(t *testing.T) {
	f := newPickingFixture(t)
	// race runs every function at once and returns their errors.
	race := func(t *testing.T, runs ...func() error) []error {
		t.Helper()
		start, errs := make(chan struct{}), make([]error, len(runs))
		var wg sync.WaitGroup
		for i, run := range runs {
			wg.Add(1)
			go func() { defer wg.Done(); <-start; errs[i] = run() }()
		}
		close(start)
		done := make(chan struct{})
		go func() { wg.Wait(); close(done) }()
		select {
		case <-done:
		case <-time.After(30 * time.Second):
			t.Fatal("deadlock")
		}
		return errs
	}
	count := func(t *testing.T, errs []error, refused error) (won int) {
		t.Helper()
		for _, err := range errs {
			switch {
			case err == nil:
				won++
			case !errors.Is(err, refused):
				t.Fatalf("unexpected failure: %v", err)
			}
		}
		return won
	}

	t.Run("one list leaves once and consumes its reservation once", func(t *testing.T) {
		f.stock("race-one", 100)
		p := f.project(domain.MaterialReservation{MaterialID: "race-one", Quantity: 10})
		runs := make([]func() error, 6)
		for i := range runs {
			runs[i] = func() error { _, err := f.dispatch(p, need("race-one", 3)); return err }
		}
		if won := count(t, race(t, runs...), domain.ErrPickingAlreadyDispatched); won != 1 {
			t.Fatalf("%d dispatches won", won)
		}
		f.balance("race-one", "97")
		if got := f.reservations(p); got != "race-one:7:active" {
			t.Fatalf("reservations: %s", got)
		}
		for i := range runs {
			runs[i] = func() error { _, err := f.revertAs(f.orgA, p); return err }
		}
		if won := count(t, race(t, runs...), domain.ErrPickingNotDispatched); won != 1 {
			t.Fatalf("%d reverts won", won)
		}
		f.balance("race-one", "100")
	})

	t.Run("different projects never overdraw and never deadlock on crossed lines", func(t *testing.T) {
		f.stock("race-a", 5)
		f.stock("race-b", 5)
		runs := make([]func() error, 6)
		for i := range runs {
			p := f.project()
			lines := []domain.PickingDispatchLine{need("race-a", 2), need("race-b", 2)}
			if i%2 == 1 {
				lines[0], lines[1] = lines[1], lines[0]
			}
			runs[i] = func() error { _, err := f.dispatch(p, lines...); return err }
		}
		if won := count(t, race(t, runs...), domain.ErrStockInsufficient); won != 2 {
			t.Fatalf("%d dispatches won, the balance covers 2", won)
		}
		f.balance("race-a", "1")
		f.balance("race-b", "1")
	})
}
