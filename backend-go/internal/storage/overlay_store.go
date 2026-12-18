package storage

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/tiagofur/muebles-backend/internal/domain"
)

// #775 [P1][LIB-4]: Organization manufacturing-library overlays and conflict-safe
// 3-way rebase storage operations.

var (
	// ErrOverlayNotFound is returned when an overlay is not found or not accessible via RLS.
	ErrOverlayNotFound = errors.New("library overlay not found")

	// ErrOverlayConflictNotFound is returned when a rebase conflict record is not found.
	ErrOverlayConflictNotFound = errors.New("library overlay conflict not found")

	// ErrOverlayConflictAlreadyResolved is returned when attempting to resolve an already-resolved conflict.
	ErrOverlayConflictAlreadyResolved = errors.New("library overlay conflict already resolved")

	// ErrNoPolicyDraft is returned when an activation finds no staged draft.
	ErrNoPolicyDraft = errors.New("library overlay has no policy draft to activate")
)

// CreateOverlay inserts a new organization library overlay.
func (s *PostgresStore) CreateOverlay(ctx context.Context, overlay *domain.LibraryOverlay) (*domain.LibraryOverlay, error) {
	if overlay == nil {
		return nil, errors.New("overlay must not be nil")
	}
	if overlay.ID == uuid.Nil {
		overlay.ID = uuid.New()
	}
	if overlay.Status == "" {
		overlay.Status = "active"
	}
	if len(overlay.Overrides) == 0 {
		overlay.Overrides = json.RawMessage("{}")
	}

	customResourceIDsJSON, err := json.Marshal(overlay.CustomResourceIDs)
	if err != nil {
		return nil, fmt.Errorf("marshal custom_resource_ids: %w", err)
	}

	const query = `
		INSERT INTO library_overlays (
			id, organization_id, library_id, base_release_id, status, overrides, custom_resource_ids, created_at, updated_at
		) VALUES ($1, $2, $3, $4, $5, $6, $7, NOW(), NOW())
		RETURNING id, organization_id, library_id, base_release_id, status, overrides, custom_resource_ids, version, policy_draft, created_at, updated_at`

	row := s.db(ctx).QueryRow(ctx, query,
		overlay.ID,
		overlay.OrganizationID,
		overlay.LibraryID,
		overlay.BaseReleaseID,
		overlay.Status,
		overlay.Overrides,
		customResourceIDsJSON,
	)

	created, err := scanOverlay(row)
	if err != nil {
		return nil, err
	}
	slog.Info("library overlay created", "overlay_id", created.ID, "organization_id", created.OrganizationID, "version", created.Version)
	return created, nil
}

// GetOverlayByID returns a library overlay by its ID (enforced by RLS).
func (s *PostgresStore) GetOverlayByID(ctx context.Context, id uuid.UUID) (*domain.LibraryOverlay, error) {
	const query = `
		SELECT id, organization_id, library_id, base_release_id, status, overrides, custom_resource_ids, version, policy_draft, created_at, updated_at
		FROM library_overlays
		WHERE id = $1`

	row := s.db(ctx).QueryRow(ctx, query, id)
	overlay, err := scanOverlay(row)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, ErrOverlayNotFound
		}
		return nil, fmt.Errorf("get overlay %s: %w", id, err)
	}
	return overlay, nil
}

// GetActiveOverlayByLibrary returns the active overlay for an organization and library.
func (s *PostgresStore) GetActiveOverlayByLibrary(ctx context.Context, organizationID, libraryID uuid.UUID) (*domain.LibraryOverlay, error) {
	const query = `
		SELECT id, organization_id, library_id, base_release_id, status, overrides, custom_resource_ids, version, policy_draft, created_at, updated_at
		FROM library_overlays
		WHERE organization_id = $1 AND library_id = $2 AND status IN ('active', 'rebase_conflict')
		ORDER BY created_at DESC
		LIMIT 1`

	row := s.db(ctx).QueryRow(ctx, query, organizationID, libraryID)
	overlay, err := scanOverlay(row)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, ErrOverlayNotFound
		}
		return nil, fmt.Errorf("get active overlay for org %s lib %s: %w", organizationID, libraryID, err)
	}
	return overlay, nil
}

// UpdateOverlayOverrides updates the overrides payload and custom resources
// list of an overlay under OPTIMISTIC CONCURRENCY (#875 slice 4): the update
// lands only when `expectedVersion` still matches, and every landing update
// bumps the version. Zero rows mean either a lost race (ErrVersionConflict —
// another editor wrote first) or an absent overlay (ErrOverlayNotFound);
// callers surface the conflict instead of silently overwriting.
func (s *PostgresStore) UpdateOverlayOverrides(
	ctx context.Context,
	id uuid.UUID,
	expectedVersion int64,
	overrides json.RawMessage,
	customResourceIDs []uuid.UUID,
) error {
	if len(overrides) == 0 {
		overrides = json.RawMessage("{}")
	}
	customResourceIDsJSON, err := json.Marshal(customResourceIDs)
	if err != nil {
		return fmt.Errorf("marshal custom_resource_ids: %w", err)
	}

	const query = `
		UPDATE library_overlays
		SET overrides = $2,
		    custom_resource_ids = $3,
		    version = version + 1,
		    updated_at = NOW()
		WHERE id = $1 AND version = $4
		RETURNING version`

	var newVersion int64
	err = s.db(ctx).QueryRow(ctx, query, id, overrides, customResourceIDsJSON, expectedVersion).Scan(&newVersion)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			var exists bool
			if scanErr := s.db(ctx).QueryRow(ctx,
				`SELECT EXISTS (SELECT 1 FROM library_overlays WHERE id = $1)`, id).Scan(&exists); scanErr == nil && !exists {
				return ErrOverlayNotFound
			}
			return ErrVersionConflict
		}
		return fmt.Errorf("update overlay overrides %s: %w", id, err)
	}
	return nil
}

// SavePolicyDraft stages the construction policy draft (#875 slice 5). The
// ACTIVE overrides keep governing every resolve; the draft only becomes
// effective through ActivatePolicyDraft. The write is value-agnostic on
// purpose — an INVALID draft is persistable per the issue contract; the
// activation gate owns validation. Same optimistic-concurrency contract as
// every overlay write: stale version conflicts, landing write bumps.
func (s *PostgresStore) SavePolicyDraft(
	ctx context.Context,
	id uuid.UUID,
	expectedVersion int64,
	draft json.RawMessage,
) error {
	const query = `
		UPDATE library_overlays
		SET policy_draft = $2,
		    version = version + 1,
		    updated_at = NOW()
		WHERE id = $1 AND version = $3
		RETURNING version`

	var newVersion int64
	err := s.db(ctx).QueryRow(ctx, query, id, draft, expectedVersion).Scan(&newVersion)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return s.overlayWriteZeroRows(ctx, id)
		}
		return fmt.Errorf("save policy draft %s: %w", id, err)
	}
	return nil
}

// ActivatePolicyDraft promotes the staged draft into the ACTIVE overrides in
// ONE atomic UPDATE (#875 slice 5): the caller supplies the merged overrides
// computed from the draft it validated; this write swaps them in, clears the
// draft and bumps the version together — there is no intermediate state where
// the draft is gone but the policy unchanged. The `policy_draft IS NOT NULL`
// guard plus the version precondition make a retried activation impossible to
// double-apply: after the first landing, a retry is a stale-version conflict.
func (s *PostgresStore) ActivatePolicyDraft(
	ctx context.Context,
	id uuid.UUID,
	expectedVersion int64,
	mergedOverrides json.RawMessage,
) error {
	const query = `
		UPDATE library_overlays
		SET overrides = $2,
		    policy_draft = NULL,
		    version = version + 1,
		    updated_at = NOW()
		WHERE id = $1 AND version = $3 AND policy_draft IS NOT NULL
		RETURNING version`

	var newVersion int64
	err := s.db(ctx).QueryRow(ctx, query, id, mergedOverrides, expectedVersion).Scan(&newVersion)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			var exists, hasDraft bool
			if scanErr := s.db(ctx).QueryRow(ctx,
				`SELECT EXISTS (SELECT 1 FROM library_overlays WHERE id = $1),
				        EXISTS (SELECT 1 FROM library_overlays WHERE id = $1 AND policy_draft IS NOT NULL)`,
				id).Scan(&exists, &hasDraft); scanErr == nil {
				if !exists {
					return ErrOverlayNotFound
				}
				if !hasDraft {
					return ErrNoPolicyDraft
				}
			}
			return ErrVersionConflict
		}
		return fmt.Errorf("activate policy draft %s: %w", id, err)
	}
	return nil
}

// overlayWriteZeroRows distinguishes an absent overlay from a lost version
// race for the single-precondition writes.
func (s *PostgresStore) overlayWriteZeroRows(ctx context.Context, id uuid.UUID) error {
	var exists bool
	if scanErr := s.db(ctx).QueryRow(ctx,
		`SELECT EXISTS (SELECT 1 FROM library_overlays WHERE id = $1)`, id).Scan(&exists); scanErr == nil && !exists {
		return ErrOverlayNotFound
	}
	return ErrVersionConflict
}

// LockOverlayForUpdate reads an overlay and row-locks it until the request
// commits (#1833 M4). The rebase and the conflict resolution read the
// overrides they merge under this lock, so a concurrent overrides write
// either lands first (and is merged) or waits and then loses on the version
// the rebase bumps.
func (s *PostgresStore) LockOverlayForUpdate(ctx context.Context, id uuid.UUID) (*domain.LibraryOverlay, error) {
	const query = `
		SELECT id, organization_id, library_id, base_release_id, status, overrides, custom_resource_ids, version, policy_draft, created_at, updated_at
		FROM library_overlays
		WHERE id = $1
		FOR UPDATE`

	overlay, err := scanOverlay(s.db(ctx).QueryRow(ctx, query, id))
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, ErrOverlayNotFound
		}
		return nil, fmt.Errorf("lock overlay %s: %w", id, err)
	}
	return overlay, nil
}

// UpdateOverlayStatus updates the status of an overlay. Like every overlay
// write it bumps the version (#1833 M4): a client holding the version from
// before a rebase must not overwrite what the rebase decided.
func (s *PostgresStore) UpdateOverlayStatus(ctx context.Context, id uuid.UUID, status string) error {
	const query = `
		UPDATE library_overlays
		SET status = $2,
		    version = version + 1,
		    updated_at = NOW()
		WHERE id = $1`

	tag, err := s.db(ctx).Exec(ctx, query, id, status)
	if err != nil {
		return fmt.Errorf("update overlay status %s: %w", id, err)
	}
	if tag.RowsAffected() == 0 {
		return ErrOverlayNotFound
	}
	return nil
}

// UpdateOverlayBaseRelease atomically updates the base release and overrides
// following a rebase, and bumps the version (#1833 M4).
func (s *PostgresStore) UpdateOverlayBaseRelease(
	ctx context.Context,
	id uuid.UUID,
	newBaseReleaseID uuid.UUID,
	overrides json.RawMessage,
	status string,
) error {
	if len(overrides) == 0 {
		overrides = json.RawMessage("{}")
	}

	const query = `
		UPDATE library_overlays
		SET base_release_id = $2,
		    overrides = $3,
		    status = $4,
		    version = version + 1,
		    updated_at = NOW()
		WHERE id = $1`

	tag, err := s.db(ctx).Exec(ctx, query, id, newBaseReleaseID, overrides, status)
	if err != nil {
		return fmt.Errorf("update overlay base release %s: %w", id, err)
	}
	if tag.RowsAffected() == 0 {
		return ErrOverlayNotFound
	}
	return nil
}

// ReplaceOverlayPendingConflicts replaces all pending conflicts for an overlay with a new set.
func (s *PostgresStore) ReplaceOverlayPendingConflicts(
	ctx context.Context,
	overlayID uuid.UUID,
	conflicts []domain.LibraryOverlayConflict,
) error {
	tx, err := s.beginTx(ctx)
	if err != nil {
		return fmt.Errorf("begin replace conflicts tx: %w", err)
	}
	defer tx.Rollback(ctx)

	// Delete existing pending conflicts for this overlay
	const deletePending = `
		DELETE FROM library_overlay_conflicts
		WHERE overlay_id = $1 AND status = 'pending'`

	if _, err := tx.Exec(ctx, deletePending, overlayID); err != nil {
		return fmt.Errorf("delete pending conflicts for overlay %s: %w", overlayID, err)
	}

	const insertQuery = `
		INSERT INTO library_overlay_conflicts (
			id, overlay_id, organization_id, old_base_release_id, new_base_release_id,
			conflict_type, path, old_base_value, new_base_value, custom_value,
			status, created_at
		) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, NOW())`

	for _, c := range conflicts {
		conflictID := c.ID
		if conflictID == uuid.Nil {
			conflictID = uuid.New()
		}

		oldValJSON, err := marshalNullableJSON(c.OldBaseValue)
		if err != nil {
			return fmt.Errorf("marshal old_base_value for %s: %w", c.Path, err)
		}
		newValJSON, err := marshalNullableJSON(c.NewBaseValue)
		if err != nil {
			return fmt.Errorf("marshal new_base_value for %s: %w", c.Path, err)
		}
		customValJSON, err := marshalNullableJSON(c.CustomValue)
		if err != nil {
			return fmt.Errorf("marshal custom_value for %s: %w", c.Path, err)
		}

		status := c.Status
		if status == "" {
			status = "pending"
		}

		if _, err := tx.Exec(ctx, insertQuery,
			conflictID,
			c.OverlayID,
			c.OrganizationID,
			c.OldBaseReleaseID,
			c.NewBaseReleaseID,
			string(c.ConflictType),
			c.Path,
			oldValJSON,
			newValJSON,
			customValJSON,
			status,
		); err != nil {
			return fmt.Errorf("insert conflict for path %s: %w", c.Path, err)
		}
	}

	return tx.Commit(ctx)
}

// ListOverlayConflicts returns all conflicts for an overlay, optionally filtered by status.
func (s *PostgresStore) ListOverlayConflicts(
	ctx context.Context,
	overlayID uuid.UUID,
	statusFilter string,
) ([]domain.LibraryOverlayConflict, error) {
	const query = `
		SELECT id, overlay_id, organization_id, old_base_release_id, new_base_release_id,
		       conflict_type, path, old_base_value, new_base_value, custom_value,
		       status, resolution_action, resolved_value, resolved_by, resolved_at, created_at
		FROM library_overlay_conflicts
		WHERE overlay_id = $1
		  AND ($2 = '' OR status = $2)
		ORDER BY created_at ASC`

	rows, err := s.db(ctx).Query(ctx, query, overlayID, statusFilter)
	if err != nil {
		return nil, fmt.Errorf("list overlay conflicts for %s: %w", overlayID, err)
	}
	defer rows.Close()

	var conflicts []domain.LibraryOverlayConflict
	for rows.Next() {
		c, err := scanOverlayConflict(rows)
		if err != nil {
			return nil, fmt.Errorf("scan overlay conflict: %w", err)
		}
		conflicts = append(conflicts, *c)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate overlay conflicts: %w", err)
	}

	return conflicts, nil
}

// ListResolvedConflictBatch returns the resolved conflicts recorded by the
// SAME rebase as the given conflict (#1833 A6). One rebase stores its batch
// in one transaction, so the batch shares overlay, base pair and created_at
// (NOW() is fixed per transaction). Conflicts resolved in earlier rebases
// stay in the table as history and must never be re-applied.
func (s *PostgresStore) ListResolvedConflictBatch(ctx context.Context, conflict domain.LibraryOverlayConflict) ([]domain.LibraryOverlayConflict, error) {
	const query = `
		SELECT id, overlay_id, organization_id, old_base_release_id, new_base_release_id,
		       conflict_type, path, old_base_value, new_base_value, custom_value,
		       status, resolution_action, resolved_value, resolved_by, resolved_at, created_at
		FROM library_overlay_conflicts
		WHERE overlay_id = $1
		  AND old_base_release_id = $2
		  AND new_base_release_id = $3
		  AND created_at = $4
		  AND status = 'resolved'
		ORDER BY created_at ASC, path ASC`

	rows, err := s.db(ctx).Query(ctx, query, conflict.OverlayID, conflict.OldBaseReleaseID, conflict.NewBaseReleaseID, conflict.CreatedAt)
	if err != nil {
		return nil, fmt.Errorf("list resolved conflict batch for %s: %w", conflict.OverlayID, err)
	}
	defer rows.Close()

	var conflicts []domain.LibraryOverlayConflict
	for rows.Next() {
		c, err := scanOverlayConflict(rows)
		if err != nil {
			return nil, fmt.Errorf("scan overlay conflict: %w", err)
		}
		conflicts = append(conflicts, *c)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate overlay conflicts: %w", err)
	}
	return conflicts, nil
}

// GetOverlayConflictByID retrieves a single conflict record by its ID.
func (s *PostgresStore) GetOverlayConflictByID(ctx context.Context, conflictID uuid.UUID) (*domain.LibraryOverlayConflict, error) {
	const query = `
		SELECT id, overlay_id, organization_id, old_base_release_id, new_base_release_id,
		       conflict_type, path, old_base_value, new_base_value, custom_value,
		       status, resolution_action, resolved_value, resolved_by, resolved_at, created_at
		FROM library_overlay_conflicts
		WHERE id = $1`

	row := s.db(ctx).QueryRow(ctx, query, conflictID)
	c, err := scanOverlayConflict(row)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, ErrOverlayConflictNotFound
		}
		return nil, fmt.Errorf("get overlay conflict %s: %w", conflictID, err)
	}
	return c, nil
}

// ResolveOverlayConflict marks a conflict as resolved with an explicit resolution action and value.
func (s *PostgresStore) ResolveOverlayConflict(
	ctx context.Context,
	conflictID uuid.UUID,
	action domain.ResolutionAction,
	resolvedValue any,
	resolvedBy *uuid.UUID,
) error {
	resolvedValJSON, err := marshalNullableJSON(resolvedValue)
	if err != nil {
		return fmt.Errorf("marshal resolved_value: %w", err)
	}

	const query = `
		UPDATE library_overlay_conflicts
		SET status = 'resolved',
		    resolution_action = $2,
		    resolved_value = $3,
		    resolved_by = $4,
		    resolved_at = NOW()
		WHERE id = $1
		  AND status = 'pending'`

	tag, err := s.db(ctx).Exec(ctx, query, conflictID, string(action), resolvedValJSON, resolvedBy)
	if err != nil {
		return fmt.Errorf("resolve overlay conflict %s: %w", conflictID, err)
	}
	if tag.RowsAffected() == 0 {
		c, lookupErr := s.GetOverlayConflictByID(ctx, conflictID)
		if lookupErr != nil {
			return lookupErr
		}
		if c.Status == "resolved" {
			return ErrOverlayConflictAlreadyResolved
		}
		return fmt.Errorf("resolve conflict %s: no rows affected", conflictID)
	}
	return nil
}

// CountPendingConflicts returns the count of unresolved conflicts for an overlay.
func (s *PostgresStore) CountPendingConflicts(ctx context.Context, overlayID uuid.UUID) (int, error) {
	const query = `
		SELECT COUNT(*)
		FROM library_overlay_conflicts
		WHERE overlay_id = $1 AND status = 'pending'`

	var count int
	err := s.db(ctx).QueryRow(ctx, query, overlayID).Scan(&count)
	if err != nil {
		return 0, fmt.Errorf("count pending conflicts for %s: %w", overlayID, err)
	}
	return count, nil
}

// ─── Helpers & Scanners ───────────────────────────────────────────────────────

type scannableRow interface {
	Scan(dest ...any) error
}

func scanOverlay(row scannableRow) (*domain.LibraryOverlay, error) {
	var o domain.LibraryOverlay
	var customResourceIDsBytes []byte
	var policyDraftBytes []byte

	err := row.Scan(
		&o.ID,
		&o.OrganizationID,
		&o.LibraryID,
		&o.BaseReleaseID,
		&o.Status,
		&o.Overrides,
		&customResourceIDsBytes,
		&o.Version,
		&policyDraftBytes,
		&o.CreatedAt,
		&o.UpdatedAt,
	)
	if err != nil {
		return nil, err
	}

	if len(customResourceIDsBytes) > 0 {
		if err := json.Unmarshal(customResourceIDsBytes, &o.CustomResourceIDs); err != nil {
			return nil, fmt.Errorf("unmarshal custom_resource_ids: %w", err)
		}
	}
	if o.CustomResourceIDs == nil {
		o.CustomResourceIDs = make([]uuid.UUID, 0)
	}
	if len(policyDraftBytes) > 0 {
		o.PolicyDraft = json.RawMessage(policyDraftBytes)
	}

	return &o, nil
}

func scanOverlayConflict(row scannableRow) (*domain.LibraryOverlayConflict, error) {
	var c domain.LibraryOverlayConflict
	var conflictTypeStr string
	var oldBaseValBytes, newBaseValBytes, customValBytes, resolvedValBytes []byte
	var resolutionActionStr *string

	err := row.Scan(
		&c.ID,
		&c.OverlayID,
		&c.OrganizationID,
		&c.OldBaseReleaseID,
		&c.NewBaseReleaseID,
		&conflictTypeStr,
		&c.Path,
		&oldBaseValBytes,
		&newBaseValBytes,
		&customValBytes,
		&c.Status,
		&resolutionActionStr,
		&resolvedValBytes,
		&c.ResolvedBy,
		&c.ResolvedAt,
		&c.CreatedAt,
	)
	if err != nil {
		return nil, err
	}

	c.ConflictType = domain.RebaseConflictType(conflictTypeStr)
	if resolutionActionStr != nil {
		action := domain.ResolutionAction(*resolutionActionStr)
		c.ResolutionAction = &action
	}

	c.OldBaseValue = unmarshalNullableJSON(oldBaseValBytes)
	c.NewBaseValue = unmarshalNullableJSON(newBaseValBytes)
	c.CustomValue = unmarshalNullableJSON(customValBytes)
	c.ResolvedValue = unmarshalNullableJSON(resolvedValBytes)

	return &c, nil
}

func marshalNullableJSON(v any) ([]byte, error) {
	if v == nil {
		return nil, nil
	}
	return json.Marshal(v)
}

func unmarshalNullableJSON(data []byte) any {
	if len(data) == 0 || string(data) == "null" {
		return nil
	}
	var res any
	if err := json.Unmarshal(data, &res); err != nil {
		return string(data)
	}
	return res
}
