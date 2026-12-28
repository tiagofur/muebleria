package storage_test

import (
	"context"
	"testing"
)

// 000214: the profile vocabulary grows with the wall cabinet's gola, and the
// rollback leaves nothing the previous server cannot read.
func TestWallGolaMigration(t *testing.T) {
	ctx := context.Background()
	pool := multiOrgFreshMigrationDB(t)
	identityApplyThrough(t, pool, 213)
	insert := `INSERT INTO opening_profiles (id, organization_id, code, name, grip_type, material, positions)
		VALUES ('p-wall', $1, 'ALACENA', 'Gola de alacena', 'gola', 'aluminum', '{bottom}')`
	if _, err := pool.Exec(ctx, insert, multiOrgInitialOrgID); err == nil {
		t.Fatal("before 000214 the floor position must not exist")
	}

	applyMigrationFile(t, pool, "000214_wall_cabinet_gola.up.sql")
	if _, err := pool.Exec(ctx, insert, multiOrgInitialOrgID); err != nil {
		t.Fatalf("floor position: %v", err)
	}
	if _, err := pool.Exec(ctx, `INSERT INTO grip_styles (organization_id, name, zone, offered, is_default, by_furniture_type)
		VALUES ($1, 'Gola alacenas', 'upper', TRUE, FALSE, '{"superior":{"mode":"gola","bottomProfileId":"p-wall"}}')`, multiOrgInitialOrgID); err != nil {
		t.Fatalf("upper gola style: %v", err)
	}

	applyMigrationFile(t, pool, "000214_wall_cabinet_gola.down.sql")
	var mode string
	var active bool
	var positions []string
	if err := pool.QueryRow(ctx, `SELECT by_furniture_type #>> '{superior,mode}' FROM grip_styles WHERE name = 'Gola alacenas'`).Scan(&mode); err != nil {
		t.Fatal(err)
	}
	if err := pool.QueryRow(ctx, `SELECT active, positions FROM opening_profiles WHERE id = 'p-wall'`).Scan(&active, &positions); err != nil {
		t.Fatal(err)
	}
	if mode != "handle" || active || len(positions) != 0 {
		t.Fatalf("down: mode=%s active=%v positions=%v", mode, active, positions)
	}
	applyMigrationFile(t, pool, "000214_wall_cabinet_gola.up.sql")
}
