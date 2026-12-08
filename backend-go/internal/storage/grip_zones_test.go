package storage_test

// #1784 — lower and upper grip on real PostgreSQL (disposable only): the
// 000198 upgrade/down, new projects taking both defaults, one zone changing
// without the other, and the per-furniture override refusing the other zone.

import (
	"context"
	"encoding/json"
	"errors"
	"reflect"
	"testing"

	"github.com/jackc/pgx/v5"

	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/storage"
)

func TestGripZonesMigrationUpgradeAndDown(t *testing.T) {
	ctx := context.Background()
	pool := multiOrgFreshMigrationDB(t)
	identityApplyThrough(t, pool, 197)
	const org = "aaaaaaaa-0000-0000-0000-000000001784"
	if _, err := pool.Exec(ctx, `INSERT INTO organizations (id, name, slug, status) VALUES ($1, 'Taller 1784', 'taller-1784', 'provisioning')`, org); err != nil {
		t.Fatal(err)
	}
	// A workshop like the pilot's: a gola on every type, plus one with a
	// 25 mm wall overhang.
	if _, err := pool.Exec(ctx, `INSERT INTO grip_styles (organization_id, name, by_furniture_type) VALUES
		($1, 'Gola', '{"inferior":{"mode":"gola","topProfileId":"p"},"superior":{"mode":"gola","topProfileId":"p"},"alto":{"mode":"handle"}}'),
		($1, 'Rebase 25', '{"inferior":{"mode":"handle"},"superior":{"mode":"bottom_overhang","overhangMm":25},"alto":{"mode":"handle"}}')`, org); err != nil {
		t.Fatal(err)
	}
	read := func() map[string]string {
		rows, err := pool.Query(ctx, `SELECT name, by_furniture_type::text FROM grip_styles WHERE organization_id = $1`, org)
		if err != nil {
			t.Fatal(err)
		}
		defer rows.Close()
		out := map[string]string{}
		for rows.Next() {
			var name, recipes string
			if err := rows.Scan(&name, &recipes); err != nil {
				t.Fatal(err)
			}
			out[name] = recipes
		}
		return out
	}
	original := read()

	applyMigrationFile(t, pool, "000198_grip_style_zones.up.sql")

	rows, err := pool.Query(ctx, `SELECT zone, name, is_default, by_furniture_type FROM grip_styles WHERE organization_id = $1`, org)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	upper := map[string]bool{}
	lower := map[string]bool{}
	for rows.Next() {
		var zone, name string
		var isDefault bool
		var raw []byte
		if err := rows.Scan(&zone, &name, &isDefault, &raw); err != nil {
			t.Fatal(err)
		}
		recipes := map[string]map[string]any{}
		if err := json.Unmarshal(raw, &recipes); err != nil {
			t.Fatal(err)
		}
		if zone == domain.GripZoneUpper {
			upper[name] = isDefault
			if recipes["superior"]["mode"] == "gola" || len(recipes) != 1 {
				t.Fatalf("upper style %s drifted: %v", name, recipes)
			}
			if isDefault && recipes["superior"]["overhangMm"] != float64(25) {
				t.Fatalf("the workshop's own overhang must be the upper default: %s %v", name, recipes)
			}
		} else {
			lower[name] = isDefault
			if _, wall := recipes["superior"]; wall {
				t.Fatalf("lower style %s kept a wall recipe", name)
			}
		}
	}
	if len(upper) != 2 || !upper["Puerta rebasada"] || upper["Jaladera"] {
		t.Fatalf("upper styles: %v", upper)
	}
	if len(lower) != 3 || !lower["Jaladera"] {
		t.Fatalf("lower styles: %v", lower)
	}

	applyMigrationFile(t, pool, "000198_grip_style_zones.down.sql")
	if restored := read(); !reflect.DeepEqual(restored, original) {
		t.Fatalf("down must restore the original styles:\n%v\n%v", restored, original)
	}
	applyMigrationFile(t, pool, "000198_grip_style_zones.up.sql")
}

func TestGripZonesAreIndependent(t *testing.T) {
	fixture := runtimeIsolationSetup(t)
	store, orgA := fixture.store, fixture.orgA

	styles := isolationFamilyValue(t, fixture, orgA, func(txCtx context.Context) ([]domain.GripStyle, error) {
		return store.ListGripStyles(txCtx)
	})
	byKey := map[string]domain.GripStyle{}
	for _, style := range styles {
		byKey[style.Zone+"/"+style.Name] = style
	}
	lowerHandle, upperOverhang, upperHandle := byKey["lower/Jaladera"], byKey["upper/Puerta rebasada"], byKey["upper/Jaladera"]
	if !lowerHandle.IsDefault || !upperOverhang.IsDefault || upperHandle.ID == "" {
		t.Fatalf("seeded styles: %v", byKey)
	}

	// A new project takes both defaults.
	const customerID = "91820000-0000-0000-0000-000000001784"
	gripTenantSQL(t, fixture, isolationFamilyActor(t, fixture, orgA), func(tx pgx.Tx) error {
		_, err := tx.Exec(context.Background(), `INSERT INTO customers (id, organization_id, name) VALUES ($1, $2, 'Cliente zonas')`, customerID, orgA)
		return err
	})
	project := &domain.Project{Name: "Zonas", CustomerID: customerID, Status: "draft", Currency: "MXN", MarginFactor: 1.5}
	if err := isolationFamilyError(t, fixture, orgA, func(txCtx context.Context) error {
		return store.CreateProject(txCtx, project)
	}); err != nil {
		t.Fatalf("create project: %v", err)
	}
	read := func() *storage.ProjectGrip {
		return isolationFamilyValue(t, fixture, orgA, func(txCtx context.Context) (*storage.ProjectGrip, error) {
			return store.GetProjectGrip(txCtx, project.ID)
		})
	}
	initial := read()
	if initial.StyleID != lowerHandle.ID || initial.UpperStyleID != upperOverhang.ID ||
		initial.Snapshot.Recipes["superior"].Mode != domain.GripModeBottomOverhang ||
		initial.Snapshot.Recipes["inferior"].Mode != domain.GripModeHandle {
		t.Fatalf("new project grip: %+v %+v", initial, initial.Snapshot)
	}

	// Changing the upper zone leaves the lower one alone.
	if err := isolationFamilyError(t, fixture, orgA, func(txCtx context.Context) error {
		_, err := store.SetProjectGrip(txCtx, project.ID, upperHandle.ID, initial.Version, storage.ProjectGripWriteMeta{})
		return err
	}); err != nil {
		t.Fatalf("set upper: %v", err)
	}
	changed := read()
	if changed.StyleID != lowerHandle.ID || changed.UpperStyleID != upperHandle.ID ||
		changed.Snapshot.Recipes["superior"].Mode != domain.GripModeHandle ||
		!reflect.DeepEqual(changed.Snapshot.Recipes["inferior"], initial.Snapshot.Recipes["inferior"]) ||
		!reflect.DeepEqual(changed.Snapshot.Recipes["alto"], initial.Snapshot.Recipes["alto"]) {
		t.Fatalf("upper change: %+v %+v", changed, changed.Snapshot)
	}

	// A furniture of unknown type is a base one: it refuses an upper style.
	const instanceID = "91820000-0000-0000-0000-000000001785"
	gripTenantSQL(t, fixture, isolationFamilyActor(t, fixture, orgA), func(tx pgx.Tx) error {
		_, err := tx.Exec(context.Background(), `INSERT INTO furniture_instances (id, organization_id, project_id, origin) VALUES ($1, $2, $3, 'quote')`, instanceID, orgA, project.ID)
		return err
	})
	err := isolationFamilyError(t, fixture, orgA, func(txCtx context.Context) error {
		return store.SetFurnitureGripOverrides(txCtx, project.ID, []storage.FurnitureGripOverrideCommand{
			{FurnitureInstanceID: instanceID, StyleID: &upperHandle.ID},
		}, changed.Version, storage.ProjectGripWriteMeta{})
	})
	var invalid *domain.GripSnapshotValidationError
	if !errors.As(err, &invalid) || invalid.Code != "GRIP_STYLE_ZONE_MISMATCH" {
		t.Fatalf("override from the other zone: %v", err)
	}
}

// Hidden styles: a hidden overhang number is not revived, both upper choices
// end up offered, and the down survives a hidden style made default later.
func TestGripZonesMigrationKeepsHiddenNumbersHidden(t *testing.T) {
	ctx := context.Background()
	pool := multiOrgFreshMigrationDB(t)
	identityApplyThrough(t, pool, 197)
	const org = "aaaaaaaa-0000-0000-0000-000000001786"
	if _, err := pool.Exec(ctx, `INSERT INTO organizations (id, name, slug, status) VALUES ($1, 'Taller 1786', 'taller-1786', 'provisioning')`, org); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `UPDATE grip_styles SET offered = FALSE, is_default = FALSE WHERE organization_id = $1 AND name = 'Jaladera'`, org); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `INSERT INTO grip_styles (organization_id, name, offered, is_default, by_furniture_type) VALUES
		($1, 'Gola', TRUE, TRUE, '{"inferior":{"mode":"gola","topProfileId":"p"},"superior":{"mode":"gola","topProfileId":"p"},"alto":{"mode":"handle"}}'),
		($1, 'Rebase 55', FALSE, FALSE, '{"inferior":{"mode":"handle"},"superior":{"mode":"bottom_overhang","overhangMm":55},"alto":{"mode":"handle"}}')`, org); err != nil {
		t.Fatal(err)
	}

	applyMigrationFile(t, pool, "000198_grip_style_zones.up.sql")

	var handleOffered, hiddenOffered bool
	var defaultOverhang string
	if err := pool.QueryRow(ctx, `SELECT
		bool_or(offered) FILTER (WHERE by_furniture_type #>> '{superior,mode}' = 'handle'),
		bool_or(offered) FILTER (WHERE by_furniture_type #>> '{superior,overhangMm}' = '55'),
		max(by_furniture_type #>> '{superior,overhangMm}') FILTER (WHERE is_default)
		FROM grip_styles WHERE organization_id = $1 AND zone = 'upper'`, org).Scan(&handleOffered, &hiddenOffered, &defaultOverhang); err != nil {
		t.Fatal(err)
	}
	if !handleOffered || hiddenOffered || defaultOverhang != "20" {
		t.Fatalf("upper styles: handleOffered=%v hidden55Offered=%v default=%s", handleOffered, hiddenOffered, defaultOverhang)
	}

	if _, err := pool.Exec(ctx, `UPDATE grip_styles SET is_default = FALSE WHERE organization_id = $1 AND zone = 'lower'`, org); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `UPDATE grip_styles SET offered = TRUE, is_default = TRUE WHERE organization_id = $1 AND zone = 'lower' AND name = 'Jaladera'`, org); err != nil {
		t.Fatal(err)
	}
	applyMigrationFile(t, pool, "000198_grip_style_zones.down.sql")
}
