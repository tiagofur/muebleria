package storage

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/tiagofur/muebles-backend/internal/audit"
)

// Contrato: lectura legible de la auditoría de seguridad (#461) — paginada por
// cursor, filtrada y con los nombres resueltos dentro del alcance del lector.

// ErrAuditCursorInvalid answers a cursor this server did not issue.
var ErrAuditCursorInvalid = errors.New("invalid security audit cursor")

// AuditTimelineQuery selects events of one organization, or the ones that
// belong to no organization when OrganizationID is empty.
type AuditTimelineQuery struct {
	OrganizationID string
	Reader         audit.Reader
	Category       string
	ActorUserID    string
	// ResourceType and ResourceID go together; the type is one of
	// audit.ResourceTypes.
	ResourceType, ResourceID string
	RelationshipID           string
	SupportSessionID         string
	// From is inclusive and To exclusive.
	From, To *time.Time
	Cursor   string
	Limit    int
}

// AuditTimelineEntry is a rendered event.
type AuditTimelineEntry struct {
	ID          string
	EventType   string
	OccurredAt  time.Time
	RequestID   string
	IP          string
	ActorUserID string
	ActorKind   audit.ActorKind
	ActorName   string
	// Resources and RelationshipID stay empty when the view leaves the content
	// out.
	Resources        []audit.Resource
	RelationshipID   string
	SupportSessionID string
	audit.View
}

// AuditTimelinePage is one page, newest first.
type AuditTimelinePage struct {
	Entries    []AuditTimelineEntry
	NextCursor string
}

// ListAuditTimeline reads one page. Tenant isolation is RLS plus the explicit
// organization filter.
func (s *PostgresStore) ListAuditTimeline(ctx context.Context, q AuditTimelineQuery) (*AuditTimelinePage, error) {
	if q.OrganizationID != "" {
		if err := authorizeTenantOrganizations(ctx, q.OrganizationID); err != nil {
			return nil, err
		}
	}
	where := []string{"e.organization_id IS NULL"}
	args := []any{}
	arg := func(value any) string {
		args = append(args, value)
		return fmt.Sprintf("$%d", len(args))
	}
	if q.OrganizationID != "" {
		where[0] = "e.organization_id = " + arg(q.OrganizationID) + "::uuid"
	}
	if q.Category != "" {
		known := fmt.Sprintf("e.schema_version <= %d AND e.event_type = ANY(", audit.SchemaVersion)
		if audit.Category(q.Category) == audit.CategoryOther {
			where = append(where, "NOT ("+known+arg(audit.KnownTypes())+"))")
		} else {
			where = append(where, known+arg(audit.TypesIn(audit.Category(q.Category)))+")")
		}
	} else {
		where = append(where, "e.event_type <> ALL("+arg(audit.RoutineTypes())+")")
	}
	if q.ActorUserID != "" {
		where = append(where, "e.actor_user_id = "+arg(q.ActorUserID)+"::uuid")
	}
	if q.ResourceType != "" || q.ResourceID != "" {
		key, ok := audit.ResourceKey(q.ResourceType)
		if !ok {
			return nil, fmt.Errorf("unknown audit resource %q", q.ResourceType)
		}
		where = append(where, auditReferenceSQL(key)+" = "+arg(q.ResourceID)+"::uuid")
	}
	if q.RelationshipID != "" {
		where = append(where, auditReferenceSQL(audit.RelationshipKey)+" = "+arg(q.RelationshipID)+"::uuid")
	}
	if q.ResourceType != "" || q.RelationshipID != "" {
		// Matching is already reading the content.
		where = append(where, fmt.Sprintf("e.schema_version <= %d AND e.event_type = ANY(", audit.SchemaVersion)+arg(audit.OpenTypes(q.Reader))+")")
	}
	if q.SupportSessionID != "" {
		where = append(where, auditSupportSessionSQL+" = "+arg(q.SupportSessionID)+"::uuid")
	}
	if q.From != nil {
		where = append(where, "e.created_at >= "+arg(*q.From))
	}
	if q.To != nil {
		where = append(where, "e.created_at < "+arg(*q.To))
	}
	if q.Cursor != "" {
		at, id, err := decodeAuditCursor(q.Cursor)
		if err != nil {
			return nil, err
		}
		where = append(where, "(e.created_at, e.id) < ("+arg(at)+", "+arg(id)+"::uuid)")
	}

	// The page is cut before resolving names, so the joins only touch the rows
	// that are shown. Ids inside details are cast only when they are UUIDs.
	resourceColumns := ""
	for _, resource := range audit.ResourceTypes() {
		key, _ := audit.ResourceKey(string(resource))
		resourceColumns += ", COALESCE(" + auditReferenceSQL(key) + "::text, '')"
	}
	rows, err := s.db(ctx).Query(ctx, `
		WITH page AS (
			SELECT e.*, ARRAY[`+strings.TrimPrefix(resourceColumns, ", ")+`] AS resource_ids,
				COALESCE(`+auditReferenceSQL(audit.RelationshipKey)+`::text, '') AS relationship_ref,
				COALESCE(`+auditSupportSessionSQL+`::text, '') AS support_session_ref
			FROM security_audit_events e
			WHERE `+strings.Join(where, " AND ")+`
			ORDER BY e.created_at DESC, e.id DESC
			LIMIT `+arg(q.Limit+1)+`
		), refs AS (
			SELECT e.*,
				`+auditReferenceSQL("target_user_id")+` AS target_id,
				`+auditDetailUUID("project_id")+` AS project_id,
				`+auditDetailUUID("invitation_id")+` AS invitation_id
			FROM page e
		)
		SELECT r.id, r.event_type, r.schema_version, r.created_at, COALESCE(r.request_id, ''), COALESCE(r.ip, ''), r.details,
			COALESCE(r.actor_user_id::text, ''),
			COALESCE(NULLIF(actor.name, ''), actor.email, ''), COALESCE(actor.platform_admin, FALSE),
			EXISTS (SELECT 1 FROM memberships m WHERE m.user_id = r.actor_user_id AND m.organization_id = r.organization_id),
			COALESCE(NULLIF(target.name, ''), target.email, ''),
			COALESCE(project.name, ''), COALESCE(invitation.email, ''),
			r.resource_ids, r.relationship_ref, r.support_session_ref
		FROM refs r
		LEFT JOIN users actor ON actor.id = r.actor_user_id
		LEFT JOIN users target ON target.id = r.target_id
		LEFT JOIN projects project ON project.id = r.project_id
		LEFT JOIN invitations invitation ON invitation.id = r.invitation_id AND invitation.organization_id = r.organization_id
		ORDER BY r.created_at DESC, r.id DESC`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	page := &AuditTimelinePage{Entries: []AuditTimelineEntry{}}
	for rows.Next() {
		var entry AuditTimelineEntry
		var details []byte
		var staff, member bool
		var resourceIDs []string
		row := audit.Row{}
		if err := rows.Scan(&entry.ID, &row.EventType, &row.SchemaVersion, &entry.OccurredAt, &entry.RequestID, &entry.IP, &details,
			&entry.ActorUserID, &entry.ActorName, &staff, &member, &row.TargetName,
			&row.ProjectName, &row.InviteeEmail, &resourceIDs, &entry.RelationshipID, &entry.SupportSessionID); err != nil {
			return nil, err
		}
		if err := json.Unmarshal(details, &row.Details); err != nil {
			return nil, err
		}
		identifyAuditActor(&entry, q.Reader, q.OrganizationID != "", staff, member)
		row.ActorKind, row.ActorName = entry.ActorKind, entry.ActorName
		entry.EventType = row.EventType
		entry.View = audit.Render(row, q.Reader)
		if entry.Known && !entry.Restricted {
			entry.Resources = auditResources(resourceIDs, row)
		} else {
			entry.RelationshipID = ""
		}
		page.Entries = append(page.Entries, entry)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if len(page.Entries) > q.Limit {
		page.Entries = page.Entries[:q.Limit]
		last := page.Entries[q.Limit-1]
		page.NextCursor = encodeAuditCursor(last.OccurredAt, last.ID)
	}
	return page, nil
}

// auditSupportSessionSQL reads the support session of an event. The ones that
// open and close it are written by the platform, outside the session, and name
// it in their details.
var auditSupportSessionSQL = `COALESCE(e.support_session_id,
	CASE WHEN e.event_type IN ('support_session_started', 'support_session_ended') THEN ` + auditDetailUUID("session_id") + ` END)`

// auditReferenceSQL reads the id an event keeps under key.
func auditReferenceSQL(key string) string {
	if key == "target_user_id" {
		return "COALESCE(e.target_user_id, " + auditDetailUUID(key) + ")"
	}
	return auditDetailUUID(key)
}

// auditResources pairs the ids of a row with audit.ResourceTypes. A person the
// reader cannot name is not identified by id either.
func auditResources(ids []string, row audit.Row) []audit.Resource {
	names := map[audit.ResourceType]string{
		audit.ResourceProject: row.ProjectName, audit.ResourcePerson: row.TargetName, audit.ResourceInvitation: row.InviteeEmail,
	}
	out := []audit.Resource{}
	for i, resource := range audit.ResourceTypes() {
		if ids[i] == "" || (resource == audit.ResourcePerson && names[resource] == "") {
			continue
		}
		out = append(out, audit.Resource{Type: resource, ID: ids[i], Name: names[resource]})
	}
	return out
}

// auditDetailUUID reads an id kept inside details; anything else reads as NULL.
func auditDetailUUID(key string) string {
	return "CASE WHEN e.details->>'" + key + "' ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' THEN (e.details->>'" + key + "')::uuid END"
}

// identifyAuditActor names the actor only to who may know the person: a
// workshop sees its own members, never platform staff or another workshop's
// people, nor the network address they connect from.
func identifyAuditActor(entry *AuditTimelineEntry, reader audit.Reader, tenantRow, staff, member bool) {
	switch {
	case entry.ActorUserID == "":
		entry.ActorKind, entry.ActorName = audit.ActorSystem, audit.SystemName
		return
	case reader == audit.ReaderPlatform || !tenantRow || member:
		entry.ActorKind = audit.ActorPerson
		return
	case staff:
		entry.ActorKind, entry.ActorName = audit.ActorSupport, audit.SupportName
	default:
		entry.ActorKind, entry.ActorName = audit.ActorExternal, audit.ExternalName
	}
	entry.ActorUserID, entry.IP = "", ""
}

func encodeAuditCursor(at time.Time, id string) string {
	return base64.RawURLEncoding.EncodeToString([]byte(at.UTC().Format(time.RFC3339Nano) + "|" + id))
}

func decodeAuditCursor(cursor string) (time.Time, string, error) {
	raw, err := base64.RawURLEncoding.DecodeString(cursor)
	if err != nil {
		return time.Time{}, "", ErrAuditCursorInvalid
	}
	stamp, id, found := strings.Cut(string(raw), "|")
	at, err := time.Parse(time.RFC3339Nano, stamp)
	if !found || err != nil {
		return time.Time{}, "", ErrAuditCursorInvalid
	}
	if len(id) != 36 || uuid.Validate(id) != nil {
		return time.Time{}, "", ErrAuditCursorInvalid
	}
	return at, id, nil
}
