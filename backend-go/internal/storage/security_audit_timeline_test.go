package storage_test

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"testing"
	"time"

	openapi "github.com/tiagofur/muebles-backend/internal/api/openapi/generated"
	"github.com/tiagofur/muebles-backend/internal/audit"
	"github.com/tiagofur/muebles-backend/internal/storage"
)

func readAuditTimeline(t *testing.T, fx *rlsFixture, actor storage.TenantActor, q storage.AuditTimelineQuery) *storage.AuditTimelinePage {
	t.Helper()
	if q.Limit == 0 {
		q.Limit = 50
	}
	var page *storage.AuditTimelinePage
	if err := fx.store.WithinTenantTx(context.Background(), actor, func(txCtx context.Context) error {
		var err error
		page, err = fx.store.ListAuditTimeline(txCtx, q)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	return page
}

func auditTypes(page *storage.AuditTimelinePage) string {
	types := make([]string, len(page.Entries))
	for i, entry := range page.Entries {
		types[i] = entry.EventType
	}
	return strings.Join(types, " ")
}

func TestAuditTimelineScopeNamesAndRedaction(t *testing.T) {
	fx := newRLSFixture(t)
	const project = "40000000-0000-0000-0000-000000000001" // sold by A, manufactured by B
	if _, err := fx.admin.Exec(context.Background(), `
		INSERT INTO security_audit_events (event_type, schema_version, actor_user_id, organization_id, ip, details, created_at) VALUES
		('membership_suspended', 1, $1, $3, '10.0.0.1', '{"reason":"Vacaciones"}', '2026-01-01T10:00:00Z'),
		('project_deposit_recorded', 1, $1, $3, NULL, jsonb_build_object('project_id', $5::text, 'amount', 1500, 'currency', 'MXN'), '2026-01-01T11:00:00Z'),
		('membership_roles_changed', 1, $2, $3, '10.0.0.2', '{}', '2026-01-01T12:00:00Z'),
		('membership_suspended', 7, $1, $3, NULL, '{"reason":"contenido futuro"}', '2026-01-01T13:00:00Z'),
		('support_session_started', 1, $1, $4, '10.0.0.3', '{"reason":"Ayuda"}', '2026-01-01T14:00:00Z'),
		('login_failed', 1, NULL, NULL, '10.0.0.4', '{"transport":"web","project_id":"not-a-uuid"}', '2026-01-01T15:00:00Z')`,
		rlsUserA, rlsUserB, rlsOrgA, rlsOrgB, project); err != nil {
		t.Fatal(err)
	}
	actorA := storage.TenantActor{OrganizationID: rlsOrgA, UserID: rlsUserA}
	actorB := storage.TenantActor{OrganizationID: rlsOrgB, UserID: rlsUserB}

	own := readAuditTimeline(t, fx, actorA, storage.AuditTimelineQuery{OrganizationID: rlsOrgA})
	if got := auditTypes(own); got != "membership_suspended membership_roles_changed project_deposit_recorded membership_suspended" {
		t.Fatalf("own timeline = %s", got)
	}
	future, foreign, deposit, suspension := own.Entries[0], own.Entries[1], own.Entries[2], own.Entries[3]
	if future.Known || len(future.Details) != 0 || strings.Contains(future.Sentence, "futuro") {
		t.Fatalf("newer schema version = %+v", future)
	}
	if foreign.ActorKind != audit.ActorExternal || foreign.ActorUserID != "" || foreign.IP != "" || strings.Contains(foreign.Sentence, "RLS B") {
		t.Fatalf("a person of another workshop is identified: %+v", foreign)
	}
	if deposit.Sentence != "RLS A registró un anticipo de la obra «Shared A-B»." || len(deposit.Details) != 2 {
		t.Fatalf("deposit = %+v", deposit)
	}
	if suspension.IP != "10.0.0.1" || suspension.ActorKind != audit.ActorPerson || suspension.Details[0].Value != "Vacaciones" {
		t.Fatalf("suspension = %+v", suspension)
	}

	// Another workshop's trail is empty even when its id is asked for.
	fromB := readAuditTimeline(t, fx, actorB, storage.AuditTimelineQuery{OrganizationID: rlsOrgB})
	if auditTypes(fromB) != "support_session_started" {
		t.Fatalf("B reads %s", auditTypes(fromB))
	}
	support := fromB.Entries[0]
	if support.ActorKind != audit.ActorSupport || support.ActorUserID != "" || support.IP != "" ||
		support.Sentence != "Soporte de Granete abrió una sesión de soporte en el taller." {
		t.Fatalf("support staff identified to the workshop: %+v", support)
	}

	platform := storage.TenantActor{UserID: rlsUserA}
	seen := readAuditTimeline(t, fx, platform, storage.AuditTimelineQuery{OrganizationID: rlsOrgA, Reader: audit.ReaderPlatform})
	if len(seen.Entries) != 4 {
		t.Fatalf("platform reads %s", auditTypes(seen))
	}
	for _, entry := range seen.Entries {
		if entry.Category == audit.CategorySales || entry.Category == audit.CategoryProduction {
			if !entry.Restricted || len(entry.Details) != 0 || strings.Contains(entry.Sentence, "Shared A-B") {
				t.Fatalf("platform reads the workshop's business: %+v", entry)
			}
		}
	}
	accounts := readAuditTimeline(t, fx, platform, storage.AuditTimelineQuery{Reader: audit.ReaderPlatform})
	if auditTypes(accounts) != "login_failed" || accounts.Entries[0].IP != "10.0.0.4" {
		t.Fatalf("events without a workshop = %+v", accounts.Entries)
	}
	if other := readAuditTimeline(t, fx, actorB, storage.AuditTimelineQuery{}); len(other.Entries) != 0 {
		t.Fatalf("an ordinary person reads the platform trail: %s", auditTypes(other))
	}
}

func TestAuditTimelinePagesAndFilters(t *testing.T) {
	fx := newRLSFixture(t)
	// Seven events of the same instant: only the id breaks the tie.
	if _, err := fx.admin.Exec(context.Background(), `
		INSERT INTO security_audit_events (event_type, actor_user_id, organization_id, created_at)
		SELECT CASE WHEN n = 0 THEN 'event_of_the_future' WHEN n < 3 THEN 'invitation_created' ELSE 'login_success' END,
			CASE WHEN n = 6 THEN NULL ELSE $2::uuid END, $1::uuid, '2026-02-01T10:00:00.123456Z'
		FROM generate_series(0, 6) n`, rlsOrgA, rlsUserA); err != nil {
		t.Fatal(err)
	}
	actor := storage.TenantActor{OrganizationID: rlsOrgA, UserID: rlsUserA}
	seen := map[string]bool{}
	query := storage.AuditTimelineQuery{OrganizationID: rlsOrgA, Limit: 3}
	pages := 0
	for {
		page := readAuditTimeline(t, fx, actor, query)
		pages++
		for _, entry := range page.Entries {
			if seen[entry.ID] {
				t.Fatalf("event %s appears on two pages", entry.ID)
			}
			seen[entry.ID] = true
		}
		if page.NextCursor == "" {
			break
		}
		query.Cursor = page.NextCursor
	}
	if pages != 3 || len(seen) != 7 {
		t.Fatalf("read %d events in %d pages, want 7 in 3", len(seen), pages)
	}

	count := func(q storage.AuditTimelineQuery) int {
		q.OrganizationID = rlsOrgA
		return len(readAuditTimeline(t, fx, actor, q).Entries)
	}
	at := parseAuditInstant(t, "2026-02-01T10:00:00.123456Z")
	after := parseAuditInstant(t, "2026-02-01T11:00:00Z")
	for name, tc := range map[string]struct {
		query storage.AuditTimelineQuery
		want  int
	}{
		"team":            {storage.AuditTimelineQuery{Category: "team"}, 2},
		"access":          {storage.AuditTimelineQuery{Category: "access"}, 4},
		"other":           {storage.AuditTimelineQuery{Category: "other"}, 1},
		"actor":           {storage.AuditTimelineQuery{ActorUserID: rlsUserA}, 6},
		"from inclusive":  {storage.AuditTimelineQuery{From: &at}, 7},
		"to exclusive":    {storage.AuditTimelineQuery{To: &at}, 0},
		"range":           {storage.AuditTimelineQuery{From: &at, To: &after}, 7},
		"category, actor": {storage.AuditTimelineQuery{Category: "access", ActorUserID: rlsUserA}, 3},
	} {
		if got := count(tc.query); got != tc.want {
			t.Errorf("%s: %d events, want %d", name, got, tc.want)
		}
	}

	// A renewed session is listed only when its area is asked for.
	if _, err := fx.admin.Exec(context.Background(), `INSERT INTO security_audit_events (event_type, actor_user_id, organization_id)
		VALUES ('refresh_rotated', $2::uuid, $1::uuid)`, rlsOrgA, rlsUserA); err != nil {
		t.Fatal(err)
	}
	if all, access := count(storage.AuditTimelineQuery{}), count(storage.AuditTimelineQuery{Category: "access"}); all != 7 || access != 5 {
		t.Fatalf("with a renewed session: %d events, %d in its area; want 7 and 5", all, access)
	}

	for _, cursor := range []string{"%%%", "bm90LWEtY3Vyc29y", "MjAyNi0wMi0wMVQxMDowMDowMFp8bm90LXV1aWQ",
		base64.RawURLEncoding.EncodeToString([]byte("2026-02-01T10:00:00Z|urn:uuid:" + rlsUserA))} {
		err := fx.store.WithinTenantTx(context.Background(), actor, func(txCtx context.Context) error {
			_, err := fx.store.ListAuditTimeline(txCtx, storage.AuditTimelineQuery{OrganizationID: rlsOrgA, Cursor: cursor, Limit: 3})
			return err
		})
		if !errors.Is(err, storage.ErrAuditCursorInvalid) {
			t.Errorf("cursor %q: %v", cursor, err)
		}
	}
}

func parseAuditInstant(t *testing.T, value string) time.Time {
	t.Helper()
	at, err := time.Parse(time.RFC3339, value)
	if err != nil {
		t.Fatal(err)
	}
	return at
}

// The decisions of the workshop that owns the obra stay its own when another
// one manufactures it: same person, reason and address.
func TestAuditTimelineOfADelegatedObraNamesWhoDecided(t *testing.T) {
	gs := releaseWorkFixture(t, "audit-delegated")
	multiOrgExec(t, gs.fx.admin, `ALTER TABLE projects DISABLE TRIGGER protect_project_organization_ownership;
	 UPDATE projects SET manufacturing_organization_id='`+rlsOrgB+`' WHERE id='`+gs.fx.projectID+`';
	 ALTER TABLE projects ENABLE TRIGGER protect_project_organization_ownership;`)
	gs.mustDecide(t, gs.p1.Release.ID, `{"action":"suspend","reason":"Falta el anticipo"}`, 1, "audit-delegated-0001")
	read := func(token string) openapi.AuditTimeline {
		rr := gs.call(http.MethodGet, "/api/org/audit?category=production", token, "", "", "")
		var page openapi.AuditTimeline
		if err := json.Unmarshal(rr.Body.Bytes(), &page); rr.Code != http.StatusOK || err != nil {
			t.Fatalf("audit=%d %s", rr.Code, rr.Body.String())
		}
		return page
	}
	own := read(gs.h.tokenA).Items
	if len(own) == 0 || own[0].EventType != "release_work_suspended" {
		t.Fatalf("own trail = %+v", own)
	}
	reason := ""
	for _, detail := range own[0].Details {
		if detail.Key == "reason" {
			reason = detail.Value
		}
	}
	if own[0].ActorKind != "person" || !strings.HasPrefix(own[0].Sentence, own[0].ActorName+" suspendió el trabajo de ") || reason != "Falta el anticipo" {
		t.Fatalf("own decision = %+v", own[0])
	}
	for _, item := range read(gs.h.tokenB).Items {
		if item.EventType == "release_work_suspended" {
			t.Fatalf("the manufacturing workshop reads the owner's trail: %+v", item)
		}
	}
}
