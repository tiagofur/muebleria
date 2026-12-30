package storage

import (
	"context"
	"errors"
	"fmt"
	"log/slog"

	"github.com/jackc/pgx/v5"
	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/domain/engine"
)

// #395 / DT-11: server-authoritative ProductionRelease creation and readback
// (ADR-0003, digital-thread §§17, 21–23, 25.6, invariant I6).
//
// One transaction decides everything: permission gates ran upstream, but the
// commercial baseline, the approved status, the reconciliation gate, the
// authoritative manufacturing preflight and the fingerprint are ALL evaluated
// server-side here, against the exact immutable revision rows, immediately
// before the INSERT commits. There is no client-supplied verdict anywhere
// (§33). The inserted row is history: nothing ever updates it (§21), and the
// readback derives staleness as a projection without touching the row (§24).

// CreateProductionReleaseCommand is the durable release command. QuoteRevisionID
// is optional: design-first projects release without a commercial baseline
// (§12); when present it is validated and pinned exactly.
type CreateProductionReleaseCommand struct {
	ProjectID        string
	DesignRevisionID string
	QuoteRevisionID  string
	ActorUserID      string
	IP               string
	RequestID        string
}

// ProductionReleaseReadback pairs the immutable release record with its
// derived staleness projection (#395 §34).
type ProductionReleaseReadback struct {
	Release   domain.ProductionRelease
	Staleness domain.ProductionReleaseStaleness
}

// CreateProductionRelease runs the §17 release gate end-to-end inside one
// transaction and inserts the immutable release row.
func (s *PostgresStore) CreateProductionRelease(ctx context.Context, cmd CreateProductionReleaseCommand) (*ProductionReleaseReadback, error) {
	if !isValidUUID(cmd.ProjectID) || !isValidUUID(cmd.DesignRevisionID) {
		return nil, domain.ErrInvalidReleaseCommand
	}
	if cmd.QuoteRevisionID != "" && !isValidUUID(cmd.QuoteRevisionID) {
		return nil, domain.ErrInvalidReleaseCommand
	}
	actor := nonEmptyOrDefault(cmd.ActorUserID, tenantActorUserID(ctx))
	if actor == "" || !isValidUUID(actor) {
		return nil, domain.ErrInvalidReleaseCommand
	}

	if transactionFromContext(ctx) == nil {
		actor, ok := TenantActorFromCtx(ctx)
		if !ok {
			return nil, ErrInvalidTenantActor
		}
		var result *ProductionReleaseReadback
		err := s.WithinTenantTx(WithConsistentCatalogTx(ctx), actor, func(inner context.Context) error {
			var err error
			result, err = s.CreateProductionRelease(inner, cmd)
			return err
		})
		if err != nil {
			return nil, err
		}
		return result, nil
	}
	if err := verifyConsistentCatalogTx(ctx, transactionFromContext(ctx)); err != nil {
		return nil, err
	}
	tx, owned, err := s.beginOrUseTx(ctx)
	if err != nil {
		return nil, err
	}
	if owned {
		defer tx.Rollback(ctx)
	}
	txCtx := context.WithValue(ctx, transactionContextKey{}, tx)

	// 1. Lock the project row: ownership check + race-safe release numbering
	// (mirrors the #393 quote numbering pattern).
	var projectOrgID, manufacturerID string
	err = s.db(txCtx).QueryRow(txCtx, `
		SELECT organization_id, COALESCE(manufacturing_organization_id, organization_id) FROM projects WHERE id = $1 FOR UPDATE
	`, cmd.ProjectID).Scan(&projectOrgID, &manufacturerID)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, domain.ErrDesignNotFound
		}
		return nil, err
	}

	// 1b. A project of a store is released by its manufacturer, for the exact
	// quote of the order it accepted (#456). The release belongs to it.
	ordered, err := s.releaseOrderOf(txCtx, cmd.ProjectID, projectOrgID)
	if err != nil {
		return nil, err
	}
	if ordered == nil && manufacturerID != projectOrgID {
		return nil, domain.ErrReleaseByManufacturer
	}
	releaseOrgID := projectOrgID
	if ordered != nil {
		if cmd.QuoteRevisionID != "" && cmd.QuoteRevisionID != ordered.QuoteRevisionID {
			return nil, domain.ErrReleaseOrderQuote
		}
		cmd.QuoteRevisionID, releaseOrgID = ordered.QuoteRevisionID, ordered.FactoryID
	}

	// 2. Load the EXACT DesignRevision (§10: never latest, never working copy)
	// and enforce same-project + approved.
	var drProjectID, drDesignID, drStatus string
	var drRevisionNumber int
	err = s.db(txCtx).QueryRow(txCtx, `
		SELECT project_id, design_id::text, revision_number, status
		FROM design_revisions
		WHERE id = $1
	`, cmd.DesignRevisionID).Scan(&drProjectID, &drDesignID, &drRevisionNumber, &drStatus)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, domain.ErrDesignRevisionNotFound
		}
		return nil, err
	}
	if drProjectID != cmd.ProjectID {
		return nil, domain.ErrCrossProjectRelease
	}
	if drStatus != string(domain.DesignRevisionStatusApproved) {
		return nil, domain.ErrDesignRevisionNotApproved
	}

	// 3-6. The ONE authoritative gate chain (exact accepted quote →
	// reconciliation commercial gate → manufacturing preflight + release
	// snapshot resolution), shared with the #502 production approval so both
	// commands enforce identical verdicts over the exact pair.
	outcome, err := s.enforceProductionGates(txCtx, releaseOrgID, cmd.ProjectID, cmd.QuoteRevisionID, cmd.DesignRevisionID, ordered)
	if err != nil {
		return nil, err
	}
	items, catalog, collection := outcome.items, outcome.catalog, outcome.collection

	// 7. Server-computed manufacturing fingerprint over the same immutable
	// items the preflight validated (§18–§19). Because both derive from
	// immutable rows inside this transaction, the release can never commit
	// with a stale preflight/fingerprint pair (§31 race closed by design).
	fingerprint, err := domain.ManufacturingFingerprint(items)
	if err != nil {
		return nil, err
	}

	// 8. Race-safe release numbering under the project row lock.
	var releaseNumber int
	if err := s.db(txCtx).QueryRow(txCtx, `
		SELECT COALESCE(MAX(release_number), 0) + 1
		FROM production_releases WHERE project_id = $1
	`, cmd.ProjectID).Scan(&releaseNumber); err != nil {
		return nil, err
	}

	// 9. Insert the immutable pin. The approved-revision RLS backstop
	// (migration 000119) re-verifies the design revision status at the
	// database boundary.
	quoteRevisionID := cmd.QuoteRevisionID
	release := domain.ProductionRelease{
		ProjectID:                cmd.ProjectID,
		DesignID:                 drDesignID,
		DesignRevisionID:         cmd.DesignRevisionID,
		QuoteRevisionID:          quoteRevisionID,
		ReleaseNumber:            releaseNumber,
		DesignRevisionNumber:     drRevisionNumber,
		ManufacturingFingerprint: fingerprint,
		Status:                   domain.ProductionReleaseStatusActive,
		ReleasedBy:               actor,
		OrganizationID:           releaseOrgID,
	}
	err = s.db(txCtx).QueryRow(txCtx, `
		INSERT INTO production_releases (
			organization_id, project_id, release_number,
			design_revision_id, quote_revision_id,
			manufacturing_fingerprint, status, released_by
		) VALUES ($1, $2, $3, $4, NULLIF($5, '')::uuid, $6, $7, $8)
		RETURNING id, released_at
	`, releaseOrgID, cmd.ProjectID, releaseNumber,
		cmd.DesignRevisionID, quoteRevisionID,
		fingerprint, string(domain.ProductionReleaseStatusActive), actor,
	).Scan(&release.ID, &release.ReleasedAt)
	if err != nil {
		return nil, err
	}

	// #1627: the snapshot records what was manufactured — the items with the
	// quote's frozen inserts applied (the fingerprint above stays on the
	// immutable revision items so staleness compares like with like).
	if err := s.insertReleaseManufacturingSnapshot(txCtx, release, outcome.resolvedItems, collection, catalog); err != nil {
		return nil, err
	}

	// 10. Durable audit in the SAME transaction (§35).
	details := map[string]interface{}{
		"production_release_id":     release.ID,
		"project_id":                release.ProjectID,
		"design_revision_id":        release.DesignRevisionID,
		"design_revision_number":    release.DesignRevisionNumber,
		"release_number":            release.ReleaseNumber,
		"manufacturing_fingerprint": release.ManufacturingFingerprint,
		"preflight_status":          string(outcome.preflight.Status),
		"snapshot_schema_version":   2,
		"item_count":                len(items),
	}
	if quoteRevisionID != "" {
		details["quote_revision_id"] = quoteRevisionID
	}
	if ordered != nil {
		details["manufacturing_order_id"] = ordered.OrderID
	}
	if err := s.InsertSecurityAuditEvent(txCtx, SecurityAuditEvent{
		EventType:      "production_release_created",
		ActorUserID:    actor,
		OrganizationID: releaseOrgID,
		IP:             cmd.IP,
		RequestID:      cmd.RequestID,
		Details:        details,
	}); err != nil {
		return nil, fmt.Errorf("audit production_release_created: %w", err)
	}

	// Read-only staleness projection inside the same transaction: the freshly
	// pinned release and the latest revision are both visible here under the
	// tenant RLS context.
	staleness, err := s.releaseStaleness(txCtx, release, drDesignID)
	if err != nil {
		return nil, err
	}

	if owned {
		if err := tx.Commit(txCtx); err != nil {
			return nil, err
		}
	}
	return &ProductionReleaseReadback{Release: release, Staleness: *staleness}, nil
}

// releaseGateOutcome carries the single authoritative evaluation every
// release surface shares (#727): the immutable items, the manufacturing
// preflight verdict, the coherent catalog snapshot and the resolved release
// collection. The release command resolves ONCE here and reuses the
// collection for its immutable snapshot — no second resolution.
type releaseGateOutcome struct {
	// items are the exact immutable revision items (the manufacturing
	// fingerprint and the staleness check read these).
	items []domain.DesignRevisionItem
	// resolvedItems (#1627) are the items the release actually resolved and
	// snapshots: the revision items with the quote's frozen inserts applied.
	// Equal to items for a quote-less release.
	resolvedItems []domain.DesignRevisionItem
	preflight     *domain.ManufacturingPreflightResult
	catalog       domain.Catalog
	collection    *engine.ResolvedReleaseCollection
}

// evaluateReleaseManufacturingReadiness runs the authoritative manufacturing
// preflight AND the release snapshot resolution over the exact immutable
// revision items (§§16–17 + #727 preflight↔release parity): a revision is
// manufacturing-ready only if the SAME snapshot would resolve in
// ResolveReleaseCollection. quoteRevisionID (#830) selects the base-treatment
// authority: when an exact QuoteRevision governs, its frozen per-unit
// commercial context resolves the base mode; empty keeps the quote-less
// policy (module defaults of this same catalog snapshot). No BOM rule is
// duplicated here — both verdicts come from the same engines the release
// command runs.
func (s *PostgresStore) evaluateReleaseManufacturingReadiness(ctx context.Context, projectOrgID, designRevisionID, quoteRevisionID string, items []domain.DesignRevisionItem, ordered *releaseOrder) (*releaseGateOutcome, error) {
	// 1. Authoritative manufacturing preflight against the organization
	// catalog (§§16–§17). Any blocker rejects the whole command.
	definitions, err := s.loadReferencedFurnitureDefinitionParameters(ctx, projectOrgID, items)
	if err != nil {
		return nil, err
	}
	materialIDs, err := s.loadSelectedMaterialIDs(ctx, projectOrgID, items)
	if err != nil {
		return nil, err
	}
	preflight := domain.RunManufacturingPreflight(designRevisionID, items, definitions, materialIDs)
	if preflight.Status == domain.ManufacturingPreflightBlocked {
		return &releaseGateOutcome{items: items, preflight: preflight},
			&domain.ReleasePreflightBlockedError{Result: preflight}
	}

	// 1b. Project grip gate (#1302→#1305→#1532): a revision whose effective
	// grip (each furniture's override, else the project's frozen snapshot)
	// declares a real opening (gola/rebase) must resolve it COMPLETELY before
	// anything freezes. The synthesis itself runs after the catalog capture
	// (step 2) — it needs the same catalog snapshot the collection resolve
	// consumes. Handle recipes and projects without a grip resolve exactly
	// as before.
	gripCtx, err := s.loadDesignRevisionGripContext(ctx, designRevisionID)
	if err != nil {
		return nil, err
	}
	openingGoverned := releaseGripGoverned(gripCtx, items)

	// 1c. Frozen base authority (#830): a quoted release loads the exact
	// revision's immutable per-unit base contexts inside this same boundary.
	// Missing/malformed/unbound frozen truth blocks BOTH the command and the
	// read-only preflight verdict — never a silent fallback to module
	// defaults.
	var authority *engine.ReleaseResolutionContext
	if quoteRevisionID != "" {
		authority, err = s.loadReleaseBaseAuthority(ctx, quoteRevisionID, items)
		if err != nil {
			var frozen *domain.FrozenBaseContextError
			if errors.As(err, &frozen) {
				return &releaseGateOutcome{items: items, preflight: preflightBlockedByFrozenBaseContext(preflight, err)}, err
			}
			return nil, err
		}
	}

	// 2. Release snapshot resolution (#727): the manufacturing preflight alone
	// is not the release verdict — the exact snapshot must also resolve. A
	// resolution failure is reported BOTH as the typed command error (409
	// blocker release_snapshot_resolution) and as a blocked preflight verdict,
	// so no surface can present an unresolvable revision as ready.
	catalog, err := s.GetFullCatalog(ctx)
	if err != nil {
		return nil, err
	}
	// #1627: a quoted release mounts the inserts the quote froze per unit —
	// applied over the revision items before anything resolves, so the gate,
	// the snapshot and the requirements all see the same choices.
	// The units of an order already carry the published options.
	resolvedItems := items
	if quoteRevisionID != "" && ordered == nil {
		resolvedItems, err = s.applyQuotedReleaseAccessories(ctx, quoteRevisionID, items, catalog)
		if err != nil {
			return nil, err
		}
	}
	// Server-resolved inputs (#875 slice 2): the organization's pinned
	// profiles, synthesized side recipes and factory construction policy —
	// the SAME loader the authoring resolve uses, so fabrication freezes
	// the governed resolve, never a parallel ungoverned one. A policy the
	// factory explicitly overrode with an unusable pattern fails the gate;
	// load incidents degrade honestly (logged, empty inputs).
	serverInputs, err := s.ReleaseServerResolveInputs(ctx, projectOrgID)
	if err != nil {
		return &releaseGateOutcome{items: items, preflight: preflightBlockedBySnapshotResolution(preflight, err)},
			fmt.Errorf("%w: %v", ErrReleaseSnapshotResolution, err)
	}

	// 2a. Opening synthesis (#1305): ONE ResolveDesignOpening per furniture
	// over the FROZEN selection (pin-first, the same precedence the authoring
	// resolve uses) governs the BOM expansion, the routing layout and the
	// purchase requirements. An opening that cannot resolve completely blocks
	// the command AND the preflight verdict — a partial opening never freezes.
	var openings map[string]engine.ReleaseUnitOpening
	if openingGoverned {
		var frozenRuns []domain.QuoteCommercialGripRun
		if quoteRevisionID != "" {
			frozenRuns, err = s.loadQuotedReleaseGripRuns(ctx, quoteRevisionID)
			if err != nil {
				return nil, err
			}
		}
		openings, err = s.resolveReleaseOpenings(ctx, gripCtx, resolvedItems, catalog, frozenRuns)
		if err != nil {
			preflight = preflightBlockedByOpeningRelease(preflight, err)
			return &releaseGateOutcome{items: items, preflight: preflight},
				&domain.ReleasePreflightBlockedError{Result: preflight}
		}
	}
	if ordered != nil {
		// Its profiles are of the catalog of the store. The style of a project
		// says nothing of furniture without fronts, which takes no opening.
		if len(openings) > 0 {
			return nil, domain.ErrReleaseOrderOpening
		}
		resolvedItems = withoutOwnSizes(resolvedItems, catalog)
	}

	// The routing program and per-unit profile demand derive INSIDE the
	// collection resolve, so the gate verdict, the merged requirements and
	// the frozen snapshot are one derivation.
	collection, err := engine.ResolveReleaseCollection(designRevisionID, resolvedItems, catalog, authority, serverInputs, openings)
	if err != nil {
		// Server-side diagnostics: the 409 envelope is business-safe (typed
		// blocker, unit identities only) — the underlying resolution cause is
		// for the operator log, never for the client.
		slog.Error("release snapshot resolution failed", "revision", designRevisionID, "error", err)
		return &releaseGateOutcome{items: items, preflight: preflightBlockedBySnapshotResolution(preflight, err)},
			fmt.Errorf("%w: %w", ErrReleaseSnapshotResolution, err)
	}
	return &releaseGateOutcome{items: items, resolvedItems: resolvedItems, preflight: preflight, catalog: catalog, collection: collection}, nil
}

// releaseGripContext is the effective-grip state a release resolves with:
// the project's frozen snapshot plus each furniture's override (#1532).
type releaseGripContext struct {
	ProjectID string
	Snapshot  *domain.GripSnapshot
	Overrides map[string]*domain.GripSnapshot
}

// loadDesignRevisionGripContext loads the release's grip state: the
// revision's project frozen snapshot plus the overrides of its items'
// furniture instances. nil snapshot = no grip anywhere (resolve exactly as
// the pre-grip releases did).
func (s *PostgresStore) loadDesignRevisionGripContext(ctx context.Context, designRevisionID string) (*releaseGripContext, error) {
	var projectID string
	if err := s.db(ctx).QueryRow(ctx,
		`SELECT project_id FROM design_revisions WHERE id = $1`, designRevisionID).Scan(&projectID); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, domain.ErrDesignRevisionNotFound
		}
		return nil, err
	}
	grip, err := s.GetProjectGrip(ctx, projectID)
	if err != nil {
		return nil, err
	}
	gripCtx := &releaseGripContext{ProjectID: projectID, Overrides: map[string]*domain.GripSnapshot{}}
	if grip.Snapshot != nil {
		gripCtx.Snapshot = grip.Snapshot
	}
	for _, override := range grip.Overrides {
		if override.Snapshot != nil {
			gripCtx.Overrides[override.FurnitureInstanceID] = override.Snapshot
		}
	}
	return gripCtx, nil
}

// effectiveReleaseSnapshot resolves one item's inheritance.
func (gripCtx *releaseGripContext) effectiveReleaseSnapshot(furnitureInstanceID string) *domain.GripSnapshot {
	if gripCtx == nil {
		return nil
	}
	return domain.EffectiveGripSnapshot(gripCtx.Overrides[furnitureInstanceID], gripCtx.Snapshot)
}

// releaseGripGoverned reports whether any unit's effective recipe declares a
// grip whose production results the release resolve must carry (gola or
// rebase). Handle is the baseline; a project without a grip governs nothing.
func releaseGripGoverned(gripCtx *releaseGripContext, items []domain.DesignRevisionItem) bool {
	if gripCtx == nil {
		return false
	}
	for _, item := range items {
		snapshot := gripCtx.effectiveReleaseSnapshot(item.FurnitureInstanceID)
		if snapshot == nil {
			continue
		}
		for _, recipe := range snapshot.Recipes {
			if recipe.Mode != domain.GripModeHandle || recipe.LegacyBottomGola {
				return true
			}
		}
	}
	return false
}

// preflightBlockedByOpeningRelease derives the honest BLOCKED verdict from
// the #1305 opening synthesis: same scope, same revision, one issue carrying
// the design-level blocker and the underlying reason (an opening belongs to
// the whole design, not to one furniture instance).
func preflightBlockedByOpeningRelease(ready *domain.ManufacturingPreflightResult, reason error) *domain.ManufacturingPreflightResult {
	blocked := &domain.ManufacturingPreflightResult{
		DesignRevisionID: ready.DesignRevisionID,
		Scope:            ready.Scope,
		Status:           domain.ManufacturingPreflightBlocked,
		Items:            ready.Items,
	}
	message := "el diseño declara una apertura (gola/rebase) que no puede resolverse completamente para producción"
	if reason != nil {
		message += ": " + reason.Error()
	}
	blocked.Issues = append(blocked.Issues, domain.ManufacturingPreflightIssue{
		Code:    domain.PreflightIssueOpeningReleaseUnresolved,
		Message: message,
	})
	return blocked
}

// resolveReleaseOpenings synthesizes the per-furniture opening resolution
// the release consumes (#1305→#1532): the unit's effective frozen recipe
// (override, else the project snapshot) produces the v2 fronts (EdgeGrips),
// the member hardware and the body modifiers from the FROZEN profiles, and
// the BOM resolves with the same rules as the quote — the top run plus one
// between-profile run per between edge of the unit's stack. The first
// incomplete resolution fails the whole gate with an actionable reason:
// fronts at definition dimensions or missing member demand can never freeze.
//
// #1584: the top gola runs across furniture reach production too. A quoted
// release replays the runs the quote froze (frozenRuns non-nil, possibly
// empty: production buys what was sold); a quote-less release detects them
// from the revision items (transform, room and breaks). Run members drop
// their own top lines and the anchor carries the run's lines — the same
// derivation the quote runs (designGripRuns + ResolveGripRunBOM).
func (s *PostgresStore) resolveReleaseOpenings(ctx context.Context, gripCtx *releaseGripContext, items []domain.DesignRevisionItem, catalog domain.Catalog, frozenRuns []domain.QuoteCommercialGripRun) (map[string]engine.ReleaseUnitOpening, error) {
	openings := make(map[string]engine.ReleaseUnitOpening, len(items))
	type golaUnit struct {
		interiorWidth int
		placement     engine.OpeningGripPlacement
		recipe        *domain.GripSnapshotRecipe
	}
	golaUnits := map[string]golaUnit{}
	runStates := []designOpeningUnitState{}
	for _, item := range items {
		snapshot := gripCtx.effectiveReleaseSnapshot(item.FurnitureInstanceID)
		if snapshot == nil || domain.ValidateGripSnapshotShape(snapshot) != nil {
			continue
		}
		ftype := catalogModuleType(catalog, item.FurnitureDefinitionID)
		recipe, recipeErr := snapshot.GripRecipeFor(ftype)
		if recipeErr != nil || recipe == nil || recipe.Mode != domain.GripModeGola {
			continue
		}
		widthMm, heightMm, ok := releaseOpeningDims(item)
		dims := domain.CommercialDimsFromParameters(item.Parameters)
		if !ok || dims == nil {
			continue
		}
		if applies, err := unitTakesGrip(catalog, item.FurnitureDefinitionID, widthMm, heightMm, dims.DepthMm, item.MaterialChoices, item.Parameters); err == nil && !applies {
			continue // #1723: no front, no seat in a run
		}
		placement, err := releaseGripPlacement(catalog, item, recipe, widthMm, heightMm, dims.DepthMm)
		if err != nil {
			continue
		}
		unit := designOpeningUnit{
			FurnitureInstanceID: item.FurnitureInstanceID, FurnitureDefinitionID: item.FurnitureDefinitionID,
			Parameters: item.Parameters, MaterialChoices: item.MaterialChoices,
			Transform: item.Transform, RoomID: item.RoomID, GripRunBreaks: item.GripRunBreaks,
		}
		golaUnits[item.FurnitureInstanceID] = golaUnit{
			interiorWidth: releaseOpeningInteriorWidth(item.FurnitureDefinitionID, widthMm, catalog),
			placement:     placement, recipe: recipe,
		}
		runStates = append(runStates, designOpeningUnitState{
			unit: unit, furnitureType: ftype, recipe: recipe, dims: dims, placement: placement,
			sideThickness: openingQuoteSideThickness(unit, catalog),
		})
	}
	runOf := map[string]engine.GripRun{}
	for _, run := range designGripRuns(runStates, frozenRuns) {
		for _, member := range run.MemberIDs {
			runOf[member] = run
		}
	}
	for _, item := range items {
		snapshot := gripCtx.effectiveReleaseSnapshot(item.FurnitureInstanceID)
		if snapshot == nil {
			continue
		}
		if err := domain.ValidateGripSnapshotShape(snapshot); err != nil {
			return nil, fmt.Errorf("la copia congelada del agarre de %s no se puede usar: %s", item.FurnitureInstanceID, err.Error())
		}
		ftype := catalogModuleType(catalog, item.FurnitureDefinitionID)
		recipe, recipeErr := snapshot.GripRecipeFor(ftype)
		if recipeErr != nil {
			return nil, fmt.Errorf("el agarre de %s no se puede resolver: %s", item.FurnitureInstanceID, recipeErr.Error())
		}
		if recipe == nil || recipe.Mode == domain.GripModeHandle {
			continue
		}
		widthMm, heightMm, ok := releaseOpeningDims(item)
		if !ok {
			return nil, fmt.Errorf("la apertura no puede resolverse sin dimensiones explícitas para %s", item.FurnitureInstanceID)
		}
		// #1723: a furniture without door or drawer fronts releases as if it
		// had no grip.
		var unitDepthMm int
		if dims := domain.CommercialDimsFromParameters(item.Parameters); dims != nil {
			unitDepthMm = dims.DepthMm
		}
		applies, appliesErr := unitTakesGrip(catalog, item.FurnitureDefinitionID, widthMm, heightMm, unitDepthMm, item.MaterialChoices, item.Parameters)
		if appliesErr != nil {
			return nil, fmt.Errorf("los frentes de %s no se pueden leer: %s", item.FurnitureInstanceID, appliesErr.Error())
		}
		if !applies {
			continue
		}
		fronts, frontsErr := engine.ProjectGripFronts(recipe)
		if frontsErr != nil {
			return nil, fmt.Errorf("el agarre de %s no se puede resolver: %s", item.FurnitureInstanceID, frontsErr.Message)
		}
		if len(fronts) == 0 {
			continue
		}
		modifiers, modErr := engine.ResolveProjectGripModifiers(recipe)
		if modErr != nil {
			return nil, fmt.Errorf("los efectos declarados del agarre de %s no pueden resolverse (%s)", item.FurnitureInstanceID, modErr.Code)
		}
		// A rebase recipe has no profiles and no hardware: fronts only, no
		// BOM section and no member demand (the truthful absence).
		var lines []engine.OpeningResolvedBOMLine
		if recipe.Mode == domain.GripModeGola {
			dims := domain.CommercialDimsFromParameters(item.Parameters)
			var depthMm int
			if dims != nil {
				depthMm = dims.DepthMm
			}
			interiorWidth := releaseOpeningInteriorWidth(item.FurnitureDefinitionID, widthMm, catalog)
			placement, err := releaseGripPlacement(catalog, item, recipe, widthMm, heightMm, depthMm)
			if err != nil {
				return nil, err
			}
			run, inRun := runOf[item.FurnitureInstanceID]
			if inRun {
				// The run buys this member's top profile (§15.6).
				placement.TopGrip = false
			}
			resolvedLines, bomErr := engine.ResolveProjectGripBOM(engine.ProjectGripBOMInput{
				CabinetInteriorWidthMm: interiorWidth,
				Ends:                   engine.OpeningBOMDefaultEnds,
				Top:                    frozenBOMProfile(recipe.TopProfile),
				Between:                frozenBOMProfile(recipe.BetweenProfile),
				Bottom:                 frozenBOMProfile(recipe.BottomProfile),
				Placement:              placement,
			})
			if bomErr != nil {
				return nil, fmt.Errorf("el BOM de la apertura no puede resolverse (%s) para %s", bomErr.Code, item.FurnitureInstanceID)
			}
			lines = resolvedLines
			if inRun && run.MemberIDs[0] == item.FurnitureInstanceID {
				runBOM, runErr := engine.ResolveGripRunBOM(run.LengthMm, frozenBOMProfile(recipe.TopProfile),
					engine.GripRunEnds{FirstCorner: run.FirstEndCorner, LastCorner: run.LastEndCorner, Single: len(run.MemberIDs) == 1, CornerPieceEnd: run.CornerPieceEnd})
				if runErr != nil {
					return nil, fmt.Errorf("la corrida de gola %s no puede resolverse (%s)", run.RunID, runErr.Code)
				}
				lines = append(lines, runBOM.Lines...)
			}
		}
		members := engine.ProjectGripRecipeMembers(recipe)
		openings[item.FurnitureInstanceID] = engine.ReleaseUnitOpening{
			Fronts:    fronts,
			Members:   members,
			Modifiers: modifiers,
			BOMLines:  lines,
		}
	}
	return openings, nil
}

// releaseGripPlacement resolves the unit's stack grip distribution (#1706) —
// the same stack the BOM-side derivation reads: whether the top profile
// mounts and which between edges carry the between profile.
func releaseGripPlacement(catalog domain.Catalog, item domain.DesignRevisionItem, recipe *domain.GripSnapshotRecipe, widthMm, heightMm, depthMm int) (engine.OpeningGripPlacement, error) {
	var module *domain.Module
	for i := range catalog.Modules {
		if catalog.Modules[i].ID == item.FurnitureDefinitionID {
			module = &catalog.Modules[i]
			break
		}
	}
	if module == nil {
		return engine.OpeningGripPlacement{}, fmt.Errorf("la definición %s del mueble %s no existe en el catálogo congelado", item.FurnitureDefinitionID, item.FurnitureInstanceID)
	}
	grips, gripsErr := engine.ProjectGripEdgeGrips(recipe)
	if gripsErr != nil {
		return engine.OpeningGripPlacement{}, fmt.Errorf("el agarre de %s no se puede resolver: %s", item.FurnitureInstanceID, gripsErr.Message)
	}
	stack, stackErr := engine.OpeningFrontStackReport(*module, catalog, engine.LayoutDims{
		WidthMm: widthMm, HeightMm: heightMm, DepthMm: depthMm,
	}, item.MaterialChoices, grips)
	if stackErr != nil {
		return engine.OpeningGripPlacement{}, fmt.Errorf("la pila de frentes de %s no se puede leer: %s", item.FurnitureInstanceID, stackErr.Error())
	}
	if stack == nil {
		// #1723: no front rows, nothing mounts.
		return engine.OpeningGripPlacement{}, nil
	}
	return engine.OpeningGripPlacementFor(len(stack.Rows)), nil
}

func releaseOpeningDims(item domain.DesignRevisionItem) (int, int, bool) {
	width, ok := item.Parameters["widthMm"].(float64)
	if !ok || width <= 0 {
		return 0, 0, false
	}
	height, ok := item.Parameters["heightMm"].(float64)
	if !ok || height <= 0 {
		return 0, 0, false
	}
	return int(width), int(height), true
}

// releaseOpeningInteriorWidth mirrors openingQuoteInteriorWidth: the run
// input from the unit's structure (commercial width minus the two lateral
// panels); 0 = underivable body context — reported truthfully by the
// engine, never guessed here.
func releaseOpeningInteriorWidth(furnitureDefinitionID string, widthMm int, catalog domain.Catalog) int {
	if furnitureDefinitionID == "" {
		return 0
	}
	for _, module := range catalog.Modules {
		if module.ID != furnitureDefinitionID || module.StructureID == "" {
			continue
		}
		for _, structure := range catalog.Structures {
			if structure.ID != module.StructureID {
				continue
			}
			if thickness, ok := engine.StructureSidePanelThicknessMm(structure, catalog); ok {
				if interior := widthMm - 2*thickness; interior > 0 {
					return interior
				}
			}
		}
		break
	}
	return 0
}

// preflightBlockedBySnapshotResolution derives the honest BLOCKED verdict from
// a typed resolution failure: same scope, same revision, one issue carrying
// the physical identities and the business-safe reason (#727). The failing
// unit's item-level verdict flips to blocked so per-unit projections stay
// coherent with the collection verdict.
func preflightBlockedBySnapshotResolution(ready *domain.ManufacturingPreflightResult, err error) *domain.ManufacturingPreflightResult {
	blocked := &domain.ManufacturingPreflightResult{
		DesignRevisionID: ready.DesignRevisionID,
		Scope:            ready.Scope,
		Status:           domain.ManufacturingPreflightBlocked,
		Items:            ready.Items,
	}
	var failure *domain.ReleaseUnitResolutionFailure
	if !errors.As(err, &failure) {
		blocked.Issues = append(blocked.Issues, domain.ManufacturingPreflightIssue{
			Code:    domain.PreflightIssueSnapshotResolution,
			Message: "la revisión no puede resolverse para fabricación",
		})
		return blocked
	}
	issue := domain.ManufacturingPreflightIssue{
		Code:                  domain.PreflightIssueSnapshotResolution,
		FurnitureInstanceID:   failure.FurnitureInstanceID,
		FurnitureDefinitionID: failure.FurnitureDefinitionID,
		Message:               failure.Reason,
	}
	blocked.Issues = append(blocked.Issues, issue)
	for i := range blocked.Items {
		if blocked.Items[i].FurnitureInstanceID == failure.FurnitureInstanceID {
			blocked.Items[i].Status = domain.ManufacturingPreflightItemBlocked
			blocked.Items[i].Issues = append(blocked.Items[i].Issues, issue)
			break
		}
	}
	return blocked
}

// enforceProductionGates is the ONE authoritative gate chain shared by the
// release command and the #502 production approval: exact accepted commercial
// baseline (when pinned), reconciliation commercial gate over the exact pair
// (#393/#394 — the server always recomputes) and the authoritative
// manufacturing readiness (preflight + release snapshot resolution, #727) of
// the organization catalog (§§12–17). Any verdict rejects the whole command
// with the typed domain error the HTTP layer maps to structured 409 blockers.
// ordered is the order a factory releases for a store, nil for an own project:
// the units are then resolved as the products of that factory (#456).
func (s *PostgresStore) enforceProductionGates(ctx context.Context, projectOrgID, projectID, quoteRevisionID, designRevisionID string, ordered *releaseOrder) (*releaseGateOutcome, error) {
	// 1. Commercial baseline: exact, same-project, accepted. A draft or
	// superseded quote never grounds production. An order keeps the quote the
	// factory accepted, also when the store accepts another one afterwards.
	if quoteRevisionID != "" && ordered == nil {
		if err := s.validateQuoteRevisionBaseline(ctx, projectID, quoteRevisionID); err != nil {
			return nil, err
		}
	}

	// 2. Immutable snapshot items: preflight and fingerprint inputs.
	items, err := s.ListDesignRevisionItems(ctx, designRevisionID)
	if err != nil {
		return nil, err
	}

	// 3. Reconciliation commercial gate over the exact revisions: a client
	// "no conflict" claim is never input (§§13–§15).
	if quoteRevisionID != "" {
		inputs, err := s.loadReconciliationInputs(ctx, projectID, quoteRevisionID, designRevisionID)
		if err != nil {
			// Reconciliation parses the immutable commercial snapshot before
			// manufacturing loads its per-unit authority. If that parse fails,
			// classify malformed quoted base truth through the same typed
			// blocker the preflight/release resolver uses. Preserve errors from
			// unrelated design snapshots instead of mislabeling them.
			if errors.Is(err, domain.ErrInvalidRevisionSnapshot) {
				if _, baseErr := s.loadReleaseBaseAuthority(ctx, quoteRevisionID, items); baseErr != nil {
					var frozen *domain.FrozenBaseContextError
					if errors.As(baseErr, &frozen) {
						return nil, baseErr
					}
				}
			}
			return nil, err
		}
		reconciliation, err := domain.Reconcile(inputs.Quote, inputs.Design)
		if err != nil {
			return nil, err
		}
		classification, err := domain.ClassifyReconciliation(reconciliation)
		if err != nil {
			return nil, err
		}
		if err := domain.EvaluateReleaseCommercialGate(classification); err != nil {
			return nil, err
		}
	}

	// 4. Manufacturing readiness: authoritative preflight + release snapshot
	// resolution (#727 parity — the gate cannot present as ready a revision
	// whose exact snapshot would fail to resolve) under the frozen base
	// authority of the exact quote (#830).
	if ordered != nil {
		factoryItems, err := s.orderedReleaseItems(ctx, designRevisionID, ordered, items)
		if err != nil {
			return nil, err
		}
		outcome, err := s.evaluateReleaseManufacturingReadiness(ctx, projectOrgID, designRevisionID, quoteRevisionID, factoryItems, ordered)
		if err != nil {
			return nil, err
		}
		// The fingerprint stays on the items of the design, as its staleness.
		outcome.items = items
		return outcome, nil
	}
	return s.evaluateReleaseManufacturingReadiness(ctx, projectOrgID, designRevisionID, quoteRevisionID, items, nil)
}

// validateQuoteRevisionBaseline enforces the commercial baseline contract
// shared by the release command, the production approval and the quoted
// preflight (#830): the exact QuoteRevision must exist, belong to the same
// project and be accepted. Cross-project and missing are their typed domain
// errors, never a uniform 404 here (the callers own that policy).
func (s *PostgresStore) validateQuoteRevisionBaseline(ctx context.Context, projectID, quoteRevisionID string) error {
	const quoteStatusAccepted = "accepted"
	var qrProjectID, qrStatus string
	err := s.db(ctx).QueryRow(ctx, `
		SELECT project_id, status FROM quote_revisions WHERE id = $1
	`, quoteRevisionID).Scan(&qrProjectID, &qrStatus)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return domain.ErrQuoteRevisionNotFound
		}
		return err
	}
	if qrProjectID != projectID {
		return domain.ErrCrossProjectRelease
	}
	if qrStatus != quoteStatusAccepted {
		return domain.ErrReleaseQuoteNotAccepted
	}
	return nil
}

// EvaluateDesignRevisionPreflight (#502 / WEB-DT-3, #830) evaluates the exact
// same authoritative release manufacturing preflight that gates
// CreateProductionRelease — read-only, over the immutable revision snapshot
// and the organization catalog. quoteRevisionID is the explicit commercial
// baseline the release would pin: when present it is validated exactly like
// the release command (same project, accepted) and its frozen per-unit base
// contexts govern the resolution — the same authority, never an implicit
// "latest accepted quote". Empty keeps the quote-less policy. There is
// deliberately no second engine: the same loaders, the same domain function,
// the same verdict a release command would enforce. Nothing is persisted and
// no release is created.
func (s *PostgresStore) EvaluateDesignRevisionPreflight(ctx context.Context, designID, revisionID, quoteRevisionID string) (*domain.ManufacturingPreflightResult, error) {
	if !isValidUUID(designID) || !isValidUUID(revisionID) {
		return nil, domain.ErrInvalidReleaseCommand
	}
	if quoteRevisionID != "" && !isValidUUID(quoteRevisionID) {
		return nil, domain.ErrInvalidReleaseCommand
	}
	if transactionFromContext(ctx) == nil {
		actor, ok := TenantActorFromCtx(ctx)
		if !ok {
			return nil, ErrInvalidTenantActor
		}
		var result *domain.ManufacturingPreflightResult
		err := s.WithinTenantTx(WithConsistentCatalogTx(ctx), actor, func(txCtx context.Context) error {
			var err error
			result, err = s.EvaluateDesignRevisionPreflight(txCtx, designID, revisionID, quoteRevisionID)
			return err
		})
		return result, err
	}
	if err := verifyConsistentCatalogTx(ctx, transactionFromContext(ctx)); err != nil {
		return nil, err
	}

	// 1. Load the exact revision pinned to its design (cross-design answers
	// the uniform revision 404, mirroring GetDesignRevision semantics) and
	// resolve the owning organization for the catalog lookup.
	var drDesignID, drProjectID, projectOrgID string
	err := s.db(ctx).QueryRow(ctx, `
		SELECT design_id::text, project_id, organization_id::text
		FROM design_revisions WHERE id = $1
	`, revisionID).Scan(&drDesignID, &drProjectID, &projectOrgID)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, domain.ErrDesignRevisionNotFound
		}
		return nil, err
	}
	if drDesignID != designID {
		return nil, domain.ErrDesignRevisionNotFound
	}

	// 1b. Exact commercial baseline (#830): the quoted preflight enforces the
	// same baseline contract the release command enforces, so its verdict can
	// never diverge from the release it previews. A factory previews the project
	// of a store by the quote of the order it accepted (#456).
	ordered, err := s.releaseOrderOf(ctx, drProjectID, projectOrgID)
	if err != nil {
		return nil, err
	}
	if ordered != nil {
		if quoteRevisionID != "" && quoteRevisionID != ordered.QuoteRevisionID {
			return nil, domain.ErrReleaseOrderQuote
		}
		quoteRevisionID, projectOrgID = ordered.QuoteRevisionID, ordered.FactoryID
	} else if quoteRevisionID != "" {
		if err := s.validateQuoteRevisionBaseline(ctx, drProjectID, quoteRevisionID); err != nil {
			return nil, err
		}
	}

	// 2. Immutable snapshot items: the exact preflight inputs a release
	// would validate.
	items, err := s.ListDesignRevisionItems(ctx, revisionID)
	if err != nil {
		return nil, err
	}

	// 3-4. The ONE authoritative verdict, extended with the release snapshot
	// resolution (#727 parity) and the frozen base authority (#830): the
	// preflight may not report READY for a revision whose exact snapshot
	// would fail to resolve at release time. RLS scopes the revision read to
	// the organizations that can access the project, so a foreign revision
	// never reaches this point. Every blocked verdict (manufacturing issues,
	// unresolvable snapshot, frozen base authority) is a RESULT, not an
	// error — the read-only evaluation answers with the authoritative verdict.
	if ordered != nil {
		if items, err = s.orderedReleaseItems(ctx, revisionID, ordered, items); err != nil {
			return nil, err
		}
	}
	outcome, err := s.evaluateReleaseManufacturingReadiness(ctx, projectOrgID, revisionID, quoteRevisionID, items, ordered)
	if err != nil {
		var blocked *domain.ReleasePreflightBlockedError
		if errors.As(err, &blocked) {
			return blocked.Result, nil
		}
		var frozen *domain.FrozenBaseContextError
		if errors.As(err, &frozen) {
			return outcome.preflight, nil
		}
		if errors.Is(err, ErrReleaseSnapshotResolution) {
			return outcome.preflight, nil
		}
		return nil, err
	}
	return outcome.preflight, nil
}

// loadSelectedMaterialIDs checks membership only: role/kind resolution remains
// owned by the manufacturing resolver. Explicit project ownership also scopes
// shared-project reads; no ambient organization override or client authority.
func (s *PostgresStore) loadSelectedMaterialIDs(ctx context.Context, organizationID string, items []domain.DesignRevisionItem) (map[string]bool, error) {
	selected := make(map[string]bool)
	for _, item := range items {
		for _, id := range item.MaterialChoices {
			if id != "" {
				selected[id] = true
			}
		}
	}
	found := make(map[string]bool)
	if len(selected) == 0 {
		return found, nil
	}
	ids := make([]string, 0, len(selected))
	for id := range selected {
		ids = append(ids, id)
	}
	rows, err := s.db(ctx).Query(ctx, `
		SELECT id::text FROM material_boards WHERE organization_id = $1 AND id::text = ANY($2)
		UNION ALL
		SELECT id::text FROM hardwares WHERE organization_id = $1 AND id::text = ANY($2)
		UNION ALL
		SELECT id::text FROM edge_bands WHERE organization_id = $1 AND id::text = ANY($2)
		UNION ALL
		SELECT id::text FROM agregados WHERE organization_id = $1 AND id::text = ANY($2)
	`, organizationID, ids)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		found[id] = true
	}
	return found, rows.Err()
}

// loadReferencedFurnitureDefinitionParameters loads the persisted parameter
// contracts for exactly the definitions the revision references. A definition
// whose contract fails to decode fail-closes its items (ContractInvalid)
// instead of blocking unrelated catalog rows or being skipped silently.
func (s *PostgresStore) loadReferencedFurnitureDefinitionParameters(ctx context.Context, organizationID string, items []domain.DesignRevisionItem) (map[string]domain.FurnitureDefinitionParameters, error) {
	referenced := make(map[string]bool, len(items))
	for _, item := range items {
		if item.FurnitureDefinitionID != "" {
			referenced[item.FurnitureDefinitionID] = true
		}
	}
	definitions := make(map[string]domain.FurnitureDefinitionParameters, len(referenced))
	if len(referenced) == 0 {
		return definitions, nil
	}

	rows, err := s.db(ctx).Query(ctx, `
		SELECT id::text, parameter_definitions
		FROM modules
		WHERE organization_id = $1
	`, organizationID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	raw := make(map[string][]byte, len(referenced))
	for rows.Next() {
		var id string
		var parameterJSON []byte
		if err := rows.Scan(&id, &parameterJSON); err != nil {
			return nil, err
		}
		if referenced[id] {
			raw[id] = parameterJSON
		}
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}

	for id := range referenced {
		parameterJSON, found := raw[id]
		if !found {
			continue // absent definition: preflight reports missing_definition
		}
		decoded, err := domain.DecodeFurnitureParameterDefinitions(parameterJSON, domain.FurnitureParameterDefinitionBoundaryPersisted)
		if err != nil {
			definitions[id] = domain.FurnitureDefinitionParameters{ContractInvalid: true}
			continue
		}
		definitions[id] = domain.FurnitureDefinitionParameters{ParameterDefinitions: decoded}
	}
	return definitions, nil
}

// productionReleaseColumns derives design_revision_number and the parent
// design id from the pinned revision row (the release table stores only the
// exact ids — §6).
const productionReleaseColumns = `
	pr.id, pr.organization_id, pr.project_id, pr.release_number,
	pr.design_revision_id, dr.design_id::text, dr.revision_number, COALESCE(pr.quote_revision_id::text, ''),
	pr.manufacturing_fingerprint, pr.status, pr.released_by::text, pr.released_at`

const productionReleaseFrom = `
	FROM production_releases pr
	JOIN design_revisions dr ON dr.id = pr.design_revision_id`

func scanProductionRelease(row pgx.Row) (*domain.ProductionRelease, error) {
	var r domain.ProductionRelease
	if err := row.Scan(
		&r.ID, &r.OrganizationID, &r.ProjectID, &r.ReleaseNumber,
		&r.DesignRevisionID, &r.DesignID, &r.DesignRevisionNumber, &r.QuoteRevisionID,
		&r.ManufacturingFingerprint, &r.Status, &r.ReleasedBy, &r.ReleasedAt,
	); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, domain.ErrReleaseNotFound
		}
		return nil, err
	}
	return &r, nil
}

// ListProjectProductionReleases returns the project's releases (newest first)
// with their derived staleness projection.
func (s *PostgresStore) ListProjectProductionReleases(ctx context.Context, projectID string) ([]ProductionReleaseReadback, error) {
	if !isValidUUID(projectID) {
		return nil, domain.ErrInvalidReleaseCommand
	}
	if _, err := s.loadProjectOrganization(ctx, projectID); err != nil {
		return nil, err
	}

	rows, err := s.db(ctx).Query(ctx, `
		SELECT `+productionReleaseColumns+productionReleaseFrom+`
		WHERE pr.project_id = $1
		ORDER BY pr.release_number DESC
	`, projectID)
	if err != nil {
		return nil, err
	}

	// Buffer every release row BEFORE deriving staleness: the staleness
	// projection issues its own queries, and issuing them while this rows
	// cursor is still open would collide on the pooled connection ("conn
	// busy").
	releases := make([]domain.ProductionRelease, 0, 8)
	for rows.Next() {
		release, err := scanProductionRelease(rows)
		if err != nil {
			rows.Close()
			return nil, err
		}
		releases = append(releases, *release)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return nil, err
	}
	rows.Close()

	readbacks := make([]ProductionReleaseReadback, 0, len(releases))
	for _, release := range releases {
		staleness, err := s.releaseStaleness(ctx, release, "")
		if err != nil {
			return nil, err
		}
		readbacks = append(readbacks, ProductionReleaseReadback{Release: release, Staleness: *staleness})
	}
	return readbacks, nil
}

// GetProjectProductionRelease returns one exact release with its staleness
// projection. Missing and cross-project are the same 404 (uniform with the
// digital-thread negative-proof policy).
func (s *PostgresStore) GetProjectProductionRelease(ctx context.Context, projectID, releaseID string) (*ProductionReleaseReadback, error) {
	if !isValidUUID(projectID) || !isValidUUID(releaseID) {
		return nil, domain.ErrInvalidReleaseCommand
	}
	if _, err := s.loadProjectOrganization(ctx, projectID); err != nil {
		return nil, err
	}

	release, err := scanProductionRelease(s.db(ctx).QueryRow(ctx, `
		SELECT `+productionReleaseColumns+productionReleaseFrom+`
		WHERE pr.id = $1 AND pr.project_id = $2
	`, releaseID, projectID))
	if err != nil {
		if errors.Is(err, domain.ErrReleaseNotFound) {
			return nil, domain.ErrReleaseNotFound
		}
		return nil, err
	}

	staleness, err := s.releaseStaleness(ctx, *release, "")
	if err != nil {
		return nil, err
	}
	return &ProductionReleaseReadback{Release: *release, Staleness: *staleness}, nil
}

// loadProjectOrganization verifies the project is visible under tenant RLS.
func (s *PostgresStore) loadProjectOrganization(ctx context.Context, projectID string) (string, error) {
	var orgID string
	if err := s.db(ctx).QueryRow(ctx, `
		SELECT organization_id FROM projects WHERE id = $1
	`, projectID).Scan(&orgID); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return "", domain.ErrDesignNotFound
		}
		return "", err
	}
	return orgID, nil
}

// releaseStaleness derives the §24 projection: compare the release's pinned
// fingerprint with the fingerprint of the latest revision of the same design.
// Fingerprint comparison — not revision numbers — decides manufacturing
// staleness, so a spatial-only newer revision does NOT flag the release stale
// (§25). Read-only: the release row itself is never touched.
func (s *PostgresStore) releaseStaleness(ctx context.Context, release domain.ProductionRelease, knownDesignID string) (*domain.ProductionReleaseStaleness, error) {
	designID := knownDesignID
	if designID == "" {
		if err := s.db(ctx).QueryRow(ctx, `
			SELECT design_id::text FROM design_revisions WHERE id = $1
		`, release.DesignRevisionID).Scan(&designID); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return nil, domain.ErrDesignRevisionNotFound
			}
			return nil, err
		}
	}

	var latestID string
	var latestNumber int
	err := s.db(ctx).QueryRow(ctx, `
		SELECT id::text, revision_number
		FROM design_revisions
		WHERE design_id = $1
		ORDER BY revision_number DESC
		LIMIT 1
	`, designID).Scan(&latestID, &latestNumber)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, domain.ErrDesignRevisionNotFound
		}
		return nil, err
	}

	staleness := &domain.ProductionReleaseStaleness{
		CurrentDesignRevisionID:     latestID,
		CurrentDesignRevisionNumber: latestNumber,
	}
	if latestID == release.DesignRevisionID {
		return staleness, nil
	}

	latestItems, err := s.ListDesignRevisionItems(ctx, latestID)
	if err != nil {
		return nil, err
	}
	latestFingerprint, err := domain.ManufacturingFingerprint(latestItems)
	if err != nil {
		return nil, err
	}
	staleness.ManufacturingStale = latestFingerprint != release.ManufacturingFingerprint
	return staleness, nil
}

// GetContextualProductionRelease finds the exact ProductionRelease whose
// immutable pins match the selected design revision (and quote revision when
// pinned). It returns nil without error when no release matches the context.
func (s *PostgresStore) GetContextualProductionRelease(ctx context.Context, projectID, designRevisionID, quoteRevisionID string) (*domain.ProductionRelease, error) {
	if !isValidUUID(projectID) || !isValidUUID(designRevisionID) {
		return nil, domain.ErrInvalidReleaseCommand
	}
	if quoteRevisionID != "" && !isValidUUID(quoteRevisionID) {
		return nil, domain.ErrInvalidReleaseCommand
	}

	var query string
	var args []any
	if quoteRevisionID != "" {
		query = `
			SELECT ` + productionReleaseColumns + productionReleaseFrom + `
			WHERE pr.project_id = $1
			  AND pr.design_revision_id = $2
			  AND (pr.quote_revision_id = $3::uuid OR pr.quote_revision_id IS NULL)
			ORDER BY CASE WHEN pr.quote_revision_id = $3::uuid THEN 0 ELSE 1 END, pr.release_number DESC
			LIMIT 1
		`
		args = []any{projectID, designRevisionID, quoteRevisionID}
	} else {
		query = `
			SELECT ` + productionReleaseColumns + productionReleaseFrom + `
			WHERE pr.project_id = $1
			  AND pr.design_revision_id = $2
			  AND pr.quote_revision_id IS NULL
			ORDER BY pr.release_number DESC
			LIMIT 1
		`
		args = []any{projectID, designRevisionID}
	}

	release, err := scanProductionRelease(s.db(ctx).QueryRow(ctx, query, args...))
	if err != nil {
		if errors.Is(err, domain.ErrReleaseNotFound) {
			return nil, nil
		}
		return nil, err
	}
	return release, nil
}

// loadQuotedReleaseGripRuns reads the gola runs the governing quote froze
// (#1584 §15.6). Never nil: a quote without runs (or frozen before #1584)
// releases each furniture's own top profile, exactly as it was priced.
func (s *PostgresStore) loadQuotedReleaseGripRuns(ctx context.Context, quoteRevisionID string) ([]domain.QuoteCommercialGripRun, error) {
	var payload []byte
	if err := s.db(ctx).QueryRow(ctx, `SELECT commercial_snapshot FROM quote_revisions WHERE id = $1`, quoteRevisionID).Scan(&payload); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, domain.ErrQuoteRevisionNotFound
		}
		return nil, err
	}
	snapshot, err := parseQuoteCommercialSnapshot(payload)
	if err != nil || snapshot == nil || len(snapshot.GripRuns) == 0 {
		return []domain.QuoteCommercialGripRun{}, nil
	}
	return append([]domain.QuoteCommercialGripRun{}, snapshot.GripRuns...), nil
}
