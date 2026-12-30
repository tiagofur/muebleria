package storage

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"

	"github.com/jackc/pgx/v5"

	"github.com/tiagofur/muebles-backend/internal/domain"
)

// #385 / DT-1: FurnitureInstance persistence (ADR-0003). One identity per
// intended physical unit, owned by exactly one Project. Creation/removal are
// business mutations: the durable security-audit event joins the same tenant
// transaction as the row change (#461 convention).

var (
	// ErrFurnitureInstanceNotFound is returned when an identity is invisible
	// under the caller's tenant scope — a foreign-org or foreign-project row
	// is indistinguishable from a missing one.
	ErrFurnitureInstanceNotFound = errors.New("furniture instance not found")
	// ErrFurnitureDefinitionNotFound rejects a create whose catalog definition
	// is invisible under the caller's organization.
	ErrFurnitureDefinitionNotFound = errors.New("furniture definition not found")
)

// CreateFurnitureInstanceCommand creates one project-owned identity. The ID is
// allocated by the database; nothing in the command can influence it, so two
// identical commands produce two distinct instances (I2) and retry safety is
// provided by the HTTP idempotency layer, not by payload hashing.
type CreateFurnitureInstanceCommand struct {
	ProjectID string
	// FurnitureDefinitionID is optional catalog provenance. Empty keeps the
	// instance definition-less (valid before any catalog binding exists).
	FurnitureDefinitionID string
	// Origin is server-authoritative provenance; callers pick the enum value
	// that matches the flow they implement ('manual' for the project API).
	Origin domain.FurnitureInstanceOrigin
	// OriginFurnitureInstanceID is required for origin='duplicate' and must
	// reference an instance of the SAME project (cross-project linking is
	// rejected server-side).
	OriginFurnitureInstanceID string
	ActorUserID               string
	IP                        string
	RequestID                 string
}

// DuplicateFurnitureInstanceCommand copies an existing project furniture instance (#391 / DT-7).
// The new identity is allocated by the database with origin='duplicate' and
// origin_furniture_instance_id referencing the source instance within the SAME project.
// The new instance inherits the source's furniture_definition_id.
type DuplicateFurnitureInstanceCommand struct {
	ProjectID                 string
	SourceFurnitureInstanceID string
	ActorUserID               string
	IP                        string
	RequestID                 string
}

// RemoveFurnitureInstanceCommand marks one identity removed (lifecycle
// active → removed, terminal). Optimistic concurrency via ExpectedVersion.
type RemoveFurnitureInstanceCommand struct {
	FurnitureInstanceID string
	ExpectedVersion     int64
	ActorUserID         string
	IP                  string
	RequestID           string
}

const furnitureInstanceColumns = `
	id, project_id, organization_id,
	COALESCE(furniture_definition_id::text, ''),
	origin, COALESCE(origin_furniture_instance_id::text, ''),
	lifecycle_status, version, created_at, updated_at`

func scanFurnitureInstance(row pgx.Row) (*domain.FurnitureInstance, error) {
	var instance domain.FurnitureInstance
	if err := row.Scan(
		&instance.ID, &instance.ProjectID, &instance.OrganizationID,
		&instance.FurnitureDefinitionID, &instance.Origin,
		&instance.OriginFurnitureInstanceID, &instance.LifecycleStatus,
		&instance.Version, &instance.CreatedAt, &instance.UpdatedAt,
	); err != nil {
		return nil, err
	}
	return &instance, nil
}

// CreateFurnitureInstance validates project/definition/provenance visibility
// under the caller's tenant scope and inserts the identity. The insert itself
// is additionally guarded by the furniture_instances RLS policy
// (app_shared_child_matches_project): even a repository query that forgot the
// tenant filter could not attach an instance outside the project's owning
// organization.
func (s *PostgresStore) CreateFurnitureInstance(ctx context.Context, cmd CreateFurnitureInstanceCommand) (*domain.FurnitureInstance, error) {
	if !domain.IsValidFurnitureInstanceOrigin(cmd.Origin) {
		return nil, domain.ErrInvalidFurnitureInstanceCommand
	}
	if !isValidUUID(cmd.ProjectID) {
		return nil, ErrFurnitureInstanceNotFound
	}
	if cmd.Origin == domain.FurnitureInstanceOriginDuplicate && !isValidUUID(cmd.OriginFurnitureInstanceID) {
		return nil, domain.ErrInvalidFurnitureInstanceCommand
	}
	if cmd.Origin != domain.FurnitureInstanceOriginDuplicate && cmd.OriginFurnitureInstanceID != "" {
		return nil, domain.ErrInvalidFurnitureInstanceCommand
	}
	if transactionFromContext(ctx) == nil {
		var created *domain.FurnitureInstance
		actor, _ := TenantActorFromCtx(ctx)
		if actor.OrganizationID == "" {
			actor.OrganizationID = OrgFromCtx(ctx)
		}
		actor.UserID = nonEmptyOrDefault(actor.UserID, cmd.ActorUserID)
		err := s.WithinTenantTx(ctx, actor, func(txCtx context.Context) error {
			var txErr error
			created, txErr = s.CreateFurnitureInstance(txCtx, cmd)
			return txErr
		})
		return created, err
	}

	var projectOrganizationID string
	err := s.db(ctx).QueryRow(ctx, `
		SELECT organization_id FROM projects
		WHERE id = $1
		  AND (organization_id = $2 OR sales_organization_id = $2 OR manufacturing_organization_id = $2)`,
		cmd.ProjectID, OrgFromCtx(ctx),
	).Scan(&projectOrganizationID)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrFurnitureInstanceNotFound
	}
	if err != nil {
		return nil, err
	}
	if projectOrganizationID != OrgFromCtx(ctx) {
		// The project is visible (shared read) but owned by another
		// organization: furniture identity creation stays with the owner.
		return nil, domain.ErrFurnitureInstanceProjectNotWritable
	}

	if cmd.FurnitureDefinitionID != "" {
		var visible bool
		if err := s.db(ctx).QueryRow(ctx,
			`SELECT EXISTS (SELECT 1 FROM modules WHERE id = $1)`, cmd.FurnitureDefinitionID,
		).Scan(&visible); err != nil {
			return nil, err
		}
		if !visible {
			return nil, ErrFurnitureDefinitionNotFound
		}
	}
	if cmd.OriginFurnitureInstanceID != "" {
		// Provenance must stay inside the same project: cross-project linking
		// is rejected server-side (I1).
		var visible bool
		if err := s.db(ctx).QueryRow(ctx,
			`SELECT EXISTS (SELECT 1 FROM furniture_instances WHERE id = $1 AND project_id = $2)`,
			cmd.OriginFurnitureInstanceID, cmd.ProjectID,
		).Scan(&visible); err != nil {
			return nil, err
		}
		if !visible {
			return nil, ErrFurnitureInstanceNotFound
		}
	}

	instance, err := scanFurnitureInstance(s.db(ctx).QueryRow(ctx, `
		INSERT INTO furniture_instances (
			organization_id, project_id, furniture_definition_id,
			origin, origin_furniture_instance_id
		)
		VALUES ($1, $2, NULLIF($3, '')::uuid, $4, NULLIF($5, '')::uuid)
		RETURNING `+furnitureInstanceColumns,
		projectOrganizationID, cmd.ProjectID, cmd.FurnitureDefinitionID,
		cmd.Origin, cmd.OriginFurnitureInstanceID))
	if err != nil {
		return nil, err
	}
	details := map[string]interface{}{
		"furniture_instance_id": instance.ID,
		"project_id":            instance.ProjectID,
		"origin":                string(instance.Origin),
		"version":               instance.Version,
	}
	if instance.OriginFurnitureInstanceID != "" {
		details["origin_furniture_instance_id"] = instance.OriginFurnitureInstanceID
	}
	if err := s.InsertSecurityAuditEvent(ctx, SecurityAuditEvent{
		EventType:      "furniture_instance_created",
		ActorUserID:    nonEmptyOrDefault(cmd.ActorUserID, tenantActorUserID(ctx)),
		OrganizationID: projectOrganizationID,
		IP:             cmd.IP,
		RequestID:      cmd.RequestID,
		Details:        details,
	}); err != nil {
		return nil, err
	}
	return instance, nil
}

// DuplicateFurnitureInstance copies one project-owned identity (#391 / DT-7).
// The source instance must exist within the same project and must not be in a
// terminal lifecycle status. The new instance inherits the source's catalog definition
// provenance and records origin='duplicate' with origin_furniture_instance_id.
func (s *PostgresStore) DuplicateFurnitureInstance(ctx context.Context, cmd DuplicateFurnitureInstanceCommand) (*domain.FurnitureInstance, error) {
	if !isValidUUID(cmd.ProjectID) || !isValidUUID(cmd.SourceFurnitureInstanceID) {
		return nil, ErrFurnitureInstanceNotFound
	}
	if transactionFromContext(ctx) == nil {
		var duplicated *domain.FurnitureInstance
		actor, _ := TenantActorFromCtx(ctx)
		if actor.OrganizationID == "" {
			actor.OrganizationID = OrgFromCtx(ctx)
		}
		actor.UserID = nonEmptyOrDefault(actor.UserID, cmd.ActorUserID)
		err := s.WithinTenantTx(ctx, actor, func(txCtx context.Context) error {
			var txErr error
			duplicated, txErr = s.DuplicateFurnitureInstance(txCtx, cmd)
			return txErr
		})
		return duplicated, err
	}

	source, err := s.GetFurnitureInstanceByID(ctx, cmd.SourceFurnitureInstanceID)
	if err != nil {
		return nil, err
	}
	if source == nil || source.ProjectID != cmd.ProjectID {
		return nil, ErrFurnitureInstanceNotFound
	}
	if domain.FurnitureInstanceLifecycleTerminal(source.LifecycleStatus) {
		return nil, domain.ErrFurnitureInstanceLifecycleConflict
	}

	return s.CreateFurnitureInstance(ctx, CreateFurnitureInstanceCommand{
		ProjectID:                 cmd.ProjectID,
		FurnitureDefinitionID:     source.FurnitureDefinitionID,
		Origin:                    domain.FurnitureInstanceOriginDuplicate,
		OriginFurnitureInstanceID: source.ID,
		ActorUserID:               cmd.ActorUserID,
		IP:                        cmd.IP,
		RequestID:                 cmd.RequestID,
	})
}

// furnitureInstanceProjectScopeFmt mirrors the furniture_instances RLS read
// policy in plain SQL (caller's organization must be explicitly named by the
// project) so the repository stays tenant-safe even on connections where RLS
// is not the enforcement layer (tests, admin tooling). The %s placeholder is
// the org bind parameter number of the calling statement.
const furnitureInstanceProjectScopeFmt = `
	AND EXISTS (
		SELECT 1 FROM projects p
		WHERE p.id = furniture_instances.project_id
		  AND (p.organization_id = %[1]s OR p.sales_organization_id = %[1]s OR p.manufacturing_organization_id = %[1]s)
	)`

// GetFurnitureInstanceByID returns the identity when visible under the
// caller's tenant scope, or (nil, nil) when it does not exist there.
func (s *PostgresStore) GetFurnitureInstanceByID(ctx context.Context, id string) (*domain.FurnitureInstance, error) {
	if id == "" {
		return nil, nil
	}
	instance, err := scanFurnitureInstance(s.db(ctx).QueryRow(ctx,
		`SELECT `+furnitureInstanceColumns+`
		FROM furniture_instances WHERE id = $1`+fmt.Sprintf(furnitureInstanceProjectScopeFmt, "$2"),
		id, OrgFromCtx(ctx)))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return instance, nil
}

// ListFurnitureInstancesByProject lists every identity of one project visible
// under the caller's tenant scope, in stable creation order. IncludeTerminal
// keeps removed/cancelled rows so callers can render history; pass false for
// the active-only view.
func (s *PostgresStore) ListFurnitureInstancesByProject(ctx context.Context, projectID string, includeTerminal bool) ([]domain.FurnitureInstance, error) {
	filter := `AND lifecycle_status = 'active'`
	if includeTerminal {
		filter = ``
	}
	rows, err := s.db(ctx).Query(ctx, `
		SELECT `+furnitureInstanceColumns+`
		FROM furniture_instances
		WHERE project_id = $1 `+filter+fmt.Sprintf(furnitureInstanceProjectScopeFmt, "$2")+`
		ORDER BY created_at, id`, projectID, OrgFromCtx(ctx))
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	instances := []domain.FurnitureInstance{}
	for rows.Next() {
		var instance domain.FurnitureInstance
		if err := rows.Scan(
			&instance.ID, &instance.ProjectID, &instance.OrganizationID,
			&instance.FurnitureDefinitionID, &instance.Origin,
			&instance.OriginFurnitureInstanceID, &instance.LifecycleStatus,
			&instance.Version, &instance.CreatedAt, &instance.UpdatedAt,
		); err != nil {
			return nil, err
		}
		instances = append(instances, instance)
	}
	return instances, rows.Err()
}

// FurnitureInstanceSummary pairs one FurnitureInstance identity with the
// server-computed presentation data authoring clients list (#389 / DT-5).
// Display fields are derived from the catalog module and the current quote
// line link; they are presentation-only and never part of identity.
type FurnitureInstanceSummary struct {
	Instance domain.FurnitureInstance
	// DisplayName is the catalog module label (modules.name), empty when the
	// instance has no catalog provenance.
	DisplayName string
	// DisplayDims are the quoted dimensions when the unit is currently linked
	// to a quote line (its own, else its chosen measure), else the module's
	// default dimensions. nil when neither source knows any dimension.
	DisplayDims *domain.ItemCustomDims
	// DisplayMaterialChoices are the frozen quoted catalog choices (option
	// group code -> entity id) of the unit inside the commercial snapshot of
	// the project's authority quote revision — the exact immutable Q/R truth
	// React renders as "Q# · Solo lectura" (#821). Legacy projects without a
	// snapshot fall back to the live current-link option_choices (#620).
	// nil when neither source carries an option choice. The historical field
	// name also includes hardware and edge-band groups.
	DisplayMaterialChoices map[string]string
}

// ListFurnitureInstanceSummariesByProject lists the project's identities with
// their presentation summary in one consistent snapshot. The size of the quote
// line (its own or the chosen catalog measure, #1963) wins over module defaults
// because it is the commercial truth the physical unit was materialized from
// (#386); the module defaults are the
// fallback for definition-less or unlinked units. Material choices seed from
// the frozen authority-revision snapshot (#821) with the live current-link
// choices as the legacy fallback (#620).
func (s *PostgresStore) ListFurnitureInstanceSummariesByProject(ctx context.Context, projectID string, includeTerminal bool) ([]FurnitureInstanceSummary, error) {
	filter := `AND lifecycle_status = 'active'`
	if includeTerminal {
		filter = ``
	}
	// Inner select mirrors furnitureInstanceColumns but aliases each output so
	// the outer join can address fi.furniture_definition_id; the inner table
	// stays unaliased so furnitureInstanceProjectScopeFmt keeps resolving.
	//
	// #821: the option choices seed is the FROZEN commercial truth. The
	// authority revision mirrors React's selectCommercialQuoteRevision (the
	// accepted revision wins; otherwise the highest revision number), and its
	// per-unit snapshot options override the mutable current-link choices so
	// SketchUp can never silently render a commercial state Q# no longer
	// holds. A unit PRESENT in the snapshot with zero options is a frozen
	// EMPTY authority (no live fallback — R2); only units genuinely absent
	// from the snapshot keep the #620 live fallback.
	rows, err := s.db(ctx).Query(ctx, `
		WITH authority_revision AS (
			SELECT commercial_snapshot
			FROM quote_revisions
			WHERE project_id = $1
			ORDER BY (status = 'accepted') DESC, revision_number DESC NULLS LAST, created_at DESC
			LIMIT 1
		),
		snapshot_options AS (
			SELECT unit->>'furnitureInstanceId' AS furniture_instance_id,
			       (SELECT jsonb_object_agg(option->>'groupCode', option->>'choiceId')
			        FROM jsonb_array_elements(CASE WHEN jsonb_typeof(unit->'options') = 'array'
			                                      THEN unit->'options' ELSE '[]'::jsonb END) AS option
			        WHERE NULLIF(option->>'groupCode', '') IS NOT NULL
			          AND NULLIF(option->>'choiceId', '') IS NOT NULL) AS option_choices
			FROM authority_revision ar,
			     jsonb_array_elements(CASE WHEN jsonb_typeof(ar.commercial_snapshot->'units') = 'array'
			                               THEN ar.commercial_snapshot->'units' ELSE '[]'::jsonb END) AS unit
			WHERE ar.commercial_snapshot IS NOT NULL
			  AND unit->>'furnitureInstanceId' IS NOT NULL
		)
		SELECT fi.*,
			COALESCE(m.name, ''),
			quoted.width_mm, quoted.height_mm, quoted.depth_mm,
			quoted.option_choices,
			m.width_mm, m.height_mm, m.depth_mm
		FROM (
			SELECT id, project_id, organization_id,
				COALESCE(furniture_definition_id::text, '') AS furniture_definition_id,
				origin, COALESCE(origin_furniture_instance_id::text, '') AS origin_furniture_instance_id,
				lifecycle_status, version, created_at, updated_at,
				authoring_snapshot
			FROM furniture_instances
			WHERE project_id = $1 `+filter+fmt.Sprintf(furnitureInstanceProjectScopeFmt, "$2")+`
		) fi
		LEFT JOIN modules m ON m.id = NULLIF(fi.furniture_definition_id, '')::uuid
		LEFT JOIN LATERAL (
			SELECT (dims.quoted->>'widthMm')::int AS width_mm,
			       (dims.quoted->>'heightMm')::int AS height_mm,
			       (dims.quoted->>'depthMm')::int AS depth_mm,
			       CASE WHEN so.furniture_instance_id IS NOT NULL THEN so.option_choices ELSE
			       (SELECT jsonb_object_agg(pic.option_group_code, pic.choice_entity_id::text)
			        FROM project_item_choices pic
			        WHERE pic.project_item_id = pi.id) END AS option_choices
			FROM quote_line_furniture_instances ql
			JOIN project_items pi ON pi.id = ql.quote_line_id
			`+quoteLinePresetJoinSQL+`
			CROSS JOIN LATERAL (SELECT `+quoteLineDimsSQL+` AS quoted) dims
			LEFT JOIN snapshot_options so ON so.furniture_instance_id = fi.id::text
			WHERE ql.furniture_instance_id = fi.id
			  AND ql.project_id = fi.project_id
			  AND ql.state = 'current'
			ORDER BY ql.created_at DESC
			LIMIT 1
		) quoted ON TRUE
		ORDER BY fi.created_at, fi.id`,
		projectID, OrgFromCtx(ctx))
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	summaries := []FurnitureInstanceSummary{}
	for rows.Next() {
		var summary FurnitureInstanceSummary
		var quotedDims *domain.ItemCustomDims
		var quotedW, quotedH, quotedD *int
		var moduleW, moduleH, moduleD *int
		var optionsJSON []byte
		var authoringSnapshotJSON []byte
		if err := rows.Scan(
			&summary.Instance.ID, &summary.Instance.ProjectID, &summary.Instance.OrganizationID,
			&summary.Instance.FurnitureDefinitionID, &summary.Instance.Origin,
			&summary.Instance.OriginFurnitureInstanceID, &summary.Instance.LifecycleStatus,
			&summary.Instance.Version, &summary.Instance.CreatedAt, &summary.Instance.UpdatedAt,
			&authoringSnapshotJSON,
			&summary.DisplayName, &quotedW, &quotedH, &quotedD, &optionsJSON, &moduleW, &moduleH, &moduleD,
		); err != nil {
			return nil, err
		}
		// #977: the captured authoring state re-seeds placement when the live
		// working item is gone (delete → re-place). Absent column value stays
		// nil; a malformed snapshot fails closed — recovery never guesses.
		if len(authoringSnapshotJSON) > 0 && string(authoringSnapshotJSON) != "null" {
			snapshot := domain.FurnitureInstanceAuthoringSnapshot{}
			if err := json.Unmarshal(authoringSnapshotJSON, &snapshot); err != nil {
				return nil, fmt.Errorf("%w: authoring_snapshot de la instancia", domain.ErrInvalidRevisionSnapshot)
			}
			summary.Instance.AuthoringSnapshot = &snapshot
		}
		if len(optionsJSON) > 0 && string(optionsJSON) != "null" {
			choices := map[string]string{}
			if err := json.Unmarshal(optionsJSON, &choices); err != nil {
				return nil, fmt.Errorf("%w: option_choices de la línea de cotización", domain.ErrInvalidRevisionSnapshot)
			}
			if len(choices) > 0 {
				summary.DisplayMaterialChoices = choices
			}
		}
		if quotedW != nil || quotedH != nil || quotedD != nil {
			quotedDims = &domain.ItemCustomDims{}
			if quotedW != nil {
				quotedDims.WidthMm = *quotedW
			}
			if quotedH != nil {
				quotedDims.HeightMm = *quotedH
			}
			if quotedD != nil {
				quotedDims.DepthMm = *quotedD
			}
		}
		if quotedDims == nil && (moduleW != nil || moduleH != nil || moduleD != nil) {
			quotedDims = &domain.ItemCustomDims{}
			if moduleW != nil {
				quotedDims.WidthMm = *moduleW
			}
			if moduleH != nil {
				quotedDims.HeightMm = *moduleH
			}
			if moduleD != nil {
				quotedDims.DepthMm = *moduleD
			}
		}
		summary.DisplayDims = quotedDims
		summaries = append(summaries, summary)
	}
	return summaries, rows.Err()
}

// RemoveFurnitureInstance applies the terminal active → removed transition
// under optimistic concurrency. Already-terminal identities never change
// again (IDs are not recycled), and the removal audit joins the transaction.
func (s *PostgresStore) RemoveFurnitureInstance(ctx context.Context, cmd RemoveFurnitureInstanceCommand) (*domain.FurnitureInstance, error) {
	if !isValidUUID(cmd.FurnitureInstanceID) {
		return nil, ErrFurnitureInstanceNotFound
	}
	if cmd.ExpectedVersion < 1 {
		return nil, ErrVersionConflict
	}
	if transactionFromContext(ctx) == nil {
		var removed *domain.FurnitureInstance
		actor, _ := TenantActorFromCtx(ctx)
		if actor.OrganizationID == "" {
			actor.OrganizationID = OrgFromCtx(ctx)
		}
		actor.UserID = nonEmptyOrDefault(actor.UserID, cmd.ActorUserID)
		err := s.WithinTenantTx(ctx, actor, func(txCtx context.Context) error {
			var txErr error
			removed, txErr = s.RemoveFurnitureInstance(txCtx, cmd)
			return txErr
		})
		return removed, err
	}

	existing, err := s.GetFurnitureInstanceByID(ctx, cmd.FurnitureInstanceID)
	if err != nil {
		return nil, err
	}
	if existing == nil {
		return nil, ErrFurnitureInstanceNotFound
	}
	if existing.OrganizationID != OrgFromCtx(ctx) {
		// Visible through the project's shared read scope, but lifecycle
		// mutations stay with the owning organization.
		return nil, domain.ErrFurnitureInstanceProjectNotWritable
	}
	if domain.FurnitureInstanceLifecycleTerminal(existing.LifecycleStatus) {
		return nil, domain.ErrFurnitureInstanceLifecycleConflict
	}
	if existing.Version != cmd.ExpectedVersion {
		return nil, ErrVersionConflict
	}

	instance, err := scanFurnitureInstance(s.db(ctx).QueryRow(ctx, `
		UPDATE furniture_instances
		SET lifecycle_status = 'removed', version = version + 1, updated_at = NOW()
		WHERE id = $1 AND version = $2 AND lifecycle_status = 'active'`+fmt.Sprintf(furnitureInstanceProjectScopeFmt, "$3")+`
		RETURNING `+furnitureInstanceColumns,
		cmd.FurnitureInstanceID, cmd.ExpectedVersion, OrgFromCtx(ctx)))
	if errors.Is(err, pgx.ErrNoRows) {
		// Concurrent transition won the race inside this transaction's scope.
		return nil, ErrVersionConflict
	}
	if err != nil {
		return nil, err
	}
	if err := s.InsertSecurityAuditEvent(ctx, SecurityAuditEvent{
		EventType:      "furniture_instance_removed",
		ActorUserID:    nonEmptyOrDefault(cmd.ActorUserID, tenantActorUserID(ctx)),
		OrganizationID: instance.OrganizationID,
		IP:             cmd.IP,
		RequestID:      cmd.RequestID,
		Details: map[string]interface{}{
			"furniture_instance_id": instance.ID,
			"project_id":            instance.ProjectID,
			"last_version":          cmd.ExpectedVersion,
			"version":               instance.Version,
		},
	}); err != nil {
		return nil, err
	}
	return instance, nil
}

func tenantActorUserID(ctx context.Context) string {
	actor, ok := TenantActorFromCtx(ctx)
	if !ok {
		return ""
	}
	return actor.UserID
}

func nonEmptyOrDefault(value, fallback string) string {
	if value != "" {
		return value
	}
	return fallback
}
