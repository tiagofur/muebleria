package storage_test

// #1585 — a furniture's OWN rebase on real PostgreSQL (disposable only): the
// value freezes in that furniture's snapshot with its provenance, the project
// and the other furniture stay byte-identical, bad values and non-rebase
// furniture are refused as a whole batch, the workshop-style refresh keeps
// the value, and clearing the override gives the project's grip back.

import (
	"context"
	"errors"
	"reflect"
	"testing"

	"github.com/jackc/pgx/v5"

	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/storage"
)

func TestFurnitureCustomOverhang_1585(t *testing.T) {
	fixture := runtimeIsolationSetup(t)
	store, orgA := fixture.store, fixture.orgA

	const (
		customerID = "91850000-0000-0000-0000-000000000001"
		wallModule = "91850000-0000-0000-0000-0000000000a1"
		baseModule = "91850000-0000-0000-0000-0000000000a2"
		wallA      = "91850000-0000-0000-0000-0000000000b1" // wall cabinet (rebase by default)
		wallB      = "91850000-0000-0000-0000-0000000000b2" // wall cabinet that stays with the project
		baseA      = "91850000-0000-0000-0000-0000000000b3" // base cabinet (handle by default)
	)
	project := &domain.Project{Name: "Rebase propio", CustomerID: customerID, Status: "draft", Currency: "MXN", MarginFactor: 1.5}
	gripTenantSQL(t, fixture, isolationFamilyActor(t, fixture, orgA), func(tx pgx.Tx) error {
		_, err := tx.Exec(context.Background(), `INSERT INTO customers (id, organization_id, name) VALUES ($1, $2, 'Cliente 1585')`, customerID, orgA)
		return err
	})
	if err := isolationFamilyError(t, fixture, orgA, func(txCtx context.Context) error {
		return store.CreateProject(txCtx, project)
	}); err != nil {
		t.Fatalf("create project: %v", err)
	}
	gripTenantSQL(t, fixture, isolationFamilyActor(t, fixture, orgA), func(tx pgx.Tx) error {
		ctx := context.Background()
		for _, m := range []struct{ id, code, ftype string }{{wallModule, "ZZ-1585-ALA", "superior"}, {baseModule, "ZZ-1585-BAJ", "inferior"}} {
			if _, err := tx.Exec(ctx, `INSERT INTO modules (id, code, name, furniture_type, organization_id) VALUES ($1, $2, 'Módulo 1585', $3, $4)`, m.id, m.code, m.ftype, orgA); err != nil {
				return err
			}
		}
		for _, f := range []struct{ id, module string }{{wallA, wallModule}, {wallB, wallModule}, {baseA, baseModule}} {
			if _, err := tx.Exec(ctx, `INSERT INTO furniture_instances (id, organization_id, project_id, furniture_definition_id, origin) VALUES ($1, $2, $3, $4, 'quote')`, f.id, orgA, project.ID, f.module); err != nil {
				return err
			}
		}
		return nil
	})
	read := func() *storage.ProjectGrip {
		return isolationFamilyValue(t, fixture, orgA, func(txCtx context.Context) (*storage.ProjectGrip, error) {
			return store.GetProjectGrip(txCtx, project.ID)
		})
	}
	write := func(version int64, commands ...storage.FurnitureGripOverrideCommand) error {
		return isolationFamilyError(t, fixture, orgA, func(txCtx context.Context) error {
			return store.SetFurnitureGripOverrides(txCtx, project.ID, commands, version, storage.ProjectGripWriteMeta{})
		})
	}
	whole := func(v float64) *float64 { return &v }
	assertCode := func(err error, code string) {
		t.Helper()
		var invalid *domain.GripSnapshotValidationError
		if !errors.As(err, &invalid) || invalid.Code != code {
			t.Fatalf("want %s, got %v", code, err)
		}
	}

	initial := read()
	if got := initial.Snapshot.Recipes["superior"]; got.Mode != domain.GripModeBottomOverhang || got.OverhangMm == nil || *got.OverhangMm != 20 || got.OverhangCustom {
		t.Fatalf("project wall recipe = %+v, want the style's 20 mm", got)
	}

	// The furniture's own 25: frozen in ITS snapshot with the provenance; the
	// project and the neighbour keep the style's 20.
	if err := write(initial.Version, storage.FurnitureGripOverrideCommand{FurnitureInstanceID: wallA, OverhangMm: whole(25)}); err != nil {
		t.Fatalf("set custom overhang: %v", err)
	}
	set := read()
	own := set.OverrideFor(wallA)
	if own == nil || own.Recipes["superior"].OverhangMm == nil || *own.Recipes["superior"].OverhangMm != 25 || !own.Recipes["superior"].OverhangCustom {
		t.Fatalf("wallA override = %+v, want 25 mm «valor propio»", own)
	}
	if set.OverrideFor(wallB) != nil || !reflect.DeepEqual(set.Snapshot.Recipes, initial.Snapshot.Recipes) || set.Version != initial.Version+1 {
		t.Fatalf("project/neighbour must not change: %+v", set)
	}
	effective := isolationFamilyValue(t, fixture, orgA, func(txCtx context.Context) (*domain.GripSnapshot, error) {
		return store.GetFurnitureEffectiveGrip(txCtx, project.ID, wallA)
	})
	if effective == nil || *effective.Recipes["superior"].OverhangMm != 25 {
		t.Fatalf("effective grip of wallA = %+v", effective)
	}

	// Refused values and furniture without a rebase: 422 with the reason, and
	// the batch is all-or-nothing (the good wallB entry is not written).
	for _, bad := range []float64{0, -5, 22.5} {
		err := write(set.Version, storage.FurnitureGripOverrideCommand{FurnitureInstanceID: wallB, OverhangMm: whole(bad)})
		assertCode(err, "GRIP_OVERHANG_INVALID")
	}
	err := write(set.Version,
		storage.FurnitureGripOverrideCommand{FurnitureInstanceID: wallB, OverhangMm: whole(30)},
		storage.FurnitureGripOverrideCommand{FurnitureInstanceID: baseA, OverhangMm: whole(30)})
	assertCode(err, "GRIP_OVERHANG_MODE_MISMATCH")
	after := read()
	if after.OverrideFor(wallB) != nil || after.OverrideFor(baseA) != nil || after.Version != set.Version {
		t.Fatalf("a refused batch must write nothing: %+v", after)
	}

	// A stale If-Match is a conflict, not a silent overwrite.
	if err := write(initial.Version, storage.FurnitureGripOverrideCommand{FurnitureInstanceID: wallB, OverhangMm: whole(30)}); !errors.Is(err, storage.ErrVersionConflict) {
		t.Fatalf("stale version: %v", err)
	}

	// The explicit workshop refresh re-freezes the style but keeps the
	// furniture's own value.
	if err := isolationFamilyError(t, fixture, orgA, func(txCtx context.Context) error {
		return store.RefreshProjectGrip(txCtx, project.ID, true, after.Version, storage.ProjectGripWriteMeta{})
	}); err != nil {
		t.Fatalf("refresh: %v", err)
	}
	refreshed := read()
	if kept := refreshed.OverrideFor(wallA); kept == nil || *kept.Recipes["superior"].OverhangMm != 25 || !kept.Recipes["superior"].OverhangCustom {
		t.Fatalf("refresh erased the own rebase: %+v", kept)
	}

	// «Volver al del proyecto»: no style, no value → the override is gone.
	if err := write(refreshed.Version, storage.FurnitureGripOverrideCommand{FurnitureInstanceID: wallA}); err != nil {
		t.Fatalf("clear: %v", err)
	}
	if cleared := read(); cleared.OverrideFor(wallA) != nil {
		t.Fatalf("clear must give the project's grip back: %+v", cleared.OverrideFor(wallA))
	}
}
