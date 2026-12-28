package storage_test

import (
	"context"
	"slices"
	"strings"
	"testing"

	"github.com/tiagofur/muebles-backend/internal/storage"
)

// #461: a restored backup leaves the application role with the default
// privileges. The repair brings back what the migrations decided.
func TestRepairPermissionsRestoresWhatTheMigrationsDecided(t *testing.T) {
	fx := newRLSFixture(t)
	ctx := context.Background()
	admin := &storage.PostgresStore{Pool: fx.admin}

	repair := func(step string, apply bool) storage.PermissionReport {
		t.Helper()
		report, err := admin.RepairPermissions(ctx, apply)
		if err != nil {
			t.Fatalf("%s: %v", step, err)
		}
		if len(report.MissingObjects) != 0 {
			t.Errorf("%s: missing objects %v", step, report.MissingObjects)
		}
		return report
	}
	if report := repair("migrated database", false); !report.Clean() || len(report.UnknownObjects) != 0 {
		t.Fatalf("a migrated database differs from its own migrations: %+v", report)
	}

	multiOrgExec(t, fx.admin, `
		GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO granete_app;
		GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO PUBLIC;
		REVOKE SELECT ON projects FROM granete_app;
		REVOKE USAGE ON SCHEMA public FROM granete_app;
		ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE SELECT ON TABLES FROM granete_app;
		GRANT SELECT ON projects TO pg_monitor;
		CREATE TABLE operator_notes (id INT);
		REVOKE ALL ON operator_notes FROM granete_app`)
	if err := fx.store.VerifyRuntimePrivileges(ctx); err == nil || !strings.Contains(err.Error(), "password_reset_tokens") {
		t.Errorf("readiness accepts the lost permissions: %v", err)
	}

	dry := repair("dry run", false)
	for _, statement := range []string{
		"REVOKE SELECT ON TABLE public.password_reset_tokens FROM granete_app",
		"REVOKE UPDATE ON TABLE public.security_audit_events FROM granete_app",
		"REVOKE UPDATE ON TABLE public.organization_team_state FROM granete_app",
	} {
		if !slices.Contains(dry.Revoke, statement) {
			t.Errorf("dry run does not report %q", statement)
		}
	}
	for _, statement := range []string{
		"GRANT SELECT ON TABLE public.projects TO granete_app",
		"GRANT USAGE ON SCHEMA public TO granete_app",
	} {
		if !slices.Contains(dry.Grant, statement) {
			t.Errorf("dry run does not report %q", statement)
		}
	}
	if !slices.Equal(dry.UnknownObjects, []string{"TABLE public.operator_notes"}) {
		t.Errorf("unknown objects = %v", dry.UnknownObjects)
	}
	if again := repair("second dry run", false); len(again.Revoke) != len(dry.Revoke) || len(again.Grant) != len(dry.Grant) {
		t.Error("the dry run changed the permissions")
	}

	repair("apply", true)
	if report := repair("after the repair", false); !report.Clean() {
		t.Errorf("permissions still differ: %+v", report)
	}
	if err := fx.store.VerifyRuntimePrivileges(ctx); err != nil {
		t.Errorf("readiness after the repair: %v", err)
	}
	var columns, operator bool
	var leftovers int
	if err := fx.admin.QueryRow(ctx, `SELECT
		has_column_privilege('granete_app', 'organization_team_state', 'active_admin_count', 'UPDATE'),
		has_table_privilege('pg_monitor', 'projects', 'SELECT'),
		(SELECT count(*) FROM pg_database WHERE datname LIKE current_database() || '_permissions_%')`,
	).Scan(&columns, &operator, &leftovers); err != nil {
		t.Fatal(err)
	}
	if !columns || !operator || leftovers != 0 {
		t.Errorf("column privilege %t, operator's own grant %t, reference databases left %d", columns, operator, leftovers)
	}

	// A database this build cannot judge is left alone.
	multiOrgExec(t, fx.admin, `INSERT INTO schema_migrations (version, name) VALUES (999999, 'newer_server');
		GRANT UPDATE ON security_audit_events TO granete_app`)
	if _, err := admin.RepairPermissions(ctx, true); err == nil || !strings.Contains(err.Error(), "newer") {
		t.Errorf("repair on a newer database = %v", err)
	}
}
