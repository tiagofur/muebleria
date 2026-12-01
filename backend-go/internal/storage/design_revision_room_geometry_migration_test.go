package storage_test

import (
	"context"
	"os"
	"testing"
)

// #1669 PS-6 migration 000197: fresh and upgrade paths land the nullable
// room_geometry on publish sessions and revisions; the published revision's
// geometry is immutable — even through the published→approved transition —
// and only a JSON object is accepted; the down migration restores the 000139
// trigger without the column.
func TestDesignRevisionRoomGeometryMigrationFreshUpgradeAndDown(t *testing.T) {
	run := func(t *testing.T, fresh bool) {
		t.Helper()
		pool := multiOrgFreshMigrationDB(t)
		ctx := context.Background()
		if fresh {
			identityApplyThrough(t, pool, 197)
		} else {
			identityApplyThrough(t, pool, 196)
			up, err := os.ReadFile("../../db/migration/000197_design_revision_room_geometry.up.sql")
			if err != nil {
				t.Fatal(err)
			}
			if _, err := pool.Exec(ctx, string(up)); err != nil {
				t.Fatalf("upgrade apply 000197: %v", err)
			}
		}
		for _, table := range []string{"design_publish_sessions", "design_revisions"} {
			var nullable string
			if err := pool.QueryRow(ctx, `SELECT is_nullable FROM information_schema.columns WHERE table_name=$1 AND column_name='room_geometry'`, table).Scan(&nullable); err != nil || nullable != "YES" {
				t.Fatalf("fresh=%v %s.room_geometry missing or not nullable: %q %v", fresh, table, nullable, err)
			}
		}

		seed := []string{
			`INSERT INTO organizations (id, name, slug) VALUES ('91000000-0000-0000-0000-0000000000aa', 'Room Org', 'room-org')`,
			`INSERT INTO customers (id, organization_id, name) VALUES ('91000000-0000-0000-0000-0000000000cc', '91000000-0000-0000-0000-0000000000aa', 'Cliente Room')`,
			`INSERT INTO projects (id, name, customer_id, status, organization_id, sales_organization_id, manufacturing_organization_id)
			 VALUES ('91000000-0000-0000-0000-0000000000e1', 'Room Project', '91000000-0000-0000-0000-0000000000cc', 'draft',
			  '91000000-0000-0000-0000-0000000000aa', '91000000-0000-0000-0000-0000000000aa', '91000000-0000-0000-0000-0000000000aa')`,
			`INSERT INTO designs (id, organization_id, project_id, name, status)
			 VALUES ('91000000-0000-0000-0000-0000000000dd', '91000000-0000-0000-0000-0000000000aa', '91000000-0000-0000-0000-0000000000e1', 'Room Design', 'active')`,
			`INSERT INTO users (id, email, normalized_email, password_hash, name, account_status) VALUES ('91000000-0000-0000-0000-0000000000a1', 'room-approver@example.test', 'room-approver@example.test', 'x', 'Aprobador', 'active')`,
			`INSERT INTO design_revisions (id, organization_id, project_id, design_id, revision_number, source_type, status, room_geometry)
			 VALUES ('91000000-0000-0000-0000-0000000000ef', '91000000-0000-0000-0000-0000000000aa', '91000000-0000-0000-0000-0000000000e1',
			  '91000000-0000-0000-0000-0000000000dd', 1, 'sketchup', 'published', '{"spaces":[]}')`,
		}
		for _, stmt := range seed {
			if _, err := pool.Exec(ctx, stmt); err != nil {
				t.Fatalf("fresh=%v seed: %v\n%s", fresh, err, stmt)
			}
		}
		if _, err := pool.Exec(ctx, `UPDATE design_revisions SET room_geometry = '{"spaces":[{"spaceId":"x"}]}' WHERE id = '91000000-0000-0000-0000-0000000000ef'`); err == nil {
			t.Fatal("room_geometry must be immutable on a published revision")
		}
		if _, err := pool.Exec(ctx, `UPDATE design_revisions SET status = 'approved', approved_by = '91000000-0000-0000-0000-0000000000a1', approved_at = NOW(),
			approved_by_display_name = 'Aprobador', room_geometry = NULL WHERE id = '91000000-0000-0000-0000-0000000000ef'`); err == nil {
			t.Fatal("the approval transition must not change room_geometry")
		}
		if _, err := pool.Exec(ctx, `UPDATE design_revisions SET status = 'approved', approved_by = '91000000-0000-0000-0000-0000000000a1', approved_at = NOW(),
			approved_by_display_name = 'Aprobador' WHERE id = '91000000-0000-0000-0000-0000000000ef'`); err != nil {
			t.Fatalf("the plain approval transition must still work: %v", err)
		}
		if _, err := pool.Exec(ctx, `INSERT INTO design_revisions (id, organization_id, project_id, design_id, revision_number, source_type, status, room_geometry)
			VALUES ('91000000-0000-0000-0000-0000000000e2', '91000000-0000-0000-0000-0000000000aa', '91000000-0000-0000-0000-0000000000e1',
			 '91000000-0000-0000-0000-0000000000dd', 2, 'sketchup', 'published', '[1,2]')`); err == nil {
			t.Fatal("room_geometry must be a JSON object")
		}

		down, err := os.ReadFile("../../db/migration/000197_design_revision_room_geometry.down.sql")
		if err != nil {
			t.Fatal(err)
		}
		if _, err := pool.Exec(ctx, string(down)); err != nil {
			t.Fatalf("down migration: %v", err)
		}
		for _, table := range []string{"design_publish_sessions", "design_revisions"} {
			var exists bool
			if err := pool.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM information_schema.columns WHERE table_name=$1 AND column_name='room_geometry')`, table).Scan(&exists); err != nil || exists {
				t.Fatalf("down left %s.room_geometry: %v", table, err)
			}
		}
		// The restored 000139 trigger still protects the snapshot.
		if _, err := pool.Exec(ctx, `UPDATE design_revisions SET revision_number = 9 WHERE id = '91000000-0000-0000-0000-0000000000ef'`); err == nil {
			t.Fatal("down must keep the revision immutability trigger")
		}
	}
	t.Run("fresh", func(t *testing.T) { run(t, true) })
	t.Run("upgrade", func(t *testing.T) { run(t, false) })
}
