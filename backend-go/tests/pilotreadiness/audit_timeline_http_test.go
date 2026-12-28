package pilotreadiness

import (
	"context"
	"encoding/csv"
	"encoding/json"
	"net/http"
	"strings"
	"testing"
)

type auditTimelineHTTP struct {
	Items []struct {
		EventType  string  `json:"event_type"`
		Category   string  `json:"category"`
		Restricted bool    `json:"restricted"`
		ActorName  string  `json:"actor_name"`
		Sentence   string  `json:"sentence"`
		RequestID  *string `json:"request_id"`
		Details    []struct{ Key, Label, Value string }
	} `json:"items"`
	NextCursor *string `json:"next_cursor"`
}

type auditExportHTTP struct {
	FileName string `json:"file_name"`
	Csv      string `json:"csv"`
	RowCount int    `json:"row_count"`
}

func readAuditHTTP(t *testing.T, path, token string) auditTimelineHTTP {
	t.Helper()
	var page auditTimelineHTTP
	fx.decode(t, http.MethodGet, path, token, nil, http.StatusOK, &page)
	return page
}

func TestAuditTimelineHTTPScopeAndRoles(t *testing.T) {
	seller := fx.inviteAndAccept(t, fx.a.admin.token, "audit-seller@example.test", "gerente_ventas")

	own := readAuditHTTP(t, "/api/org/audit?category=team", fx.a.admin.token)
	invited := false
	for _, item := range own.Items {
		if item.Category != "team" {
			t.Fatalf("the category filter returned %s", item.EventType)
		}
		if item.EventType == "invitation_created" && strings.HasSuffix(item.Sentence, " invitó a audit-seller@example.test al taller.") {
			invited = item.RequestID != nil
		}
	}
	if !invited {
		t.Fatalf("the invitation is not readable with its follow-up code: %+v", own.Items)
	}

	// Only administrators of the workshop.
	fx.want(t, http.MethodGet, "/api/org/audit", seller.Token, nil, http.StatusForbidden)
	fx.want(t, http.MethodGet, "/api/org/audit/export", seller.Token, nil, http.StatusForbidden)
	fx.want(t, http.MethodGet, "/api/org/audit", fx.platform.token, nil, http.StatusForbidden)
	fx.want(t, http.MethodGet, "/api/platform/audit?organizationId="+fx.a.id, fx.a.admin.token, nil, http.StatusForbidden)
	fx.want(t, http.MethodGet, "/api/platform/audit/export?organizationId="+fx.a.id, fx.a.admin.token, nil, http.StatusForbidden)

	other := fx.want(t, http.MethodGet, "/api/org/audit?limit=100", fx.b.admin.token, nil, http.StatusOK)
	if strings.Contains(string(other), "audit-seller@example.test") {
		t.Fatal("organization B reads organization A's trail")
	}

	for _, filter := range []string{"category=nope", "actorUserId=1", "actorUserId=urn:uuid:40000000-0000-0000-0000-000000000001", "from=ayer", "to=2026-01-01", "limit=0", "limit=101", "cursor=nope",
		"resourceType=nope&resourceId=" + fx.a.id, "resourceType=project", "resourceType=project&resourceId=1", "resourceId=" + fx.a.id,
		"relationshipId=1", "supportSessionId=1"} {
		fx.want(t, http.MethodGet, "/api/org/audit?"+filter, fx.a.admin.token, nil, http.StatusBadRequest)
	}
	fx.want(t, http.MethodGet, "/api/org/audit/export?format=xml", fx.a.admin.token, nil, http.StatusBadRequest)
	fx.want(t, http.MethodGet, "/api/platform/audit?organizationId=nope", fx.platform.token, nil, http.StatusBadRequest)
}

func TestAuditTimelineHTTPSupportAndPlatform(t *testing.T) {
	const marker = "nota comercial que la plataforma no debe leer"
	fx.exec(t, `INSERT INTO security_audit_events (event_type, organization_id, actor_user_id, details)
		VALUES ('project_payment_voided', $1, $2, jsonb_build_object('reason', $3::text))`, fx.a.id, fx.a.admin.id, marker)

	for _, path := range []string{
		"/api/platform/audit?limit=100&organizationId=" + fx.a.id,
		"/api/platform/audit/export?organizationId=" + fx.a.id,
		"/api/platform/organizations/" + fx.a.id + "/audit",
	} {
		body := fx.want(t, http.MethodGet, path, fx.platform.token, nil, http.StatusOK)
		if strings.Contains(string(body), marker) {
			t.Fatalf("%s opens the workshop's business to the platform", path)
		}
	}

	token, _ := fx.startSupportSession(t, fx.a.id, "revisar el historial")
	page := readAuditHTTP(t, "/api/org/audit?limit=100", token)
	raw, _ := json.Marshal(page)
	if !strings.Contains(string(raw), marker) {
		t.Fatal("an audited support session must read the detail")
	}
	for _, item := range page.Items {
		if item.EventType == "support_session_started" && item.ActorName != "Soporte de Granete" {
			t.Fatalf("support staff named %q to the workshop", item.ActorName)
		}
	}
}

func TestAuditExportHTTPIsAuditedAndSafeInASpreadsheet(t *testing.T) {
	fx.exec(t, `INSERT INTO security_audit_events (event_type, organization_id, actor_user_id, ip, details)
		VALUES ('membership_suspended', $1, $2, '=1+1', '{"reason":"motivo, con coma"}')`, fx.b.id, fx.b.admin.id)

	var exported auditExportHTTP
	fx.decode(t, http.MethodGet, "/api/org/audit/export?category=team", fx.b.admin.token, nil, http.StatusOK, &exported)
	rows, err := csv.NewReader(strings.NewReader(strings.TrimPrefix(exported.Csv, "\ufeff"))).ReadAll()
	if err != nil {
		t.Fatal(err)
	}
	if len(rows) != exported.RowCount+1 || !strings.HasSuffix(exported.FileName, ".csv") {
		t.Fatalf("%d rows for %d events in %q", len(rows), exported.RowCount, exported.FileName)
	}
	formula := false
	for _, row := range rows[1:] {
		if row[4] == "Motivo: motivo, con coma" {
			formula = row[5] == "'=1+1"
		}
	}
	if !formula {
		t.Fatalf("a cell can run as a formula: %v", rows)
	}
	var recorded int
	if err := fx.pool.QueryRow(context.Background(), `SELECT count(*) FROM security_audit_events
		WHERE event_type='security_audit_exported' AND organization_id=$1 AND actor_user_id=$2 AND (details->>'row_count')::int=$3`,
		fx.b.id, fx.b.admin.id, exported.RowCount).Scan(&recorded); err != nil {
		t.Fatal(err)
	}
	if recorded != 1 {
		t.Fatalf("the export left %d records", recorded)
	}

	// No record, no file.
	installAuditFailureTrigger(t, "security_audit_exported")
	fx.want(t, http.MethodGet, "/api/org/audit/export", fx.b.admin.token, nil, http.StatusInternalServerError)
}

// Support's own commands carry the session, and it reads from its start.
func TestAuditTimelineHTTPFollowsASupportSession(t *testing.T) {
	token, session := fx.startSupportSession(t, fx.a.id, "seguir la sesión")
	fx.want(t, http.MethodGet, "/api/org/audit/export", token, nil, http.StatusOK)
	fx.want(t, http.MethodGet, "/api/org/audit/export", fx.a.admin.token, nil, http.StatusOK)

	for _, path := range []string{"/api/org/audit?supportSessionId=", "/api/platform/audit?organizationId=" + fx.a.id + "&supportSessionId="} {
		reader := fx.a.admin.token
		if strings.HasPrefix(path, "/api/platform") {
			reader = fx.platform.token
		}
		types := []string{}
		for _, item := range readAuditHTTP(t, path+session, reader).Items {
			types = append(types, item.EventType)
		}
		if got := strings.Join(types, " "); got != "security_audit_exported support_session_started" {
			t.Fatalf("%s = %s", path, got)
		}
	}
	if foreign := readAuditHTTP(t, "/api/org/audit?supportSessionId="+session, fx.b.admin.token); len(foreign.Items) != 0 {
		t.Fatalf("organization B follows A's support: %+v", foreign.Items)
	}
}

func TestAuditExportHTTPAsJSON(t *testing.T) {
	const project = "40000000-0000-0000-0000-0000000001a7"
	// Shaped like a signed token, built here so no scanner takes it for one.
	secret := "eyJ" + strings.Repeat("a", 12) + "." + strings.Repeat("b", 12) + "." + strings.Repeat("c", 12)
	for _, org := range []struct{ id, admin, note string }{{fx.a.id, fx.a.admin.id, "nota del taller A"}, {fx.b.id, fx.b.admin.id, "nota del taller B"}} {
		fx.exec(t, `INSERT INTO security_audit_events (event_type, organization_id, actor_user_id, details)
			VALUES ('project_payment_voided', $1, $2, jsonb_build_object('project_id', $3::text, 'payment_id', 'pago-interno', 'reason', $4::text || ' ' || $5::text, 'session_token', $5::text))`,
			org.id, org.admin, project, org.note, secret)
	}
	query := "/api/org/audit/export?format=json&resourceType=project&resourceId=" + project
	body := string(fx.want(t, http.MethodGet, query, fx.a.admin.token, nil, http.StatusOK))
	var exported struct {
		auditExportHTTP
		Events []map[string]any `json:"events"`
	}
	if err := json.Unmarshal([]byte(body), &exported); err != nil {
		t.Fatal(err)
	}
	if len(exported.Events) != 1 || exported.RowCount != 1 || !strings.HasSuffix(exported.FileName, ".json") || strings.Contains(body, `"csv"`) {
		t.Fatalf("export = %s", body)
	}
	if !strings.Contains(body, "nota del taller A [credencial omitida]") {
		t.Fatalf("the reason is not readable: %s", body)
	}
	for _, leaked := range []string{"taller B", secret, "session_token", "pago-interno"} {
		if strings.Contains(body, leaked) {
			t.Fatalf("the export carries %q: %s", leaked, body)
		}
	}
	// The record names what was exported.
	var recorded int
	if err := fx.pool.QueryRow(context.Background(), `SELECT count(*) FROM security_audit_events
		WHERE event_type='security_audit_exported' AND organization_id=$1 AND details->>'format'='json' AND details->>'filter_resource_id'=$2`,
		fx.a.id, project).Scan(&recorded); err != nil || recorded != 1 {
		t.Fatalf("records = %d, %v", recorded, err)
	}

	platform := string(fx.want(t, http.MethodGet, "/api/platform/audit/export?format=json&organizationId="+fx.a.id, fx.platform.token, nil, http.StatusOK))
	if strings.Contains(platform, "nota del taller") || strings.Contains(platform, project) {
		t.Fatal("the platform exports the workshop's business")
	}
	seller := fx.inviteAndAccept(t, fx.a.admin.token, "audit-json-seller@example.test", "vendedor")
	fx.want(t, http.MethodGet, query, seller.Token, nil, http.StatusForbidden)
}

// Every team command commits with its evidence or not at all.
func TestTeamCommandsRollBackWithoutTheirAudit(t *testing.T) {
	member := fx.inviteAndAccept(t, fx.a.admin.token, "audit-atomic@example.test", "vendedor")
	ctx := context.Background()
	fx.pilotStepUp(t, fx.a.admin, fx.mfaFor(t, fx.a.admin), "organization_admin")

	var pending struct {
		Invitation struct {
			ID      string `json:"id"`
			Version int64  `json:"version"`
		} `json:"invitation"`
	}
	fx.decode(t, http.MethodPost, "/api/org/invitations", fx.a.admin.token,
		map[string]any{"email": "audit-pending@example.test", "roles": []string{"vendedor"}}, http.StatusCreated, &pending)

	snapshot := func() string {
		t.Helper()
		var state string
		if err := fx.pool.QueryRow(ctx, `SELECT jsonb_build_object(
			'members', (SELECT jsonb_agg(jsonb_build_array(id, status, roles, version, credential_version) ORDER BY id) FROM memberships WHERE organization_id=$1),
			'invitations', (SELECT jsonb_agg(jsonb_build_array(id, status, token_hash, version) ORDER BY id) FROM invitations WHERE organization_id=$1),
			'emails', (SELECT count(*) FROM email_outbox))::text`, fx.a.id).Scan(&state); err != nil {
			t.Fatal(err)
		}
		return state
	}
	var membershipID string
	var version int64
	if err := fx.pool.QueryRow(ctx, `SELECT id, version FROM memberships WHERE organization_id=$1 AND user_id=$2`,
		fx.a.id, member.User.ID).Scan(&membershipID, &version); err != nil {
		t.Fatal(err)
	}
	membership := "/api/org/memberships/" + membershipID
	invitation := "/api/org/invitations/" + pending.Invitation.ID
	for _, tc := range []struct {
		event, path string
		version     int64
		body        any
	}{
		{"membership_roles_changed", membership + ":change-roles", version, map[string]any{"roles": []string{"gerente_ventas"}}},
		{"membership_suspended", membership + ":suspend", version, map[string]any{"reason": "prueba"}},
		{"membership_sessions_revoked", membership + ":revoke-sessions", version, map[string]any{"reason": "prueba"}},
		{"invitation_created", "/api/org/invitations", 0, map[string]any{"email": "audit-never@example.test", "roles": []string{"vendedor"}}},
		{"invitation_resent", invitation + ":resend", pending.Invitation.Version, nil},
		{"invitation_revoked", invitation + ":revoke", pending.Invitation.Version, map[string]any{"reason": "prueba"}},
	} {
		t.Run(tc.event, func(t *testing.T) {
			before := snapshot()
			installAuditFailureTrigger(t, tc.event)
			result := sendTeamHTTPRequest(t, tc.path, fx.a.admin.token, "audit-atomic-"+tc.event, tc.version, tc.body)
			requireTeamHTTPStatus(t, result, http.StatusInternalServerError)
			if after := snapshot(); after != before {
				t.Fatalf("the command committed without its audit:\n%s\n%s", before, after)
			}
		})
	}
}
