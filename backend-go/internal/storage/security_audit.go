package storage

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	openapi "github.com/tiagofur/muebles-backend/internal/api/openapi/generated"
	"github.com/tiagofur/muebles-backend/internal/audit"
	"github.com/tiagofur/muebles-backend/internal/metrics"
	"log/slog"
	"time"
)

// Contrato: eventos de auditoría de seguridad (ADR-0004) — inserción,
// sanitización de detalles y listado por org.
func (s *PostgresStore) InsertSecurityAuditEvent(ctx context.Context, ev SecurityAuditEvent) error {
	if transactionFromContext(ctx) == nil {
		// On its own, not part of a change: a client that hangs up must not
		// erase the evidence of what it tried.
		detached, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
		defer cancel()
		ctx = detached
	}
	err := s.insertSecurityAuditEvent(ctx, ev)
	if err != nil {
		if !errors.Is(ctx.Err(), context.Canceled) { // else the request was abandoned, with its change
			metrics.AuditFailures.Inc()
		}
		return err
	}
	metrics.AuditEvents.Inc(ev.EventType)
	return nil
}

func (s *PostgresStore) insertSecurityAuditEvent(ctx context.Context, ev SecurityAuditEvent) error {
	if transactionFromContext(ctx) == nil {
		return s.WithinTenantTx(ctx, TenantActor{OrganizationID: ev.OrganizationID, UserID: ev.ActorUserID}, func(txCtx context.Context) error {
			return s.insertSecurityAuditEvent(txCtx, ev)
		})
	}
	details, undeclared, err := audit.Encode(ev.EventType, ev.Details)
	if err != nil {
		return fmt.Errorf("encode security audit details: %w", err)
	}
	if len(undeclared) > 0 {
		slog.Error("security audit details left out: declare them in internal/audit",
			"event_type", ev.EventType, "fields", undeclared)
	}
	schemaVersion := ev.SchemaVersion
	if schemaVersion == 0 {
		schemaVersion = 1
	}
	requestID := ev.RequestID
	if requestID == "" {
		if legacyRequestID, ok := ev.Details["request_id"].(string); ok {
			requestID = legacyRequestID
		}
	}
	args := []any{ev.EventType, schemaVersion, requestID, ev.ActorUserID,
		ev.TargetUserID, ev.OrganizationID, ev.IP, details}
	// Without a value the column takes the support session of the transaction.
	column, value := "", ""
	if sessionID := supportSessionForAudit(ctx, ev.OrganizationID); sessionID != "" {
		column, value = ", support_session_id", ", $9::uuid"
		args = append(args, sessionID)
	}
	_, err = s.db(ctx).Exec(ctx, `
		INSERT INTO security_audit_events (
			event_type, schema_version, request_id, actor_user_id,
			target_user_id, organization_id, ip, details`+column+`
		)
		VALUES (
			$1, $2, nullif($3, ''), nullif($4, '')::uuid,
			nullif($5, '')::uuid, nullif($6, '')::uuid, nullif($7, ''), $8::jsonb`+value+`
		)`, args...)
	return err
}

// ListSecurityAuditEvents returns the newest events, optionally filtered by
// organization (empty string = platform-wide, platform console only).
func (s *PostgresStore) ListSecurityAuditEvents(ctx context.Context, organizationID string, limit int) ([]openapi.SecurityAuditEvent, error) {
	if organizationID != "" && transactionFromContext(ctx) != nil {
		if err := authorizeTenantOrganizations(ctx, organizationID); err != nil {
			return nil, err
		}
	}
	if limit <= 0 || limit > 500 {
		limit = 100
	}
	rows, err := s.db(ctx).Query(ctx, `
		SELECT id, event_type, actor_user_id, target_user_id, organization_id, COALESCE(ip, ''), details, created_at
		FROM security_audit_events
		WHERE ($1 = '' OR organization_id = $1::uuid)
		ORDER BY created_at DESC
		LIMIT $2`, organizationID, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []openapi.SecurityAuditEvent{}
	for rows.Next() {
		var id, eventType, ip string
		var actor, target, org *string
		var details []byte
		var createdAt time.Time
		if err := rows.Scan(&id, &eventType, &actor, &target, &org, &ip, &details, &createdAt); err != nil {
			return nil, err
		}
		decoded := map[string]any{}
		if err := json.Unmarshal(details, &decoded); err != nil {
			return nil, err
		}
		out = append(out, openapi.SecurityAuditEvent{ID: id, EventType: eventType, ActorUserID: actor, TargetUserID: target, OrganizationID: org, IP: ip, Details: decoded, CreatedAt: createdAt.UTC().Format(time.RFC3339Nano)})
	}
	return out, rows.Err()
}
