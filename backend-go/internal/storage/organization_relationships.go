package storage

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/tiagofur/muebles-backend/internal/audit"
	"github.com/tiagofur/muebles-backend/internal/domain"
)

// Contrato: vínculos entre talleres (#453). RLS only shows a relationship to
// its two parties, so every method runs inside the tenant of one of them.

var (
	ErrRelationshipNotFound = errors.New("organization relationship not found")
	ErrRelationshipExists   = errors.New("an open organization relationship already exists")
	// ErrProjectManufacturerDenied: the relationship was cut while the project
	// was being created.
	ErrProjectManufacturerDenied = errors.New("the relationship does not allow this manufacturer")
	ErrRelationshipCursorInvalid = errors.New("invalid organization relationship cursor")
)

// RelationshipQuery selects relationships of the active organization.
type RelationshipQuery struct {
	Status domain.RelationshipStatus
	Type   domain.RelationshipType
	// CounterpartyID is the other organization of the relationship.
	CounterpartyID string
	Cursor         string
	Limit          int
}

// RelationshipPage is one page, newest first.
type RelationshipPage struct {
	Items      []domain.OrganizationRelationship
	NextCursor string
}

// relationshipSelect counts as open work the states that offboarding also counts.
const relationshipSelect = `
	SELECT r.id, r.type, r.status, r.capabilities, r.origin, r.valid_from, r.valid_to, r.terms_version,
		r.pending_capabilities, r.pending_valid_to, COALESCE(r.pending_by_organization_id::text, ''), r.pending_at,
		COALESCE(r.status_reason, ''), COALESCE(r.suspended_by_organization_id::text, ''),
		r.created_at, r.updated_at, r.version,
		source.id, source.name, source.slug, source.type, source.status, source.license_plan, source.license_expires_at,
		target.id, target.name, target.slug, target.type, target.status, target.license_plan, target.license_expires_at,
		CASE WHEN r.type IN ('sales_channel', 'manufacturer') THEN (
			SELECT count(*) FROM projects p
			WHERE p.sales_organization_id = CASE r.type WHEN 'sales_channel' THEN r.target_organization_id ELSE r.source_organization_id END
			  AND p.manufacturing_organization_id = CASE r.type WHEN 'sales_channel' THEN r.source_organization_id ELSE r.target_organization_id END
			  AND p.status IN ('draft', 'quoted', 'accepted')
		) ELSE 0 END
	FROM organization_relationships r
	JOIN organizations source ON source.id = r.source_organization_id
	JOIN organizations target ON target.id = r.target_organization_id`

func scanRelationship(row pgx.Row) (*domain.OrganizationRelationship, error) {
	var out domain.OrganizationRelationship
	var capabilities, pendingCapabilities []string
	var pending domain.RelationshipTermsProposal
	var pendingAt *time.Time
	var sourceOrg, targetOrg domain.Organization
	if err := row.Scan(&out.ID, &out.Type, &out.Status, &capabilities, &out.Origin, &out.ValidFrom, &out.ValidTo, &out.TermsVersion,
		&pendingCapabilities, &pending.ValidTo, &pending.ByOrganizationID, &pendingAt,
		&out.StatusReason, &out.SuspendedByOrganizationID, &out.CreatedAt, &out.UpdatedAt, &out.Version,
		&sourceOrg.ID, &sourceOrg.Name, &sourceOrg.Slug, &sourceOrg.Type, &sourceOrg.Status, &sourceOrg.LicensePlan, &sourceOrg.LicenseExpiresAt,
		&targetOrg.ID, &targetOrg.Name, &targetOrg.Slug, &targetOrg.Type, &targetOrg.Status, &targetOrg.LicensePlan, &targetOrg.LicenseExpiresAt,
		&out.OpenWorkCount); err != nil {
		return nil, err
	}
	out.Capabilities = relationshipCapabilities(capabilities)
	if pendingAt != nil {
		pending.Capabilities, pending.At = relationshipCapabilities(pendingCapabilities), *pendingAt
		out.PendingTerms = &pending
	}
	now := time.Now()
	out.Source, out.Target = relationshipParty(sourceOrg, now), relationshipParty(targetOrg, now)
	return &out, nil
}

func relationshipCapabilities(values []string) []domain.RelationshipCapability {
	out := make([]domain.RelationshipCapability, len(values))
	for i, value := range values {
		out[i] = domain.RelationshipCapability(value)
	}
	return out
}

func relationshipCapabilityValues(values []domain.RelationshipCapability) []string {
	out := make([]string, len(values))
	for i, value := range values {
		out[i] = string(value)
	}
	return out
}

func relationshipParty(org domain.Organization, now time.Time) domain.RelationshipOrganization {
	return domain.RelationshipOrganization{
		ID: org.ID, Name: org.Name, Slug: org.Slug, Type: org.Type,
		Operational: org.Status == domain.OrganizationStatusActive &&
			domain.LicenseStatusAt(org.LicensePlan, org.LicenseExpiresAt, now) != domain.LicenseStatusExpired,
	}
}

func (s *PostgresStore) GetOrganizationRelationship(ctx context.Context, id string) (*domain.OrganizationRelationship, error) {
	return runInTenantTx(s, ctx, func(ctx context.Context) (*domain.OrganizationRelationship, error) {
		out, err := scanRelationship(s.db(ctx).QueryRow(ctx, relationshipSelect+` WHERE r.id = $1`, id))
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, ErrRelationshipNotFound
		}
		return out, err
	})
}

func (s *PostgresStore) ListOrganizationRelationships(ctx context.Context, q RelationshipQuery) (*RelationshipPage, error) {
	return runInTenantTx(s, ctx, func(ctx context.Context) (*RelationshipPage, error) {
		where := []string{"TRUE"}
		args := []any{}
		arg := func(value any) string {
			args = append(args, value)
			return fmt.Sprintf("$%d", len(args))
		}
		if q.Status != "" {
			where = append(where, "r.status = "+arg(string(q.Status)))
		}
		if q.Type != "" {
			where = append(where, "r.type = "+arg(string(q.Type)))
		}
		if q.CounterpartyID != "" {
			where = append(where, arg(q.CounterpartyID)+"::uuid IN (r.source_organization_id, r.target_organization_id)")
		}
		if q.Cursor != "" {
			at, id, err := decodeAuditCursor(q.Cursor)
			if err != nil {
				return nil, ErrRelationshipCursorInvalid
			}
			where = append(where, "(r.created_at, r.id) < ("+arg(at)+", "+arg(id)+"::uuid)")
		}
		rows, err := s.db(ctx).Query(ctx, relationshipSelect+` WHERE `+strings.Join(where, " AND ")+
			` ORDER BY r.created_at DESC, r.id DESC LIMIT `+arg(q.Limit+1), args...)
		if err != nil {
			return nil, err
		}
		defer rows.Close()
		page := &RelationshipPage{Items: []domain.OrganizationRelationship{}}
		for rows.Next() {
			item, err := scanRelationship(rows)
			if err != nil {
				return nil, err
			}
			page.Items = append(page.Items, *item)
		}
		if err := rows.Err(); err != nil {
			return nil, err
		}
		if len(page.Items) > q.Limit {
			page.Items = page.Items[:q.Limit]
			last := page.Items[q.Limit-1]
			page.NextCursor = encodeAuditCursor(last.CreatedAt, last.ID)
		}
		return page, nil
	})
}

// CreateOrganizationRelationship writes a new relationship of the active
// organization, which is its source.
func (s *PostgresStore) CreateOrganizationRelationship(ctx context.Context, value domain.OrganizationRelationship) (*domain.OrganizationRelationship, error) {
	return runInTenantTx(s, ctx, func(ctx context.Context) (*domain.OrganizationRelationship, error) {
		var validFrom *time.Time
		if !value.ValidFrom.IsZero() {
			validFrom = &value.ValidFrom
		}
		var id string
		err := s.db(ctx).QueryRow(ctx, `
			INSERT INTO organization_relationships (
				source_organization_id, target_organization_id, type, status, capabilities, origin, valid_from, valid_to
			) VALUES ($1, $2, $3, $4, $5, $6, COALESCE($7, NOW()), $8)
			ON CONFLICT DO NOTHING
			RETURNING id`,
			value.Source.ID, value.Target.ID, string(value.Type), string(value.Status), relationshipCapabilityValues(value.Capabilities), value.Origin, validFrom, value.ValidTo).Scan(&id)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, ErrRelationshipExists
		}
		if err != nil {
			return nil, err
		}
		return s.GetOrganizationRelationship(ctx, id)
	})
}

// TransitionOrganizationRelationship moves the relationship to another state.
// The database decides whether this party may do it.
func (s *PostgresStore) TransitionOrganizationRelationship(ctx context.Context, id string, to domain.RelationshipStatus, reason string, expectedVersion int64) (*domain.OrganizationRelationship, error) {
	return s.changeRelationship(ctx, id, `
			UPDATE organization_relationships
			   SET status = $3, status_reason = NULLIF($4, ''), version = version + 1
			 WHERE id = $1 AND version = $2`, expectedVersion, string(to), reason)
}

// ApplyRelationshipTerms puts terms in force: the ones the other party
// proposed, or narrower ones.
func (s *PostgresStore) ApplyRelationshipTerms(ctx context.Context, id string, terms domain.RelationshipTerms, expectedVersion int64) (*domain.OrganizationRelationship, error) {
	return s.changeRelationship(ctx, id, `
			UPDATE organization_relationships
			   SET capabilities = $3, valid_to = $4, terms_version = terms_version + 1, version = version + 1
			 WHERE id = $1 AND version = $2`, expectedVersion, relationshipCapabilityValues(terms.Capabilities), terms.ValidTo)
}

// SetRelationshipTermsProposal records the proposal of the active
// organization, or removes the pending one when terms is nil.
func (s *PostgresStore) SetRelationshipTermsProposal(ctx context.Context, id string, terms *domain.RelationshipTerms, expectedVersion int64) (*domain.OrganizationRelationship, error) {
	var capabilities []string
	var validTo *time.Time
	if terms != nil {
		capabilities, validTo = relationshipCapabilityValues(terms.Capabilities), terms.ValidTo
	}
	return s.changeRelationship(ctx, id, `
			UPDATE organization_relationships
			   SET pending_capabilities = $3, pending_valid_to = $4, version = version + 1
			 WHERE id = $1 AND version = $2`, expectedVersion, capabilities, validTo)
}

func (s *PostgresStore) changeRelationship(ctx context.Context, id, update string, expectedVersion int64, values ...any) (*domain.OrganizationRelationship, error) {
	return runInTenantTx(s, ctx, func(ctx context.Context) (*domain.OrganizationRelationship, error) {
		tag, err := s.db(ctx).Exec(ctx, update, append([]any{id, expectedVersion}, values...)...)
		if err != nil {
			return nil, err
		}
		if tag.RowsAffected() == 0 {
			if _, err := s.GetOrganizationRelationship(ctx, id); err != nil {
				return nil, err
			}
			return nil, ErrVersionConflict
		}
		return s.GetOrganizationRelationship(ctx, id)
	})
}

// LockSalesPartnerCount serializes the commands that add sales partners to the
// active organization and returns how many open ones it has as manufacturer.
func (s *PostgresStore) LockSalesPartnerCount(ctx context.Context) (int64, error) {
	return runInTenantTx(s, ctx, func(ctx context.Context) (int64, error) {
		if _, err := s.db(ctx).Exec(ctx,
			`SELECT pg_advisory_xact_lock(hashtextextended('sales_partners:' || app_current_organization_id()::text, 0))`); err != nil {
			return 0, err
		}
		var count int64
		err := s.db(ctx).QueryRow(ctx, `
			SELECT count(*) FROM organization_relationships
			 WHERE status <> 'terminated'
			   AND ((type = 'sales_channel' AND source_organization_id = app_current_organization_id())
			     OR (type = 'manufacturer' AND target_organization_id = app_current_organization_id()))`).Scan(&count)
		return count, err
	})
}

// InsertRelationshipAuditEvent leaves the evidence in both organizations: the
// acting one keeps its own event and the other one a copy without the address
// of the person. It joins the transaction of the change.
func (s *PostgresStore) InsertRelationshipAuditEvent(ctx context.Context, relationshipID string, ev SecurityAuditEvent) error {
	if transactionFromContext(ctx) == nil {
		return errors.New("a relationship audit event belongs to the transaction of its change")
	}
	if err := s.InsertSecurityAuditEvent(ctx, ev); err != nil {
		return err
	}
	details, _, err := audit.Encode(ev.EventType, ev.Details)
	if err != nil {
		return err
	}
	_, err = s.db(ctx).Exec(ctx, `SELECT record_relationship_audit_for_counterparty($1, $2, $3, $4::jsonb)`,
		relationshipID, ev.EventType, ev.RequestID, details)
	return err
}
