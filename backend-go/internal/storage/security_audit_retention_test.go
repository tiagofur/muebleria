package storage_test

import (
	"context"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/tiagofur/muebles-backend/internal/storage"
)

// The application role gets rid of what is past its time (#1919), of nothing
// else, and every trail says so.
func TestAuditRetentionDeletesOnlyWhatExpired(t *testing.T) {
	fx := newRLSFixture(t)
	ctx := context.Background()
	// The limit is the first day of the month of two years ago.
	if _, err := fx.admin.Exec(ctx, `
		WITH l AS (SELECT date_trunc('month', NOW() AT TIME ZONE 'UTC' - INTERVAL '2 years') AT TIME ZONE 'UTC' AS since)
		INSERT INTO security_audit_events (event_type, organization_id, details, created_at)
		SELECT e.type, e.org::uuid, '{}', l.since + e.after::interval FROM l, (VALUES
			('login_success', $1, '-1 second'), ('logout', $1, '-3 years'), ('organization_selected', $1, '0'),
			('login_success', $2, '1 month'), ('login_failed', NULL, '-1 day')
		) AS e(type, org, after)`, rlsOrgA, rlsOrgB); err != nil {
		t.Fatal(err)
	}
	actorA := storage.TenantActor{OrganizationID: rlsOrgA, UserID: rlsUserA}
	actorB := storage.TenantActor{OrganizationID: rlsOrgB, UserID: rlsUserB}

	for run, want := range []int64{3, 0} { // the second one finds nothing and notes nothing
		if deleted, err := fx.store.PurgeExpiredAudit(ctx); err != nil || deleted != want {
			t.Fatalf("run %d deleted %d, %v; want %d", run, deleted, err, want)
		}
	}

	a := readAuditTimeline(t, fx, actorA, storage.AuditTimelineQuery{OrganizationID: rlsOrgA})
	if got := auditTypes(a); got != "security_audit_purged organization_selected" {
		t.Fatalf("A keeps %s", got)
	}
	note := a.Entries[0]
	now := time.Now().UTC()
	limit := time.Date(now.Year()-2, now.Month(), 1, 0, 0, 0, 0, time.UTC).Format(time.RFC3339)
	if !note.Known || len(note.Details) != 2 || note.Details[0].Value != "2" || note.Details[1].Value != limit {
		t.Fatalf("note = %+v, want 2 events before %s", note, limit)
	}
	if got := auditTypes(readAuditTimeline(t, fx, actorB, storage.AuditTimelineQuery{OrganizationID: rlsOrgB})); got != "login_success" {
		t.Fatalf("B, with nothing expired, keeps %s", got)
	}
	var platform int
	if err := fx.admin.QueryRow(ctx, `SELECT (details->>'deleted_count')::int FROM security_audit_events
		WHERE event_type = 'security_audit_purged' AND organization_id IS NULL`).Scan(&platform); err != nil || platform != 1 {
		t.Fatalf("platform note = %d, %v", platform, err)
	}

	// Nobody can choose an event to delete.
	withRLSActor(t, fx.app, rlsOrgA, rlsUserA, func(tx pgx.Tx) {
		if _, err := tx.Exec(ctx, `DELETE FROM security_audit_events WHERE event_type = 'organization_selected'`); err == nil {
			t.Fatal("the application role deleted an event")
		}
	})
}
