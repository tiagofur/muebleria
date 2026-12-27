package storage

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/tiagofur/muebles-backend/internal/domain"
)

// #741 PR 2: suspend, resume and cancel the work of one exact release.
//
// The decision is durable, versioned and append-only
// (production_release_work_decisions). Commands and every writer that would
// advance the work take the same projects row lock, so a decision and an
// advance never overlap: whoever commits first is what the other one reads.
// Reads and downloads of the release never consult this state.

// DecideReleaseWorkCommand is one decision over the work of an exact release.
type DecideReleaseWorkCommand struct {
	ProjectID string
	ReleaseID string
	Action    domain.ReleaseWorkAction
	Reason    string
	// ExpectedVersion is the work version the actor last read.
	ExpectedVersion int
	// AcknowledgeCommitments confirms that the open commitments stay open
	// after the cancellation.
	AcknowledgeCommitments bool
	ActorUserID            string
	ActorName              string
	IP                     string
	RequestID              string
}

// ReleaseWorkView is the work state with what it holds open and its history.
type ReleaseWorkView struct {
	State       domain.ReleaseWorkState
	Commitments []domain.ReleaseWorkCommitment
	History     []domain.ReleaseWorkDecision
}

// ReleaseWorkCommitmentsError carries the commitments the actor must
// acknowledge before cancelling.
type ReleaseWorkCommitmentsError struct {
	Commitments []domain.ReleaseWorkCommitment
}

func (e *ReleaseWorkCommitmentsError) Error() string { return domain.ErrReleaseWorkCommitments.Error() }
func (e *ReleaseWorkCommitmentsError) Unwrap() error { return domain.ErrReleaseWorkCommitments }

// releaseWorkEvents maps each action to its lifecycle event and note.
var releaseWorkEvents = map[domain.ReleaseWorkAction]struct{ eventType, note string }{
	domain.ReleaseWorkSuspend: {"release_work_suspended", "Trabajo suspendido"},
	domain.ReleaseWorkResume:  {"release_work_resumed", "Trabajo reanudado"},
	domain.ReleaseWorkCancel:  {"release_work_cancelled", "Trabajo cancelado"},
}

// DecideReleaseWork records one decision over the work of an exact release:
// state row, security audit and lifecycle event in one transaction. A retry
// of the decision that produced the current state is an honest no-op.
func (s *PostgresStore) DecideReleaseWork(ctx context.Context, cmd DecideReleaseWorkCommand) (*ReleaseWorkView, error) {
	reason := strings.TrimSpace(cmd.Reason)
	event, known := releaseWorkEvents[cmd.Action]
	if !known || !isValidUUID(cmd.ProjectID) || !isValidUUID(cmd.ReleaseID) ||
		cmd.ExpectedVersion < domain.ReleaseWorkInitialVersion ||
		len([]rune(reason)) > domain.ReleaseWorkReasonMaxLength ||
		(reason == "" && cmd.Action != domain.ReleaseWorkResume) {
		return nil, domain.ErrInvalidReleaseCommand
	}
	actor := nonEmptyOrDefault(cmd.ActorUserID, tenantActorUserID(ctx))
	if !isValidUUID(actor) {
		return nil, domain.ErrInvalidReleaseCommand
	}
	if transactionFromContext(ctx) == nil {
		tenantActor, ok := TenantActorFromCtx(ctx)
		if !ok {
			return nil, ErrInvalidTenantActor
		}
		var view *ReleaseWorkView
		err := s.WithinTenantTx(ctx, tenantActor, func(inner context.Context) error {
			var err error
			view, err = s.DecideReleaseWork(inner, cmd)
			return err
		})
		return view, err
	}
	tx := transactionFromContext(ctx)

	release, projectOrgID, err := s.lockExactReleaseProject(ctx, cmd.ProjectID, cmd.ReleaseID)
	if err != nil {
		return nil, err
	}
	state, err := s.releaseWorkState(ctx, tx, cmd.ReleaseID)
	if err != nil {
		return nil, err
	}
	if state.Version != cmd.ExpectedVersion {
		if last := state.LastDecision; last != nil && state.Version == cmd.ExpectedVersion+1 &&
			last.Action == cmd.Action && last.DecidedBy == actor && last.Reason == reason {
			// Lost response: this very decision is already recorded.
			return s.releaseWorkView(ctx, tx, cmd.ProjectID, state)
		}
		return nil, ErrVersionConflict
	}
	if err := domain.ValidateReleaseWorkTransition(state.Status, cmd.Action); err != nil {
		return nil, err
	}

	project, err := s.loadReleaseWorkProject(ctx, tx, cmd.ProjectID)
	if err != nil {
		return nil, err
	}
	authority, err := s.resolveProjectReleaseAuthorityTx(ctx, tx, cmd.ProjectID, nil)
	if err != nil {
		return nil, fmt.Errorf("resolve release authority: %w", err)
	}
	if authority == nil || (authority.ReleaseID != cmd.ReleaseID && !project.ownsWork(cmd.ReleaseID)) {
		return nil, domain.ErrReleaseWorkAbsent
	}
	if cmd.Action == domain.ReleaseWorkResume {
		if err := s.guardReleaseWorkResume(ctx, tx, cmd.ProjectID, project, cmd.ReleaseID, authority); err != nil {
			return nil, err
		}
	}
	commitments := []domain.ReleaseWorkCommitment{}
	if cmd.Action == domain.ReleaseWorkCancel {
		if commitments, err = s.releaseWorkCommitments(ctx, tx, cmd.ProjectID, cmd.ReleaseID, project); err != nil {
			return nil, err
		}
		if len(commitments) > 0 && !cmd.AcknowledgeCommitments {
			return nil, &ReleaseWorkCommitmentsError{Commitments: commitments}
		}
		// Only dispatching a list consumes its reservation and a cancelled work
		// dispatches nothing: left active it would hold the stock against every
		// obra forever.
		if slices.ContainsFunc(commitments, func(c domain.ReleaseWorkCommitment) bool { return c.Kind == domain.CommitmentReservations }) {
			released := project.planning.ReleaseActiveReservations(time.Now().UTC())
			if err := domain.ValidateMaterialPlanningTransition(project.planning, released); err != nil {
				return nil, err
			}
			if err := persistMaterialPlanningTx(ctx, tx, cmd.ProjectID, &domain.MaterialPlanningMutation{Planning: released}); err != nil {
				return nil, err
			}
		}
	}

	rawCommitments, err := json.Marshal(commitments)
	if err != nil {
		return nil, err
	}
	if _, err := tx.Exec(ctx, `
		INSERT INTO production_release_work_decisions
			(release_id, version, project_id, organization_id, action, reason, commitments, decided_by, decided_by_name)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
	`, cmd.ReleaseID, state.Version+1, cmd.ProjectID, release.OrganizationID, string(cmd.Action), reason,
		rawCommitments, actor, cmd.ActorName); err != nil {
		return nil, fmt.Errorf("record release work decision: %w", err)
	}
	if err := s.auditReleaseEngineering(ctx, event.eventType, actor, release, projectOrgID, cmd.IP, cmd.RequestID, map[string]interface{}{
		"expected_version": cmd.ExpectedVersion,
		"reason":           reason,
		"commitments":      commitments,
	}); err != nil {
		return nil, err
	}
	// Project events are visible to the selling organization; the reason is
	// factory-internal and stays in the decision and its audit.
	note := fmt.Sprintf("%s para la liberación #%d", event.note, release.ReleaseNumber)
	if err := appendReleaseEngineeringEventTx(ctx, cmd.ProjectID, actor, release, event.eventType, note); err != nil {
		return nil, err
	}

	if state, err = s.releaseWorkState(ctx, tx, cmd.ReleaseID); err != nil {
		return nil, err
	}
	return s.releaseWorkView(ctx, tx, cmd.ProjectID, state)
}

// GetReleaseWork reads the work state of one exact release. Reading never
// writes and works for suspended, cancelled and historic releases alike.
func (s *PostgresStore) GetReleaseWork(ctx context.Context, projectID, releaseID string) (*ReleaseWorkView, error) {
	if !isValidUUID(projectID) || !isValidUUID(releaseID) {
		return nil, domain.ErrInvalidReleaseCommand
	}
	db := s.db(ctx)
	var releaseOrgID string
	err := db.QueryRow(ctx, `
		SELECT organization_id::text FROM production_releases WHERE id = $1 AND project_id = $2
	`, releaseID, projectID).Scan(&releaseOrgID)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, domain.ErrReleaseNotFound
	}
	if err != nil {
		return nil, err
	}
	if releaseOrgID != OrgFromCtx(ctx) {
		return nil, domain.ErrCrossProjectRelease
	}
	state, err := s.releaseWorkState(ctx, db, releaseID)
	if err != nil {
		return nil, err
	}
	return s.releaseWorkView(ctx, db, projectID, state)
}

// guardReleaseWork blocks a new advance of the given release's work. Callers
// hold the projects row lock.
func (s *PostgresStore) guardReleaseWork(ctx context.Context, q dbtx, releaseID string) error {
	state, err := s.releaseWorkState(ctx, q, releaseID)
	if err != nil {
		return err
	}
	return domain.GuardReleaseWork(state.Status)
}

// guardAuthorityWork is guardReleaseWork for the resolved authority; a
// pre-Digital-Thread obra has no release whose work could be stopped.
func (s *PostgresStore) guardAuthorityWork(ctx context.Context, q dbtx, authority *domain.ResolvedProductionRelease) error {
	if authority == nil || authority.Source != domain.ProductionReleaseAuthorityCanonical {
		return nil
	}
	return s.guardReleaseWork(ctx, q, authority.ReleaseID)
}

// guardProjectWork locks the obra and blocks when the work it is currently
// producing is stopped.
func (s *PostgresStore) guardProjectWork(ctx context.Context, tx pgx.Tx, projectID string) error {
	project, err := s.loadReleaseWorkProject(ctx, tx, projectID)
	if err != nil {
		return err
	}
	authority, err := s.resolveProjectReleaseAuthorityTx(ctx, tx, projectID, nil)
	if err != nil {
		return fmt.Errorf("resolve release authority: %w", err)
	}
	if authority == nil || authority.Source != domain.ProductionReleaseAuthorityCanonical {
		return nil
	}
	governing := governingWorkRelease(project.parts, project.units, project.planning, authority.ReleaseID)
	if governing == "" {
		// Mixed or unpinned executions: the physical writers already refuse
		// them through the continuity guard.
		return nil
	}
	if err := s.guardOwningWork(ctx, tx, governing); err != nil {
		return err
	}
	return s.guardReleaseWork(ctx, tx, authority.ReleaseID)
}

// guardOwningWork is guardReleaseWork for the owner recorded in the obra's
// pieces or planning. Work started before the Digital Thread names a legacy
// release, which nobody can stop: the continuity guard decides about it. The
// caller already read the obra's canonical authority, so its other releases
// are just as visible and an absent row does mean a legacy owner.
func (s *PostgresStore) guardOwningWork(ctx context.Context, q dbtx, ownerID string) error {
	err := s.guardReleaseWork(ctx, q, ownerID)
	if errors.Is(err, domain.ErrReleaseNotFound) {
		return nil
	}
	return err
}

// guardReleaseWorkResume revalidates that the work can really go on: the
// release still governs the obra, the deal is alive, the frozen program is
// readable and, when the floor had started, Engineering and materials still
// authorize it.
func (s *PostgresStore) guardReleaseWorkResume(ctx context.Context, tx pgx.Tx, projectID string, project *releaseWorkProject, releaseID string, authority *domain.ResolvedProductionRelease) error {
	if project.commercialStatus == string(domain.CommercialStatusCancelled) {
		return domain.ErrReleaseWorkDealCancelled
	}
	if authority.ReleaseID != releaseID {
		return domain.ErrPhysicalWorkReleaseMismatch
	}
	if err := s.guardWorkReleaseContinuity(project.parts, project.units, authority); err != nil {
		return err
	}
	if err := s.guardCanonicalExecutionRouting(ctx, tx, projectID, authority); err != nil {
		return err
	}
	if !executionsHavePhysicalProgress(project.parts, project.units) {
		return nil
	}
	return s.authorizePhysicalPreparation(ctx, tx, projectID, authority)
}

// releaseWorkProject is the project state a work decision depends on.
type releaseWorkProject struct {
	planning          *domain.MaterialPlanning
	parts             []domain.PartInstance
	units             []domain.ModuleUnitExecution
	commercialStatus  string
	externalWorkshop  bool
	dispatchedLists   int
	openActivities    int
	openPurchaseLists int
}

// ownsWork reports whether the release has executions or still holds reserved
// material: either is work that can be stopped.
func (p *releaseWorkProject) ownsWork(releaseID string) bool {
	if p.planning.ReservingReleaseID() == releaseID {
		return true
	}
	for _, part := range p.parts {
		if part.ProductionRevision == releaseID {
			return true
		}
	}
	for _, unit := range p.units {
		if unit.ProductionRevision == releaseID {
			return true
		}
	}
	return false
}

// materialPin tells whether the planning names a release and whether it is the
// given one.
func (p *releaseWorkProject) materialPin(releaseID string) (linked, pinned bool) {
	pinned = p.planning != nil && p.planning.Requirements != nil
	return pinned && p.planning.Requirements.ReleaseID == releaseID, pinned
}

// holdsMaterialOf reports whether the planning counts for the given release's
// work. Material pinned to ANOTHER release is that release's commitment.
func (p *releaseWorkProject) holdsMaterialOf(releaseID string) bool {
	linked, pinned := p.materialPin(releaseID)
	return p.planning != nil && (linked || !pinned)
}

// loadReleaseWorkProject locks the project row and decodes its work state.
func (s *PostgresStore) loadReleaseWorkProject(ctx context.Context, tx pgx.Tx, projectID string) (*releaseWorkProject, error) {
	return scanReleaseWorkProject(tx.QueryRow(ctx, releaseWorkProjectQuery+" FOR UPDATE", projectID, OrgFromCtx(ctx)))
}

const releaseWorkProjectQuery = `
	SELECT material_planning, part_instances, module_units, COALESCE(commercial_status, ''),
	       COALESCE(manufacturing_organization_id, organization_id) <> organization_id
	FROM projects
	WHERE id = $1 AND (organization_id = $2 OR sales_organization_id = $2 OR manufacturing_organization_id = $2)`

func scanReleaseWorkProject(row pgx.Row) (*releaseWorkProject, error) {
	var project releaseWorkProject
	var planningRaw, partsRaw, unitsRaw []byte
	err := row.Scan(&planningRaw, &partsRaw, &unitsRaw, &project.commercialStatus, &project.externalWorkshop)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, domain.ErrDesignNotFound
	}
	if err != nil {
		return nil, fmt.Errorf("load project work: %w", err)
	}
	if len(planningRaw) > 0 && string(planningRaw) != "null" {
		if err := json.Unmarshal(planningRaw, &project.planning); err != nil {
			return nil, fmt.Errorf("decode material_planning: %w", err)
		}
	}
	project.parts, project.units, err = decodeExecutionsRaw(partsRaw, unitsRaw)
	return &project, err
}

// releaseWorkCommitments lists what stays open if this work stops for good.
// Records that only prove the obra, not the release, are reported unlinked.
func (s *PostgresStore) releaseWorkCommitments(ctx context.Context, q dbtx, projectID, releaseID string, project *releaseWorkProject) ([]domain.ReleaseWorkCommitment, error) {
	if err := q.QueryRow(ctx, `
		SELECT
			(SELECT count(*) FROM project_picking WHERE project_id = $1 AND status = $2),
			(SELECT count(*) FROM production_activities WHERE project_id = $1 AND finished_at IS NULL AND started_at IS NOT NULL),
			(SELECT count(DISTINCT po.id) FROM purchase_orders po
			   JOIN purchase_order_items item ON item.po_id = po.id
			  WHERE po.status = $3 AND item.allocated_project_id = $1
			    AND item.received_quantity < item.quantity)
	`, projectID, domain.PickingStatusDespachado, string(domain.POEmitida)).
		Scan(&project.dispatchedLists, &project.openActivities, &project.openPurchaseLists); err != nil {
		return nil, fmt.Errorf("load work commitments: %w", err)
	}

	out := []domain.ReleaseWorkCommitment{}
	add := func(kind domain.ReleaseWorkCommitmentKind, count int, linked bool) {
		if count > 0 {
			out = append(out, domain.ReleaseWorkCommitment{Kind: kind, Count: count, ReleaseLinked: linked})
		}
	}

	advanced := 0
	for _, part := range project.parts {
		if part.ProductionRevision == releaseID && executionsHavePhysicalProgress([]domain.PartInstance{part}, nil) {
			advanced++
		}
	}
	for _, unit := range project.units {
		if unit.ProductionRevision == releaseID && executionsHavePhysicalProgress(nil, []domain.ModuleUnitExecution{unit}) {
			advanced++
		}
	}
	add(domain.CommitmentPhysicalProgress, advanced, true)

	linked, pinned := project.materialPin(releaseID)
	if project.holdsMaterialOf(releaseID) {
		if project.planning.Release != nil {
			add(domain.CommitmentMaterialsAuthorized, 1, linked)
		}
		active := 0
		for _, reservation := range project.planning.Reservations {
			if reservation.Status == domain.MaterialReservationActive {
				active++
			}
		}
		add(domain.CommitmentReservations, active, linked)
	}
	if linked || !pinned {
		add(domain.CommitmentDispatchedLists, project.dispatchedLists, linked)
	}
	add(domain.CommitmentPurchaseOrders, project.openPurchaseLists, false)
	add(domain.CommitmentOpenActivities, project.openActivities, false)
	if project.externalWorkshop {
		add(domain.CommitmentExternalManufacturing, 1, false)
	}
	return out, nil
}

func (s *PostgresStore) releaseWorkView(ctx context.Context, q dbtx, projectID string, state *domain.ReleaseWorkState) (*ReleaseWorkView, error) {
	project, err := scanReleaseWorkProject(q.QueryRow(ctx, releaseWorkProjectQuery, projectID, OrgFromCtx(ctx)))
	if err != nil {
		return nil, err
	}
	commitments, err := s.releaseWorkCommitments(ctx, q, projectID, state.ReleaseID, project)
	if err != nil {
		return nil, err
	}
	rows, err := q.Query(ctx, `
		SELECT action, version, reason, decided_by::text, decided_by_name, decided_at, commitments
		FROM production_release_work_decisions WHERE release_id = $1 ORDER BY version
	`, state.ReleaseID)
	if err != nil {
		return nil, err
	}
	history, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (domain.ReleaseWorkDecision, error) {
		var d domain.ReleaseWorkDecision
		var raw []byte
		if err := row.Scan(&d.Action, &d.Version, &d.Reason, &d.DecidedBy, &d.DecidedByName, &d.DecidedAt, &raw); err != nil {
			return d, err
		}
		return d, json.Unmarshal(raw, &d.Commitments)
	})
	if err != nil {
		return nil, fmt.Errorf("read release work history: %w", err)
	}
	return &ReleaseWorkView{State: *state, Commitments: commitments, History: history}, nil
}

// releaseWorkState reads the current state of one release's work. A release
// the caller cannot see is an error, never an active work.
func (s *PostgresStore) releaseWorkState(ctx context.Context, q dbtx, releaseID string) (*domain.ReleaseWorkState, error) {
	states, err := s.releaseWorkStates(ctx, q, []string{releaseID})
	if err != nil {
		return nil, err
	}
	if state := states[releaseID]; state != nil {
		return state, nil
	}
	return nil, domain.ErrReleaseNotFound
}

// releaseWorkStates reads the current work state of many releases in one
// query. Releases that are not visible are absent from the result.
func (s *PostgresStore) releaseWorkStates(ctx context.Context, q dbtx, releaseIDs []string) (map[string]*domain.ReleaseWorkState, error) {
	out := make(map[string]*domain.ReleaseWorkState, len(releaseIDs))
	valid := make([]string, 0, len(releaseIDs))
	for _, id := range releaseIDs {
		if isValidUUID(id) {
			valid = append(valid, id)
		}
	}
	if len(valid) == 0 {
		return out, nil
	}
	rows, err := q.Query(ctx, `
		SELECT pr.id::text, pr.release_number, d.action, COALESCE(d.version, 1), COALESCE(d.reason, ''),
		       COALESCE(d.decided_by::text, ''), COALESCE(d.decided_by_name, ''), COALESCE(d.decided_at, 'epoch')
		FROM production_releases pr
		LEFT JOIN LATERAL (
			SELECT action, version, reason, decided_by, decided_by_name, decided_at
			FROM production_release_work_decisions
			WHERE release_id = pr.id ORDER BY version DESC LIMIT 1
		) d ON true
		WHERE pr.id = ANY($1)
	`, valid)
	if err != nil {
		return nil, fmt.Errorf("read release work: %w", err)
	}
	defer rows.Close()
	for rows.Next() {
		var action *string
		var last domain.ReleaseWorkDecision
		state := domain.ReleaseWorkState{Status: domain.ReleaseWorkActive}
		if err := rows.Scan(&state.ReleaseID, &state.ReleaseNumber, &action, &state.Version, &last.Reason,
			&last.DecidedBy, &last.DecidedByName, &last.DecidedAt); err != nil {
			return nil, fmt.Errorf("read release work: %w", err)
		}
		if action != nil {
			last.Action, last.Version = domain.ReleaseWorkAction(*action), state.Version
			state.Status, state.LastDecision = last.Action.ResultingStatus(), &last
		}
		out[state.ReleaseID] = &state
	}
	return out, rows.Err()
}

// governingWorkRelease is the release whose work the obra has open: the single
// owner of its executions, or the authority while there are none. An older
// release that still holds reserved material governs before the authority, so
// its hold can be decided on instead of blocking the obra out of sight. Empty
// when the executions do not prove one owner.
func governingWorkRelease(parts []domain.PartInstance, units []domain.ModuleUnitExecution, planning *domain.MaterialPlanning, authorityID string) string {
	if ownership := executionOwnershipOf(parts, units); ownership.HasExecutions && ownership.Release != authorityID {
		return ownership.Release
	}
	if holder := planning.ReservingReleaseID(); holder != "" {
		return holder
	}
	return authorityID
}

// attachReleaseWork fills the read-model projection of every project that
// resolves to a canonical release.
func (s *PostgresStore) attachReleaseWork(ctx context.Context, projects []*domain.Project) error {
	governing := make(map[string]string, len(projects))
	authorities := make(map[string]string, len(projects))
	ids := make([]string, 0, len(projects))
	for _, p := range projects {
		authority := p.ResolvedProductionRelease
		if authority == nil || authority.Source != domain.ProductionReleaseAuthorityCanonical {
			continue
		}
		if id := governingWorkRelease(p.PartInstances, p.ModuleUnits, p.MaterialPlanning, authority.ReleaseID); id != "" {
			governing[p.ID] = id
			// The authority answers for a legacy owner, which has no state.
			authorities[p.ID] = authority.ReleaseID
			ids = append(ids, id, authority.ReleaseID)
		}
	}
	states, err := s.releaseWorkStates(ctx, s.db(ctx), ids)
	if err != nil {
		return err
	}
	for _, p := range projects {
		if p.ReleaseWork = states[governing[p.ID]]; p.ReleaseWork == nil {
			p.ReleaseWork = states[authorities[p.ID]]
		}
	}
	return nil
}
