package storage_test

import (
	"context"
	"encoding/json"
	"maps"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/tiagofur/muebles-backend/internal/api"
	"github.com/tiagofur/muebles-backend/internal/health"
)

// #461 on real PostgreSQL under the runtime role: each failure makes ready
// fail while live keeps answering, and the public answer never says why.
func TestReadinessDetectsEachFailure(t *testing.T) {
	fx := newRLSFixture(t)
	ctx := context.Background()
	server := api.NewServer(fx.store, strings.Repeat("health-secret-", 4), nil, 100, 100)
	handler := api.RegisterRoutes(server)
	get := func(path string) (int, string, map[string]string) {
		rr := httptest.NewRecorder()
		handler.ServeHTTP(rr, httptest.NewRequest(http.MethodGet, path, nil))
		var body struct {
			Status     string            `json:"status"`
			Components map[string]string `json:"components"`
		}
		if err := json.Unmarshal(rr.Body.Bytes(), &body); err != nil {
			t.Fatalf("%s: %v: %s", path, err, rr.Body.String())
		}
		for _, leak := range []string{"granete_app", "projects", "SQLSTATE", "error"} {
			if strings.Contains(rr.Body.String(), leak) {
				t.Fatalf("%s leaks %q: %s", path, leak, rr.Body.String())
			}
		}
		return rr.Code, body.Status, body.Components
	}
	expect := func(step string, code int, status, component, state string) {
		t.Helper()
		// A new checker per step: the result of the previous one is cached.
		server.Health = &health.Checker{Checks: append(health.StoreChecks(fx.store), health.EmailLag(fx.store, 5*time.Minute))}
		gotCode, gotStatus, components := get("/api/health/ready")
		if gotCode != code || gotStatus != status || components[component] != state {
			t.Errorf("%s: %d %s %v, want %d %s with %s=%s", step, gotCode, gotStatus, components, code, status, component, state)
		}
		for _, path := range []string{"/api/health", "/api/health/live"} {
			if liveCode, liveStatus, _ := get(path); liveCode != http.StatusOK || liveStatus != "ok" {
				t.Errorf("%s: %s = %d %s", step, path, liveCode, liveStatus)
			}
		}
	}

	if code, status, _ := get("/api/health/ready"); code != http.StatusServiceUnavailable || status != "unavailable" {
		t.Errorf("a server that cannot check itself = %d %s", code, status)
	}
	expect("healthy", 200, "ok", "database", "ok")

	multiOrgExec(t, fx.admin, `INSERT INTO email_outbox (kind, ref, payload, next_attempt_at, expires_at)
		VALUES ('invitation', 'health', 'gcm1:x', NOW() - interval '10 minutes', NOW() + interval '1 day')`)
	expect("email waiting", 200, "degraded", "email", "degraded")
	multiOrgExec(t, fx.admin, `UPDATE email_outbox SET next_attempt_at = NOW() + interval '1 hour' WHERE ref = 'health'`)
	expect("email rescheduled", 200, "ok", "email", "ok")

	multiOrgExec(t, fx.admin, `INSERT INTO schema_migrations (version, name) VALUES (999999, 'newer_server')`)
	expect("newer database", 200, "ok", "migrations", "ok")
	multiOrgExec(t, fx.admin, `DELETE FROM schema_migrations WHERE version IN (999999, 210)`)
	expect("missing migration", 503, "unavailable", "migrations", "unavailable")
	multiOrgExec(t, fx.admin, `INSERT INTO schema_migrations (version, name) VALUES (210, 'release_label_prints')`)

	multiOrgExec(t, fx.admin, `ALTER TABLE projects NO FORCE ROW LEVEL SECURITY`)
	expect("isolation off", 503, "unavailable", "access", "unavailable")
	multiOrgExec(t, fx.admin, `ALTER TABLE projects FORCE ROW LEVEL SECURITY`)

	multiOrgExec(t, fx.admin, `GRANT UPDATE ON security_audit_events TO granete_app`)
	expect("audit writable", 503, "unavailable", "access", "unavailable")
	multiOrgExec(t, fx.admin, `REVOKE UPDATE ON security_audit_events FROM granete_app`)
	expect("audit protected", 200, "ok", "access", "ok")
	multiOrgExec(t, fx.admin, `GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO PUBLIC`)
	expect("internal functions open", 503, "unavailable", "access", "unavailable")
	multiOrgExec(t, fx.admin, `REVOKE EXECUTE ON FUNCTION app_revoke_auth_session_internal FROM PUBLIC`)
	expect("internal functions closed", 200, "ok", "access", "ok")

	if _, err := fx.store.Pool.Exec(ctx, `SELECT 1 FROM email_outbox`); err == nil {
		t.Error("the runtime role reads the outbox directly")
	}
	fx.store.Pool.Close()
	expect("database down", 503, "unavailable", "database", "unavailable")
}

// The totals cross the workshops that RLS keeps apart, and nothing else does.
func TestFoundationCountsAreTotalsOfEveryWorkshop(t *testing.T) {
	fx := newRLSFixture(t)
	ctx := context.Background()
	for _, subject := range []string{"organizations", "memberships", "invitations"} {
		want := map[string]float64{}
		rows, err := fx.admin.Query(ctx, `SELECT status, count(*) FROM `+subject+` GROUP BY status`)
		if err != nil {
			t.Fatal(err)
		}
		for rows.Next() {
			var status string
			var total int64
			if err := rows.Scan(&status, &total); err != nil {
				t.Fatal(err)
			}
			want[status] = float64(total)
		}
		if rows.Err() != nil {
			t.Fatal(rows.Err())
		}
		got, err := fx.store.FoundationCounts(ctx, subject)
		if err != nil || !maps.Equal(got, want) {
			t.Errorf("%s = %v, %v; want %v", subject, got, err, want)
		}
		if subject != "invitations" && len(want) == 0 {
			t.Errorf("the fixture has no %s: nothing was proven", subject)
		}
	}
	if got, err := fx.store.FoundationCounts(ctx, "users"); err != nil || len(got) != 0 {
		t.Errorf("unknown subject = %v, %v", got, err)
	}
}
