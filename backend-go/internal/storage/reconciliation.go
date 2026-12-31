package storage

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/tiagofur/muebles-backend/internal/domain"
)

// #393 / DT-9: QuoteRevision ↔ DesignRevision reconciliation by FurnitureInstance
// (ADR-0003, digital-thread §§15–16, 25, 26, 28, 30–31).

// CreateQuoteRevisionCommand holds parameters to record an immutable QuoteRevision snapshot.
type CreateQuoteRevisionCommand struct {
	ID             string
	OrganizationID string
	ProjectID      string
	BaseRevisionID string
	RevisionNumber int
	Status         string
	SourceType     string
	Notes          string
	CreatedBy      string
	Items          []CreateQuoteRevisionItemCommand
	// Requote provenance (#394 / DT-10): recorded verbatim when SourceType is
	// "requote" (and tolerated empty otherwise).
	SourceDesignRevisionID string
	// CommercialSnapshot (#642): the immutable commercial truth frozen in this
	// same transaction. The production commands (initial + requote) always
	// attach one; NULL is tolerated ONLY for legacy-style rows (pre-#642
	// fixtures) which then fail closed at publish/read time — never silently
	// recalculated.
	CommercialSnapshot *domain.QuoteCommercialSnapshot
}

// CreateQuoteRevisionItemCommand holds parameters for one physical furniture unit snapshot.
type CreateQuoteRevisionItemCommand struct {
	FurnitureInstanceID string
	// QuoteLineID is transient capture provenance for the immutable commercial
	// snapshot. Physical item persistence remains keyed by FurnitureInstance.
	QuoteLineID           string
	FurnitureDefinitionID string
	DefinitionVersion     *int
	Parameters            map[string]any
	MaterialChoices       map[string]string
	// OptionFinishes is the transient finish choice per option group (#1209),
	// frozen into the commercial snapshot like the option choices.
	OptionFinishes  map[string]string
	LifecycleStatus string
	// PricingContext is transient capture provenance stored in the canonical
	// commercial snapshot, not in quote_revision_items.
	PricingContext *domain.QuoteCommercialPricingContext
	// InnerEdits (#1863): the edits this unit is priced with; frozen in the
	// pricing context.
	InnerEdits *domain.DesignInnerEdits
	// PricedDims (#455) are the measures the snapshot priced this unit with:
	// the parameters keep those of the definition when a preset was sold. Nil
	// for a furniture that takes no measures.
	PricedDims *domain.ItemCustomDims
	// ExtraHardware (#455): its price includes hardware that comes from the
	// design and not from the furniture.
	ExtraHardware bool
}

// CreateQuoteRevision persists an immutable historical commercial revision snapshot and its items.
// It executes atomically within a transaction and acquires a row lock on the parent project
// to serialize revision numbering. Optimistic concurrency is mandatory and fail-closed
// (digital-thread §18): when previous revisions exist, BaseRevisionID must reference the
// exact latest revision; an omitted or stale base returns ErrQuoteRevisionConflict instead
// of creating a new revision.
func (s *PostgresStore) CreateQuoteRevision(ctx context.Context, cmd CreateQuoteRevisionCommand) (*domain.QuoteRevision, error) {
	if !isValidUUID(cmd.ProjectID) {
		return nil, domain.ErrInvalidRevisionID
	}
	if cmd.BaseRevisionID != "" && !isValidUUID(cmd.BaseRevisionID) {
		return nil, domain.ErrInvalidRevisionID
	}
	quoteRevID := strings.TrimSpace(cmd.ID)
	if quoteRevID != "" && !isValidUUID(quoteRevID) {
		return nil, domain.ErrInvalidRevisionID
	}

	tx, owned, err := s.beginOrUseTx(ctx)
	if err != nil {
		return nil, err
	}
	if owned {
		defer tx.Rollback(ctx)
	}
	txCtx := context.WithValue(ctx, transactionContextKey{}, tx)

	// 1. Lock the parent project row to serialize revision generation and check ownership.
	var projectOrgID, projectStatus string
	err = s.db(txCtx).QueryRow(txCtx, `
		SELECT organization_id, status
		FROM projects
		WHERE id = $1
		FOR UPDATE
	`, cmd.ProjectID).Scan(&projectOrgID, &projectStatus)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, domain.ErrDesignNotFound
		}
		return nil, err
	}

	orgID := cmd.OrganizationID
	if orgID == "" {
		orgID = projectOrgID
	}

	// 2. Concurrency-safe revision numbering & optimistic concurrency check.
	var latestRevID string
	var latestRevNum int
	err = s.db(txCtx).QueryRow(txCtx, `
		SELECT id, revision_number
		FROM quote_revisions
		WHERE project_id = $1
		ORDER BY revision_number DESC
		LIMIT 1
	`, cmd.ProjectID).Scan(&latestRevID, &latestRevNum)

	var revNum int
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			// No previous revision exists
			if cmd.BaseRevisionID != "" {
				return nil, fmt.Errorf("%w: base revision specified (%s) but project has no previous quote revisions", domain.ErrQuoteRevisionConflict, cmd.BaseRevisionID)
			}
			if cmd.RevisionNumber <= 0 {
				revNum = 1
			} else {
				revNum = cmd.RevisionNumber
			}
		} else {
			return nil, err
		}
	} else {
		// Previous revision exists: optimistic concurrency is mandatory (fail-closed,
		// digital-thread §18). The caller must base the new revision on the exact
		// latest revision; omitting or staleness is a conflict, never a silent overwrite.
		if cmd.BaseRevisionID == "" {
			return nil, fmt.Errorf("%w: base revision is required when the project already has quote revisions; latest is %s (Q%d)", domain.ErrQuoteRevisionConflict, latestRevID, latestRevNum)
		}
		if cmd.BaseRevisionID != latestRevID {
			return nil, fmt.Errorf("%w: base revision %s is stale; latest is %s (Q%d)", domain.ErrQuoteRevisionConflict, cmd.BaseRevisionID, latestRevID, latestRevNum)
		}
		if cmd.RevisionNumber <= 0 {
			revNum = latestRevNum + 1
		} else {
			if cmd.RevisionNumber <= latestRevNum {
				return nil, fmt.Errorf("%w: requested revision number %d conflicts with latest revision %d", domain.ErrQuoteRevisionConflict, cmd.RevisionNumber, latestRevNum)
			}
			revNum = cmd.RevisionNumber
		}
	}

	status := strings.TrimSpace(cmd.Status)
	if status == "" {
		status = "published"
	}
	sourceType := strings.TrimSpace(cmd.SourceType)
	if sourceType == "" {
		sourceType = "manual"
	}
	sourceDesignRevisionID := strings.TrimSpace(cmd.SourceDesignRevisionID)
	if sourceDesignRevisionID != "" && !isValidUUID(sourceDesignRevisionID) {
		return nil, domain.ErrInvalidRevisionID
	}
	if sourceType == "price_refresh" && cmd.BaseRevisionID == "" {
		// #1662: a price-only requote always re-prices an exact base.
		return nil, fmt.Errorf("%w: price_refresh revisions require baseQuoteRevisionId", domain.ErrInvalidRevisionSnapshot)
	}
	if sourceType == quoteSourceDiscount && (cmd.BaseRevisionID == "" || cmd.CommercialSnapshot == nil || cmd.CommercialSnapshot.Retail == nil) {
		return nil, fmt.Errorf("%w: discount revisions keep the retail prices of an exact base", domain.ErrInvalidRevisionSnapshot)
	}
	if sourceType == "requote" {
		// A requote without exact provenance would break the commercial
		// traceability contract (#394 §36) — fail closed.
		if cmd.BaseRevisionID == "" || sourceDesignRevisionID == "" {
			return nil, fmt.Errorf("%w: requote revisions require baseQuoteRevisionId and sourceDesignRevisionId", domain.ErrInvalidRevisionSnapshot)
		}
	}

	var createdBy *string
	if isValidUUID(cmd.CreatedBy) {
		cb := cmd.CreatedBy
		createdBy = &cb
	}
	var baseRevisionID *string
	if cmd.BaseRevisionID != "" {
		b := cmd.BaseRevisionID
		baseRevisionID = &b
	}
	var sourceDesignRevID *string
	if sourceDesignRevisionID != "" {
		d := sourceDesignRevisionID
		sourceDesignRevID = &d
	}

	write := func(ctx context.Context, snapshot *domain.QuoteCommercialSnapshot) (*domain.QuoteRevision, *domain.QuotePrices, error) {
		return s.writeQuoteRevision(ctx, cmd, quoteRevisionRow{ID: quoteRevID, OrganizationID: orgID, Number: revNum, Status: status, SourceType: sourceType,
			CreatedBy: createdBy, BaseRevisionID: baseRevisionID, SourceDesignRevisionID: sourceDesignRevID, Snapshot: snapshot})
	}
	var rev *domain.QuoteRevision
	if sourceType == quoteSourceDiscount {
		// #455: its prices are the ones of its source, already in the snapshot.
		rev, _, err = write(txCtx, cmd.CommercialSnapshot)
	} else {
		rev, err = s.writeQuoteRevisionAtItsPrices(txCtx, tx, cmd.CommercialSnapshot, write)
	}
	if err != nil {
		return nil, err
	}

	if owned {
		if err := tx.Commit(ctx); err != nil {
			return nil, err
		}
	}

	return rev, nil
}

// quoteRevisionRow is what CreateQuoteRevision resolved for the row it writes.
type quoteRevisionRow struct {
	ID, OrganizationID                                string
	Number                                            int
	Status, SourceType                                string
	CreatedBy, BaseRevisionID, SourceDesignRevisionID *string
	Snapshot                                          *domain.QuoteCommercialSnapshot
}

// writeQuoteRevision writes the revision with its units, the version of the
// catalog and the prices it was made with.
func (s *PostgresStore) writeQuoteRevision(ctx context.Context, cmd CreateQuoteRevisionCommand, row quoteRevisionRow) (*domain.QuoteRevision, *domain.QuotePrices, error) {
	var rev domain.QuoteRevision
	var insertQuery string
	var args []any
	snapshotJSON, err := marshalQuoteCommercialSnapshot(row.Snapshot)
	if err != nil {
		return nil, nil, err
	}
	if row.ID != "" {
		insertQuery = `
			INSERT INTO quote_revisions (
				id, organization_id, project_id, revision_number,
				status, source_type, notes, created_by,
				base_quote_revision_id, source_design_revision_id, commercial_snapshot
			)
			VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
			RETURNING id, organization_id, project_id, revision_number, status, source_type, COALESCE(notes, ''),
				COALESCE(base_quote_revision_id::text, ''), COALESCE(source_design_revision_id::text, ''),
				published_at, accepted_at
		`
		args = []any{row.ID, row.OrganizationID, cmd.ProjectID, row.Number, row.Status, row.SourceType, cmd.Notes, row.CreatedBy, row.BaseRevisionID, row.SourceDesignRevisionID, snapshotJSON}
	} else {
		insertQuery = `
			INSERT INTO quote_revisions (
				organization_id, project_id, revision_number,
				status, source_type, notes, created_by,
				base_quote_revision_id, source_design_revision_id, commercial_snapshot
			)
			VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
			RETURNING id, organization_id, project_id, revision_number, status, source_type, COALESCE(notes, ''),
				COALESCE(base_quote_revision_id::text, ''), COALESCE(source_design_revision_id::text, ''),
				published_at, accepted_at
		`
		args = []any{row.OrganizationID, cmd.ProjectID, row.Number, row.Status, row.SourceType, cmd.Notes, row.CreatedBy, row.BaseRevisionID, row.SourceDesignRevisionID, snapshotJSON}
	}

	err = s.db(ctx).QueryRow(ctx, insertQuery, args...).Scan(
		&rev.ID,
		&rev.OrganizationID,
		&rev.ProjectID,
		&rev.RevisionNumber,
		&rev.Status,
		&rev.SourceType,
		&rev.Notes,
		&rev.BaseQuoteRevisionID,
		&rev.SourceDesignRevisionID,
		&rev.PublishedAt,
		&rev.AcceptedAt,
	)
	if err != nil {
		return nil, nil, err
	}
	rev.CommercialSnapshot = row.Snapshot
	if row.SourceType == quoteSourceDiscount {
		return &rev, nil, s.copyQuoteRevisionUnits(ctx, rev)
	}

	for _, item := range cmd.Items {
		if !isValidUUID(item.FurnitureInstanceID) {
			return nil, nil, domain.ErrInvalidRevisionID
		}
		var defID *string
		if isValidUUID(item.FurnitureDefinitionID) {
			d := item.FurnitureDefinitionID
			defID = &d
		}
		paramsJSON := []byte("{}")
		if item.Parameters != nil {
			p, err := json.Marshal(item.Parameters)
			if err != nil {
				return nil, nil, err
			}
			paramsJSON = p
		}
		matJSON := []byte("{}")
		if item.MaterialChoices != nil {
			m, err := json.Marshal(item.MaterialChoices)
			if err != nil {
				return nil, nil, err
			}
			matJSON = m
		}
		lifecycle := strings.TrimSpace(item.LifecycleStatus)
		if lifecycle == "" {
			lifecycle = "active"
		}

		_, err = s.db(ctx).Exec(ctx, `
			INSERT INTO quote_revision_items (
				organization_id, project_id, quote_revision_id,
				furniture_instance_id, furniture_definition_id,
				definition_version, parameters, material_choices, lifecycle_status
			)
			VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
		`, row.OrganizationID, cmd.ProjectID, rev.ID, item.FurnitureInstanceID, defID, item.DefinitionVersion, paramsJSON, matJSON, lifecycle)
		if err != nil {
			return nil, nil, err
		}
	}

	catalog, err := s.pinQuoteRevisionCatalog(ctx, rev, cmd.Items)
	if err != nil {
		return nil, nil, err
	}
	prices, err := s.pinQuoteRevisionPrices(ctx, rev, catalog, cmd.Items)
	if err != nil {
		return nil, nil, err
	}
	return &rev, prices, nil
}

// marshalQuoteCommercialSnapshot serializes the frozen commercial payload for
// persistence. NULL (not the string "null") when absent, so legacy-style rows
// stay honestly snapshot-less.
func marshalQuoteCommercialSnapshot(snapshot *domain.QuoteCommercialSnapshot) (any, error) {
	if snapshot == nil {
		return nil, nil
	}
	if err := domain.ValidateQuoteCommercialSnapshot(snapshot); err != nil {
		return nil, err
	}
	payload, err := json.Marshal(snapshot)
	if err != nil {
		return nil, err
	}
	return payload, nil
}

// UpdateQuoteRevisionStatusCommand holds parameters for a legitimate metadata/status transition of a QuoteRevision.
type UpdateQuoteRevisionStatusCommand struct {
	QuoteRevisionID string
	Status          string
	// ValidityDays (#1648, draft → published only): valid_until is frozen to
	// CURRENT_DATE + ValidityDays in the same statement. 0 leaves it NULL.
	ValidityDays int
	// TimeZone (#1648): the factory zone whose calendar day anchors
	// valid_until. Empty = the default workshop zone.
	TimeZone string
}

// UpdateQuoteRevisionStatus transitions the status of a QuoteRevision.
// Historical snapshot fields (project, revision number, items, source_type, created_at)
// and notes of published/accepted/superseded revisions cannot be mutated.
func (s *PostgresStore) UpdateQuoteRevisionStatus(ctx context.Context, cmd UpdateQuoteRevisionStatusCommand) (*domain.QuoteRevision, error) {
	if !isValidUUID(cmd.QuoteRevisionID) {
		return nil, domain.ErrInvalidRevisionID
	}
	targetStatus := strings.TrimSpace(cmd.Status)
	switch targetStatus {
	case "draft", "published", "accepted", "superseded":
	default:
		return nil, fmt.Errorf("%w: invalid target status %s", domain.ErrInvalidRevisionSnapshot, targetStatus)
	}

	tx, owned, err := s.beginOrUseTx(ctx)
	if err != nil {
		return nil, err
	}
	if owned {
		defer tx.Rollback(ctx)
	}
	txCtx := context.WithValue(ctx, transactionContextKey{}, tx)

	var rev domain.QuoteRevision
	var commercialSnapshot []byte
	err = s.db(txCtx).QueryRow(txCtx, `
		SELECT id, organization_id, project_id, revision_number, status, source_type, COALESCE(notes, ''),
			COALESCE(base_quote_revision_id::text, ''), COALESCE(source_design_revision_id::text, ''),
			COALESCE(commercial_snapshot, 'null'::jsonb)
		FROM quote_revisions
		WHERE id = $1
		FOR UPDATE
	`, cmd.QuoteRevisionID).Scan(
		&rev.ID,
		&rev.OrganizationID,
		&rev.ProjectID,
		&rev.RevisionNumber,
		&rev.Status,
		&rev.SourceType,
		&rev.Notes,
		&rev.BaseQuoteRevisionID,
		&rev.SourceDesignRevisionID,
		&commercialSnapshot,
	)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, domain.ErrQuoteRevisionNotFound
		}
		return nil, err
	}
	if _, err := parseQuoteCommercialSnapshot(commercialSnapshot); err != nil {
		return nil, err
	}

	// Validate status transition rules server-side before execution.
	// Canonical commercial lifecycle (mirrors the protect_quote_revision_immutability
	// DB trigger): draft → published → accepted|superseded → superseded → terminal.
	// No other transition is allowed, including same-status no-ops.
	transitionErr := func(allowed string) error {
		return fmt.Errorf("%w: %s quote_revision can only transition to %s, not %s", domain.ErrQuoteRevisionConflict, rev.Status, allowed, targetStatus)
	}
	if rev.Status == targetStatus {
		return nil, fmt.Errorf("%w: quote_revision status %s cannot transition to itself", domain.ErrQuoteRevisionConflict, rev.Status)
	}
	switch rev.Status {
	case "draft":
		if targetStatus != "published" {
			return nil, transitionErr("published")
		}
		// #642 fail-closed: publishing requires the frozen commercial truth.
		// A legacy draft without a snapshot must re-quote, never publish
		// unpriced history (DB trigger is the durable backstop).
		if len(commercialSnapshot) == 0 || string(commercialSnapshot) == "null" {
			return nil, domain.ErrQuoteCommercialSnapshotMissing
		}
	case "published":
		if targetStatus != "accepted" && targetStatus != "superseded" {
			return nil, transitionErr("accepted or superseded")
		}
	case "accepted":
		if targetStatus != "superseded" {
			return nil, transitionErr("superseded")
		}
	case "superseded":
		return nil, transitionErr("nothing (terminal)")
	default:
		return nil, fmt.Errorf("%w: unknown current status %s", domain.ErrInvalidRevisionSnapshot, rev.Status)
	}

	if targetStatus == "accepted" {
		// Enforce single-accepted invariant: supersede any previously accepted revision for this project.
		_, err = s.db(txCtx).Exec(txCtx, `
			UPDATE quote_revisions
			SET status = 'superseded'
			WHERE project_id = $1 AND id != $2 AND status = 'accepted'
		`, rev.ProjectID, rev.ID)
		if err != nil {
			return nil, err
		}
	}

	// #642: real lifecycle timestamps — set exactly once by the transition
	// that owns them; the DB trigger rejects any other change.
	err = s.db(txCtx).QueryRow(txCtx, `
		UPDATE quote_revisions
		SET status = $2,
			published_at = CASE WHEN $2 = 'published' THEN NOW() ELSE published_at END,
			accepted_at = CASE WHEN $2 = 'accepted' THEN NOW() ELSE accepted_at END,
			valid_until = CASE WHEN $2 = 'published' AND $3::int > 0
				THEN (NOW() AT TIME ZONE $4::text)::date + $3::int ELSE valid_until END
		WHERE id = $1
		RETURNING id, organization_id, project_id, revision_number, status, source_type, COALESCE(notes, ''),
			COALESCE(base_quote_revision_id::text, ''), COALESCE(source_design_revision_id::text, ''),
			published_at, accepted_at, to_char(valid_until, 'YYYY-MM-DD')
	`, cmd.QuoteRevisionID, targetStatus, cmd.ValidityDays, nonEmptyOrDefault(cmd.TimeZone, domain.DefaultWorkshopTimeZone)).Scan(
		&rev.ID,
		&rev.OrganizationID,
		&rev.ProjectID,
		&rev.RevisionNumber,
		&rev.Status,
		&rev.SourceType,
		&rev.Notes,
		&rev.BaseQuoteRevisionID,
		&rev.SourceDesignRevisionID,
		&rev.PublishedAt,
		&rev.AcceptedAt,
		&rev.ValidUntil,
	)
	if err != nil {
		return nil, err
	}

	if owned {
		if err := tx.Commit(ctx); err != nil {
			return nil, err
		}
	}

	return &rev, nil
}

// reconciliationInputs carries the exact loaded revision snapshots plus the
// metadata the readers need. Loaded fail-closed: corrupt JSON snapshots are
// rejected instead of guessed.
type reconciliationInputs struct {
	ProjectID        string
	OrganizationID   string
	QuoteRevisionID  string
	DesignRevisionID string
	QuoteStatus      string
	DesignStatus     string
	Quote            domain.QuoteRevisionSnapshot
	Design           domain.DesignRevisionSnapshot
}

// loadReconciliationInputs loads and validates the exact QuoteRevision and
// DesignRevision snapshots for a project under tenant RLS. Both revisions
// must belong to projectID. Read-only.
func (s *PostgresStore) loadReconciliationInputs(ctx context.Context, projectID, quoteRevisionID, designRevisionID string) (*reconciliationInputs, error) {
	// 1. Verify project exists and is accessible under tenant RLS.
	var projectOrgID string
	err := s.db(ctx).QueryRow(ctx, `
		SELECT organization_id FROM projects WHERE id = $1
	`, projectID).Scan(&projectOrgID)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, domain.ErrDesignNotFound
		}
		return nil, err
	}

	// 2. Load DesignRevision and verify same-project invariant.
	var drProjectID, drStatus string
	err = s.db(ctx).QueryRow(ctx, `
		SELECT project_id, status FROM design_revisions WHERE id = $1
	`, designRevisionID).Scan(&drProjectID, &drStatus)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, domain.ErrDesignRevisionNotFound
		}
		return nil, err
	}
	if drProjectID != projectID {
		return nil, domain.ErrCrossProjectReconciliation
	}

	// 3. Load QuoteRevision and verify same-project invariant.
	var qrProjectID, qrStatus string
	var qrCommercialSnapshot []byte
	err = s.db(ctx).QueryRow(ctx, `
		SELECT project_id, status, commercial_snapshot FROM quote_revisions WHERE id = $1
	`, quoteRevisionID).Scan(&qrProjectID, &qrStatus, &qrCommercialSnapshot)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, domain.ErrQuoteRevisionNotFound
		}
		return nil, err
	}
	if qrProjectID != projectID {
		return nil, domain.ErrCrossProjectReconciliation
	}
	commercialSnapshot, err := parseQuoteCommercialSnapshot(qrCommercialSnapshot)
	if err != nil && !errors.Is(err, domain.ErrQuoteCommercialSnapshotMissing) {
		return nil, err
	}

	// 4. Load Commercial Items Snapshot from quote_revision_items
	// Historical commercial snapshot is immutable and scoped strictly to this QuoteRevision.
	commercialRows, err := s.db(ctx).Query(ctx, `
		SELECT
			furniture_instance_id,
			COALESCE(furniture_definition_id::text, ''),
			definition_version,
			parameters,
			material_choices,
			lifecycle_status
		FROM quote_revision_items
		WHERE quote_revision_id = $1
		ORDER BY furniture_instance_id
	`, quoteRevisionID)
	if err != nil {
		return nil, err
	}
	defer commercialRows.Close()

	commercialItems := []domain.CommercialItemSnapshot{}
	for commercialRows.Next() {
		var fiID, defID, lifecycle string
		var defVersion *int
		var paramsJSON, matJSON []byte
		if err := commercialRows.Scan(&fiID, &defID, &defVersion, &paramsJSON, &matJSON, &lifecycle); err != nil {
			return nil, err
		}

		params := make(map[string]any)
		if len(paramsJSON) > 0 && string(paramsJSON) != "null" {
			if err := json.Unmarshal(paramsJSON, &params); err != nil {
				return nil, domain.ErrInvalidRevisionSnapshot
			}
		}

		matChoices := make(map[string]string)
		if len(matJSON) > 0 && string(matJSON) != "null" {
			if err := json.Unmarshal(matJSON, &matChoices); err != nil {
				return nil, domain.ErrInvalidRevisionSnapshot
			}
		}

		commercialItems = append(commercialItems, domain.CommercialItemSnapshot{
			FurnitureInstanceID:   fiID,
			FurnitureDefinitionID: defID,
			DefinitionVersion:     defVersion,
			Parameters:            params,
			MaterialChoices:       matChoices,
			LifecycleStatus:       lifecycle,
		})
	}
	if err := commercialRows.Err(); err != nil {
		return nil, err
	}
	// #1834 M8: the finish per option group is frozen only in the commercial
	// snapshot (quote_revision_items has no column for it). Without it a
	// finish change on the design never surfaced as a pending requote.
	if commercialSnapshot != nil {
		finishesByUnit := make(map[string]map[string]string, len(commercialSnapshot.Units))
		for _, unit := range commercialSnapshot.Units {
			for _, option := range unit.Options {
				if option.FinishID == "" {
					continue
				}
				if finishesByUnit[unit.FurnitureInstanceID] == nil {
					finishesByUnit[unit.FurnitureInstanceID] = map[string]string{}
				}
				finishesByUnit[unit.FurnitureInstanceID][option.GroupCode] = option.FinishID
			}
		}
		editsByUnit := frozenInnerEdits(commercialSnapshot)
		for i := range commercialItems {
			commercialItems[i].OptionFinishes = finishesByUnit[commercialItems[i].FurnitureInstanceID]
			commercialItems[i].InnerEdits = editsByUnit[commercialItems[i].FurnitureInstanceID]
		}
	}

	// 5. Load DesignRevision items
	designItems := []domain.DesignRevisionItem{}
	dRows, err := s.db(ctx).Query(ctx, `
		SELECT
			id,
			project_id,
			design_revision_id,
			furniture_instance_id,
			COALESCE(furniture_definition_id::text, ''),
			definition_version,
			parameters,
			material_choices,
			option_finishes,
			transform,
			COALESCE(room_id, ''),
			inner_edits
		FROM design_revision_items
		WHERE design_revision_id = $1
		ORDER BY furniture_instance_id
	`, designRevisionID)
	if err != nil {
		return nil, err
	}
	defer dRows.Close()

	for dRows.Next() {
		var item domain.DesignRevisionItem
		var paramsJSON, matJSON, finishesJSON, transformJSON, innerEditsJSON []byte
		var defVersion *int
		if err := dRows.Scan(
			&item.ID,
			&item.ProjectID,
			&item.DesignRevisionID,
			&item.FurnitureInstanceID,
			&item.FurnitureDefinitionID,
			&defVersion,
			&paramsJSON,
			&matJSON,
			&finishesJSON,
			&transformJSON,
			&item.RoomID,
			&innerEditsJSON,
		); err != nil {
			return nil, err
		}
		if item.InnerEdits, err = decodeInnerEdits(innerEditsJSON); err != nil {
			return nil, domain.ErrInvalidRevisionSnapshot
		}
		item.DefinitionVersion = defVersion
		item.Parameters = make(map[string]any)
		if len(paramsJSON) > 0 && string(paramsJSON) != "null" {
			if err := json.Unmarshal(paramsJSON, &item.Parameters); err != nil {
				return nil, domain.ErrInvalidRevisionSnapshot
			}
		}
		item.MaterialChoices = make(map[string]string)
		if len(matJSON) > 0 && string(matJSON) != "null" {
			if err := json.Unmarshal(matJSON, &item.MaterialChoices); err != nil {
				return nil, domain.ErrInvalidRevisionSnapshot
			}
		}
		if len(finishesJSON) > 0 && string(finishesJSON) != "null" {
			if err := json.Unmarshal(finishesJSON, &item.OptionFinishes); err != nil {
				return nil, domain.ErrInvalidRevisionSnapshot
			}
		}
		if len(transformJSON) > 0 && string(transformJSON) != "null" {
			var tf domain.Transform3D
			if err := json.Unmarshal(transformJSON, &tf); err != nil {
				return nil, domain.ErrInvalidRevisionSnapshot
			}
			item.Transform = &tf
		}
		designItems = append(designItems, item)
	}
	if err := dRows.Err(); err != nil {
		return nil, err
	}
	dRows.Close()
	designEffects, err := s.resolveInnerEditEffects(ctx, commercialItems, designItems)
	if err != nil {
		return nil, err
	}

	openingDifferences, err := s.openingDifferences(ctx, projectID, commercialSnapshot, designItems)
	if err != nil {
		return nil, err
	}

	return &reconciliationInputs{
		ProjectID:        projectID,
		OrganizationID:   projectOrgID,
		QuoteRevisionID:  quoteRevisionID,
		DesignRevisionID: designRevisionID,
		QuoteStatus:      qrStatus,
		DesignStatus:     drStatus,
		Quote: domain.QuoteRevisionSnapshot{
			ProjectID:          projectID,
			QuoteRevisionID:    quoteRevisionID,
			Items:              commercialItems,
			CommercialSnapshot: commercialSnapshot,
		},
		Design: domain.DesignRevisionSnapshot{
			ProjectID:          projectID,
			DesignRevisionID:   designRevisionID,
			Items:              designItems,
			InnerEffects:       designEffects,
			OpeningDifferences: openingDifferences,
		},
	}, nil
}

// ReconcileProject performs a pure deterministic comparison between an exact
// QuoteRevision and an exact DesignRevision for the specified project.
// Both sides must belong to projectID and to the caller's tenant scope.
// It is strictly READ-ONLY: neither quote nor design records are mutated.
func (s *PostgresStore) ReconcileProject(ctx context.Context, projectID, quoteRevisionID, designRevisionID string) (*domain.ReconciliationResult, error) {
	if !isValidUUID(projectID) || !isValidUUID(quoteRevisionID) || !isValidUUID(designRevisionID) {
		return nil, domain.ErrInvalidRevisionID
	}

	inputs, err := s.loadReconciliationInputs(ctx, projectID, quoteRevisionID, designRevisionID)
	if err != nil {
		return nil, err
	}

	// 6. Run pure domain reconciliation
	return domain.Reconcile(inputs.Quote, inputs.Design)
}
