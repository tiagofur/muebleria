package storage_test

import (
	"bytes"
	"context"
	"log/slog"
	"strings"
	"testing"

	"github.com/tiagofur/muebles-backend/internal/metrics"
	"github.com/tiagofur/muebles-backend/internal/storage"
)

// #461: a refusal is seen under the runtime role even if no handler reports
// it, and neither the log nor the count says whose row it was.
func TestQueryTracerCountsWhatPostgresRefuses(t *testing.T) {
	fx := newRLSFixture(t)
	store, err := storage.NewPostgresStore(storage.TestDatabaseURLForDB(t, fx.admin.Config().ConnConfig.Database))
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	var logs bytes.Buffer
	previous := slog.Default()
	slog.SetDefault(slog.New(slog.NewJSONHandler(&logs, nil)))
	defer slog.SetDefault(previous)
	ctx := storage.WithRequestID(context.Background(), "request-0001")

	refused := func(step, sql string, args ...any) {
		t.Helper()
		logs.Reset()
		before := metrics.DBDenials.Sum(nil)
		if _, err := store.Pool.Exec(ctx, sql, args...); !storage.IsAuthorizationDenied(err) {
			t.Fatalf("%s: %v, want a refusal", step, err)
		}
		if got := metrics.DBDenials.Sum(nil); got != before+1 {
			t.Errorf("%s: counted %d times", step, got-before)
		}
		if line := logs.String(); !strings.Contains(line, "request-0001") || !strings.Contains(line, `"sqlstate":"42501"`) || strings.Contains(line, "Ana Secreta") {
			t.Errorf("%s: %s", step, line)
		}
	}
	refused("no permission", `SELECT 1 FROM password_reset_tokens WHERE request_ip = $1`, "Ana Secreta")
	refused("row security", `INSERT INTO customers (organization_id, name) VALUES ($1::uuid, $2)`, rlsOrgB, "Ana Secreta")

	before, slow := metrics.DBDenials.Sum(nil), metrics.DBSlow.Sum(nil)
	if _, err := store.Pool.Exec(ctx, `SELECT 1/0`); err == nil {
		t.Fatal("division by zero worked")
	}
	if metrics.DBDenials.Sum(nil) != before || metrics.DBSlow.Sum(nil) != slow {
		t.Error("an ordinary failure counted as a refusal or as slow")
	}
	logs.Reset()
	if _, err := store.Pool.Exec(ctx, `SELECT pg_sleep(1.05)`); err != nil {
		t.Fatal(err)
	}
	if metrics.DBSlow.Sum(nil) != slow+1 || !strings.Contains(logs.String(), "slow query") {
		t.Errorf("slow query not reported: %s", logs.String())
	}
}

// #461: closing the page does not erase a rejected login, nor looks like a
// broken audit.
func TestAuditSurvivesAClientThatHangsUp(t *testing.T) {
	fx := newRLSFixture(t)
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	failures, events := metrics.AuditFailures.Sum(nil), metrics.AuditEvents.Sum(nil)
	if err := fx.store.InsertSecurityAuditEvent(ctx, storage.SecurityAuditEvent{EventType: "login_failed", RequestID: "hung-up-0001"}); err != nil {
		t.Fatal(err)
	}
	var stored int
	if err := fx.admin.QueryRow(context.Background(), `SELECT count(*) FROM security_audit_events WHERE request_id = 'hung-up-0001'`).Scan(&stored); err != nil {
		t.Fatal(err)
	}
	if stored != 1 || metrics.AuditFailures.Sum(nil) != failures || metrics.AuditEvents.Sum(nil) != events+1 {
		t.Errorf("stored %d, failures +%d, events +%d", stored, metrics.AuditFailures.Sum(nil)-failures, metrics.AuditEvents.Sum(nil)-events)
	}
}

// An audit that cannot be written in time is lost evidence: it has to count.
func TestAuditThatTimesOutCountsAsAFailure(t *testing.T) {
	fx := newRLSFixture(t)
	lock, err := fx.admin.Begin(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = lock.Rollback(context.Background()) }()
	if _, err := lock.Exec(context.Background(), `LOCK TABLE security_audit_events IN ACCESS EXCLUSIVE MODE`); err != nil {
		t.Fatal(err)
	}
	failures := metrics.AuditFailures.Sum(nil)
	if err := fx.store.InsertSecurityAuditEvent(context.Background(), storage.SecurityAuditEvent{EventType: "login_failed"}); err == nil {
		t.Fatal("the event was written through the lock")
	}
	if got := metrics.AuditFailures.Sum(nil) - failures; got != 1 {
		t.Errorf("failures +%d, want 1", got)
	}
}
