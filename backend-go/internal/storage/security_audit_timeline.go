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
	}
	if q.ActorUserID != "" {
		where = append(where, "e.actor_user_id = "+arg(q.ActorUserID)+"::uuid")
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
	rows, err := s.db(ctx).Query(ctx, `
		WITH page AS (
			SELECT e.* FROM security_audit_events e
			WHERE `+strings.Join(where, " AND ")+`
			ORDER BY e.created_at DESC, e.id DESC
			LIMIT `+arg(q.Limit+1)+`
		), refs AS (
			SELECT page.*,
				COALESCE(target_user_id, `+auditDetailUUID("target_user_id")+`) AS target_id,
				`+auditDetailUUID("project_id")+` AS project_id,
				`+auditDetailUUID("invitation_id")+` AS invitation_id
			FROM page
		)
		SELECT r.id, r.event_type, r.schema_version, r.created_at, COALESCE(r.request_id, ''), COALESCE(r.ip, ''), r.details,
			COALESCE(r.actor_user_id::text, ''),
			COALESCE(NULLIF(actor.name, ''), actor.email, ''), COALESCE(actor.platform_admin, FALSE),
			EXISTS (SELECT 1 FROM memberships m WHERE m.user_id = r.actor_user_id AND m.organization_id = r.organization_id),
			COALESCE(NULLIF(target.name, ''), target.email, ''),
			COALESCE(project.name, ''), project.id IS NULL
				OR COALESCE(project.manufacturing_organization_id, project.organization_id) <> r.organization_id,
			COALESCE(invitation.email, '')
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
		row := audit.Row{}
		if err := rows.Scan(&entry.ID, &row.EventType, &row.SchemaVersion, &entry.OccurredAt, &entry.RequestID, &entry.IP, &details,
			&entry.ActorUserID, &entry.ActorName, &staff, &member, &row.TargetName,
			&row.ProjectName, &row.ForeignFactory, &row.InviteeEmail); err != nil {
			return nil, err
		}
		if err := json.Unmarshal(details, &row.Details); err != nil {
			return nil, err
		}
		identifyAuditActor(&entry, q.Reader, q.OrganizationID != "", staff, member)
		row.ActorKind, row.ActorName = entry.ActorKind, entry.ActorName
		entry.EventType = row.EventType
		entry.View = audit.Render(row, q.Reader)
		if entry.Restricted && q.Reader == audit.ReaderWorkshop {
			entry.ActorKind, entry.ActorName, entry.ActorUserID, entry.IP = audit.ActorExternal, audit.ExternalName, "", ""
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

// auditDetailUUID reads an id kept inside details; anything else reads as NULL.
func auditDetailUUID(key string) string {
	return "CASE WHEN details->>'" + key + "' ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' THEN (details->>'" + key + "')::uuid END"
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
	if _, err := uuid.Parse(id); err != nil {
		return time.Time{}, "", ErrAuditCursorInvalid
	}
	return at, id, nil
}
