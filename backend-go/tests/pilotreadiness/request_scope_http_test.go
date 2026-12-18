package pilotreadiness

import (
	"context"
	"encoding/json"
	"net/http"
	"testing"
	"time"
)

// #1833 A5 over the real router and PostgreSQL: a request that writes and
// then answers 4xx leaves nothing behind. UpdateStructure inserts the
// revision snapshot BEFORE its version check; a stale If-Match answers 412.
// Before #1833 the middleware committed every 4xx, so the snapshot stayed as
// an orphan revision of an edit that never happened.
func TestPilotReadiness_RefusedRequestRollsBackItsWrites(t *testing.T) {
	admin := fx.a.admin.token
	// Structure editing needs the custom library; restore the fixture's
	// library type afterwards (the test database is disposable either way).
	previous := fx.queryRow(t, `SELECT library_type FROM organizations WHERE id = $1`, fx.a.id)["library_type"]
	fx.exec(t, `UPDATE organizations SET library_type = 'custom' WHERE id = $1`, fx.a.id)
	t.Cleanup(func() {
		_, _ = fx.pool.Exec(context.Background(), `UPDATE organizations SET library_type = $2 WHERE id = $1`, fx.a.id, previous)
	})

	raw := fx.want(t, http.MethodPost, "/api/catalog/structures", admin,
		map[string]any{"code": "EST-1833", "name": "Prueba 1833"}, http.StatusCreated)
	var created struct {
		ID      string `json:"id"`
		Version int64  `json:"version"`
	}
	if err := json.Unmarshal(raw, &created); err != nil || created.ID == "" {
		t.Fatalf("create structure: %v %s", err, truncate(raw))
	}

	stale := created.Version + 41
	fx.wantIfMatch(t, http.MethodPut, "/api/catalog/structures/"+created.ID, admin,
		map[string]any{"code": "EST-1833", "name": "Edición vieja"}, stale, http.StatusPreconditionFailed)

	row := fx.queryRow(t, `
		SELECT (SELECT COUNT(*) FROM structure_revisions WHERE structure_id = $1) AS snapshots,
		       s.name, s.version
		FROM structures s WHERE s.id = $1`, created.ID)
	if row["snapshots"].(int64) != 0 {
		t.Fatalf("the refused edit left %v revision snapshot(s) behind", row["snapshots"])
	}
	if row["name"] != "Prueba 1833" || row["version"].(int64) != created.Version {
		t.Fatalf("the refused edit changed the structure: %v", row)
	}

	// The same edit with the right version lands and records its snapshot.
	fx.wantIfMatch(t, http.MethodPut, "/api/catalog/structures/"+created.ID, admin,
		map[string]any{"code": "EST-1833", "name": "Edición vigente"}, created.Version, http.StatusOK)
	row = fx.queryRow(t, `SELECT COUNT(*) AS snapshots FROM structure_revisions WHERE structure_id = $1`, created.ID)
	if row["snapshots"].(int64) != 1 {
		t.Fatalf("an accepted edit must record exactly one snapshot, got %v", row["snapshots"])
	}
}

// #1833 A5: the refusal rolls the request back, but the evidence of a failed
// step-up must survive it, or guessing codes would leave no trace.
func TestPilotReadiness_FailedStepUpAuditSurvivesTheRefusal(t *testing.T) {
	fx.inviteAndAccept(t, fx.a.admin.token, "stepup-1833@pilot-readiness.test", "user")
	token := fx.scopedToken(t, "stepup-1833@pilot-readiness.test", fx.a.slug)
	enrollMFADirectly(t, token)
	userID := fx.queryRow(t, `SELECT id::text AS id FROM users WHERE email = $1`, "stepup-1833@pilot-readiness.test")["id"]

	since := time.Now().Add(-time.Second)
	status, body := fx.rawRequest(http.MethodPost, "/api/auth/mfa/step-up", token,
		map[string]string{"scope": "organization_admin", "method": "recovery", "code": "not-a-recovery-code"})
	if status != http.StatusForbidden {
		t.Fatalf("wrong recovery code: status=%d body=%s", status, body)
	}
	row := fx.queryRow(t, `
		SELECT COUNT(*) AS failed FROM security_audit_events
		WHERE event_type = 'step_up_failed' AND actor_user_id = $1::uuid AND created_at >= $2`, userID, since)
	if row["failed"].(int64) != 1 {
		t.Fatalf("the failed step-up must stay audited after the refusal rolls back, got %v", row["failed"])
	}
}
