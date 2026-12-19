package storage

import (
	"context"
	"errors"
	"fmt"

	"github.com/jackc/pgx/v5"

	"github.com/tiagofur/muebles-backend/internal/domain"
)

// ErrProjectCommercialTargetNotFound is the uniform 404 for a commercial
// command on a project that does not exist or is outside the caller's tenant.
var ErrProjectCommercialTargetNotFound = errors.New("project not found for commercial command")

// Commercial status guards (#1834 A12), checked under the project lock.
var (
	// ErrCommercialStatusTransition: the graph does not allow from → to.
	ErrCommercialStatusTransition = errors.New("commercial status transition not allowed")
	// ErrCommercialStatusNeedsAcceptedQuote: won requires an accepted QuoteRevision.
	ErrCommercialStatusNeedsAcceptedQuote = errors.New("won requires an accepted quote revision")
	// ErrCommercialStatusReleased: a won project with an active production
	// release cannot leave won.
	ErrCommercialStatusReleased = errors.New("won project has an active production release")
)

// ProjectCommercialEventCommand is one server-authored commercial fact (#1647):
// a deposit or a commercial-status change. Event is fully built by the API
// (server id, server actor, validated payload); CommercialStatus, when set, is
// written to projects.commercial_status in the same transaction.
type ProjectCommercialEventCommand struct {
	Event            domain.ProjectEvent
	CommercialStatus *domain.CommercialStatus
	AuditEventType   string
	IP               string
	RequestID        string
}

// guardCommercialStatusChange applies the commercial graph and its data
// guards (#1834 A12). Repeating the current status is a no-op: it returns
// the event that recorded it, and no second event or audit row is written.
// A repeated status without a recorded event (a legacy row) falls through
// and records it once.
func (s *PostgresStore) guardCommercialStatusChange(ctx context.Context, ev domain.ProjectEvent, from, to domain.CommercialStatus) (*domain.ProjectEvent, error) {
	if from == to {
		var existing domain.ProjectEvent
		var byUser, source, note *string
		var payload []byte
		err := s.db(ctx).QueryRow(ctx, `
			SELECT id, project_id, type, at, by_user_id::text, source, note, payload, created_at
			FROM project_events
			WHERE project_id = $1 AND type = $2
			ORDER BY at DESC, created_at DESC
			LIMIT 1`, ev.ProjectID, ev.Type).Scan(&existing.ID, &existing.ProjectID, &existing.Type, &existing.At,
			&byUser, &source, &note, &payload, &existing.CreatedAt)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, nil
		}
		if err != nil {
			return nil, fmt.Errorf("load current commercial event: %w", err)
		}
		existing.ByUserID = byUser
		if source != nil {
			existing.Source = domain.NormalizeProjectEventSource(*source)
		}
		if note != nil {
			existing.Note = *note
		}
		existing.Payload = payload
		return &existing, nil
	}
	if !domain.CanTransitionCommercialStatus(from, to) {
		return nil, fmt.Errorf("%w: %s → %s", ErrCommercialStatusTransition, from, to)
	}
	if to == domain.CommercialStatusWon {
		var accepted bool
		if err := s.db(ctx).QueryRow(ctx, `
			SELECT EXISTS (SELECT 1 FROM quote_revisions WHERE project_id = $1 AND status = 'accepted')`,
			ev.ProjectID).Scan(&accepted); err != nil {
			return nil, fmt.Errorf("check accepted quote: %w", err)
		}
		if !accepted {
			return nil, ErrCommercialStatusNeedsAcceptedQuote
		}
	}
	if from == domain.CommercialStatusWon {
		var released bool
		if err := s.db(ctx).QueryRow(ctx, `
			SELECT EXISTS (SELECT 1 FROM production_releases WHERE project_id = $1 AND status = 'active')`,
			ev.ProjectID).Scan(&released); err != nil {
			return nil, fmt.Errorf("check active production release: %w", err)
		}
		if released {
			return nil, ErrCommercialStatusReleased
		}
	}
	return nil, nil
}

// RecordProjectCommercialEvent persists the event, the optional commercial
// status and the security audit row atomically. The project row is locked so
// concurrent commands on the same project serialize.
func (s *PostgresStore) RecordProjectCommercialEvent(ctx context.Context, cmd ProjectCommercialEventCommand) (*domain.ProjectEvent, error) {
	if transactionFromContext(ctx) == nil {
		var out *domain.ProjectEvent
		actor, _ := TenantActorFromCtx(ctx)
		if actor.OrganizationID == "" {
			actor.OrganizationID = OrgFromCtx(ctx)
		}
		err := s.WithinTenantTx(ctx, actor, func(txCtx context.Context) error {
			var txErr error
			out, txErr = s.RecordProjectCommercialEvent(txCtx, cmd)
			return txErr
		})
		return out, err
	}

	ev := cmd.Event
	if ev.ID == "" || ev.ProjectID == "" || ev.Type == "" || ev.ByUserID == nil || *ev.ByUserID == "" {
		return nil, fmt.Errorf("commercial event requires id, project, type and server actor")
	}
	org := OrgFromCtx(ctx)

	var projectID, currentStatus string
	err := s.db(ctx).QueryRow(ctx, `
		SELECT id, COALESCE(commercial_status, '') FROM projects
		WHERE id = $1 AND (organization_id = $2 OR sales_organization_id = $2 OR manufacturing_organization_id = $2)
		FOR UPDATE`, ev.ProjectID, org).Scan(&projectID, &currentStatus)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, ErrProjectCommercialTargetNotFound
		}
		return nil, fmt.Errorf("lock project for commercial command: %w", err)
	}

	if cmd.CommercialStatus != nil {
		existing, err := s.guardCommercialStatusChange(ctx, ev, domain.EffectiveCommercialStatus(currentStatus), *cmd.CommercialStatus)
		if err != nil || existing != nil {
			return existing, err
		}
	}

	if _, err := s.db(ctx).Exec(ctx, `
		INSERT INTO project_events
			(id, project_id, type, at, by_user_id, source, note, payload, organization_id)
		VALUES ($1, $2, $3, $4, $5, $6, NULLIF($7, ''), $8, $9)`,
		ev.ID, ev.ProjectID, ev.Type, ev.At, ev.ByUserID, string(domain.NormalizeProjectEventSource(string(ev.Source))),
		ev.Note, nullKitchenLayout(ev.Payload), org); err != nil {
		return nil, fmt.Errorf("insert commercial project event: %w", err)
	}

	if cmd.CommercialStatus != nil {
		if _, err := s.db(ctx).Exec(ctx, `
			UPDATE projects SET commercial_status = $2, updated_at = CURRENT_TIMESTAMP
			WHERE id = $1`, ev.ProjectID, string(*cmd.CommercialStatus)); err != nil {
			return nil, fmt.Errorf("update commercial status: %w", err)
		}
	}

	details := map[string]interface{}{
		"project_id":       ev.ProjectID,
		"project_event_id": ev.ID,
		"project_event":    ev.Type,
	}
	if cmd.CommercialStatus != nil {
		details["commercial_status"] = string(*cmd.CommercialStatus)
	}
	if err := s.InsertSecurityAuditEvent(ctx, SecurityAuditEvent{
		EventType:      cmd.AuditEventType,
		ActorUserID:    *ev.ByUserID,
		OrganizationID: org,
		IP:             cmd.IP,
		RequestID:      cmd.RequestID,
		Details:        details,
	}); err != nil {
		return nil, fmt.Errorf("audit %s: %w", cmd.AuditEventType, err)
	}

	stored := ev
	stored.Source = domain.NormalizeProjectEventSource(string(ev.Source))
	return &stored, nil
}
