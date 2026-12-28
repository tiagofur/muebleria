package storage

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/domain/engine"
)

// #682: labels of one exact ProductionRelease. Everything a label says comes
// from the frozen snapshot; the current catalog, project and design are never
// consulted, so a reprint of P1 says the same after any later change.

// ReleaseLabelContext freezes what a label prints besides the manufacturing
// content: names people read on the floor and where each unit goes. Additive
// optional section of the snapshot; older releases lack it.
type ReleaseLabelContext struct {
	ProjectName  string                             `json:"projectName"`
	CustomerName string                             `json:"customerName,omitempty"`
	Materials    map[string]string                  `json:"materials,omitempty"`
	EdgeBands    map[string]ReleaseLabelEdgeBand    `json:"edgeBands,omitempty"`
	Units        map[string]ReleaseLabelUnitContext `json:"units,omitempty"`
}

type ReleaseLabelEdgeBand struct {
	Name        string  `json:"name"`
	ThicknessMm float64 `json:"thicknessMm"`
}

type ReleaseLabelUnitContext struct {
	ProjectItemID string `json:"projectItemId,omitempty"`
	SpaceName     string `json:"spaceName,omitempty"`
	WallName      string `json:"wallName,omitempty"`
}

// ReleaseLabelContent is the frozen part of the labels: its hash identifies
// what was printed.
type ReleaseLabelContent struct {
	LabelSchemaVersion int
	ProjectName        string
	CustomerName       string
	Demand             ReleaseCuttingDemandView
	Units              []ReleaseLabelUnit
}

type ReleaseLabelUnit struct {
	FurnitureInstanceID string
	UnitID              string
	Context             ReleaseLabelUnitContext
	HardwareCount       float64
	Pieces              []ReleaseLabelPiece
}

type ReleaseLabelPiece struct {
	PartID          string
	PartInstanceIDs []string
	CncRequired     bool
	MaterialName    string
	EdgeBand        ReleaseLabelEdgeBand
}

// ReleaseLabelsView adds the current standing of the release and its prints.
type ReleaseLabelsView struct {
	Content              ReleaseLabelContent
	ContentSHA256        string
	State                domain.ReleaseLabelState
	CurrentReleaseNumber int
	WorkStatus           domain.ReleaseWorkStatus
	Releases             []ReleaseLabelRef
	Prints               []ReleaseLabelPrint
}

type ReleaseLabelRef struct {
	ReleaseID     string
	ReleaseNumber int
}

// ReleaseLabelPrint is one durable print receipt.
type ReleaseLabelPrint struct {
	PrintNumber    int
	Kind           domain.ReleaseLabelKind
	Format         domain.ReleaseLabelFormat
	LabelCount     int
	ReprintedCount int
	ContentSHA256  string
	State          domain.ReleaseLabelState
	PrintedByName  string
	PrintedAt      time.Time
}

// RecordReleaseLabelPrintCommand records one print of exact labels.
type RecordReleaseLabelPrintCommand struct {
	ProjectID   string
	ReleaseID   string
	Kind        domain.ReleaseLabelKind
	Format      domain.ReleaseLabelFormat
	LabelIDs    []string
	ActorUserID string
	ActorName   string
}

// ReleaseLabelScan is what one printed identity resolves to.
type ReleaseLabelScan struct {
	LabelID              string
	Kind                 domain.ReleaseLabelKind
	ReleaseID            string
	ReleaseNumber        int
	DesignRevisionNumber int
	State                domain.ReleaseLabelState
	CurrentReleaseNumber int
	WorkStatus           domain.ReleaseWorkStatus
	Description          string
	// ExecutionStatus is empty while the workshop has no execution for it.
	ExecutionStatus string
	// Notice says why the label must not advance work; "" when it may.
	Notice string
}

// freezeReleaseLabelContext reads the names on the release transaction.
func (s *PostgresStore) freezeReleaseLabelContext(ctx context.Context, projectID string, units []engine.ResolvedReleaseUnit, catalog domain.Catalog) (*ReleaseLabelContext, error) {
	frozen := &ReleaseLabelContext{
		Materials: map[string]string{}, EdgeBands: map[string]ReleaseLabelEdgeBand{}, Units: map[string]ReleaseLabelUnitContext{},
	}
	var layout []byte
	if err := s.db(ctx).QueryRow(ctx, `
		SELECT p.name, COALESCE(c.name, ''), COALESCE(p.kitchen_layout, 'null'::jsonb)
		FROM projects p LEFT JOIN customers c ON c.id = p.customer_id
		WHERE p.id = $1`, projectID).Scan(&frozen.ProjectName, &frozen.CustomerName, &layout); err != nil {
		return nil, fmt.Errorf("read label context: %w", err)
	}
	places, err := labelPlacesByItem(layout)
	if err != nil {
		return nil, err
	}
	links, err := s.releaseUnitItems(ctx, projectID, "")
	if err != nil {
		return nil, err
	}
	used := map[string]bool{}
	for _, unit := range units {
		itemID := links[unit.FurnitureInstanceID]
		place := places[itemID]
		place.ProjectItemID = itemID
		frozen.Units[unit.FurnitureInstanceID] = place
		for _, part := range unit.BOM.BoardParts {
			used[part.MaterialID], used[part.EdgeBandID] = true, true
		}
	}
	for _, material := range catalog.Materials {
		if used[material.ID] {
			frozen.Materials[material.ID] = material.Name
		}
	}
	for _, edge := range catalog.Edges {
		if used[edge.ID] {
			frozen.EdgeBands[edge.ID] = ReleaseLabelEdgeBand{Name: edge.Name, ThicknessMm: edge.ThicknessMm}
		}
	}
	return frozen, nil
}

// releaseUnitItems maps each physical unit to the quote line it had when the
// release was created: a later relink never moves a printed label.
func (s *PostgresStore) releaseUnitItems(ctx context.Context, projectID, releaseID string) (map[string]string, error) {
	rows, err := s.db(ctx).Query(ctx, `
		SELECT DISTINCT ON (furniture_instance_id) furniture_instance_id::text, quote_line_id::text
		FROM quote_line_furniture_instances
		WHERE project_id = $1
			AND created_at <= COALESCE((SELECT created_at FROM production_releases WHERE id = NULLIF($2, '')::uuid), now())
		ORDER BY furniture_instance_id, created_at DESC, (state = 'current') DESC`, projectID, releaseID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	links := map[string]string{}
	for rows.Next() {
		var instanceID, itemID string
		if err := rows.Scan(&instanceID, &itemID); err != nil {
			return nil, err
		}
		links[instanceID] = itemID
	}
	return links, rows.Err()
}

// labelPlacesByItem names the space and wall of each quote line. A line whose
// units stand in different places names none: the label never guesses.
func labelPlacesByItem(raw []byte) (map[string]ReleaseLabelUnitContext, error) {
	type wall struct {
		ID   string `json:"id"`
		Name string `json:"name"`
	}
	type placement struct {
		ItemID string `json:"itemId"`
		WallID string `json:"wallId"`
	}
	type space struct {
		Name       string      `json:"name"`
		Walls      []wall      `json:"walls"`
		Placements []placement `json:"placements"`
	}
	var layout struct {
		Spaces     []space     `json:"spaces"`
		Walls      []wall      `json:"walls"`
		Placements []placement `json:"placements"`
	}
	if err := json.Unmarshal(raw, &layout); err != nil {
		return nil, fmt.Errorf("read label places: %w", err)
	}
	spaces := layout.Spaces
	if len(spaces) == 0 {
		spaces = []space{{Walls: layout.Walls, Placements: layout.Placements}}
	}
	places := map[string]ReleaseLabelUnitContext{}
	for _, sp := range spaces {
		for _, p := range sp.Placements {
			place := ReleaseLabelUnitContext{SpaceName: sp.Name}
			for _, w := range sp.Walls {
				if w.ID == p.WallID {
					place.WallName = w.Name
				}
			}
			if known, ok := places[p.ItemID]; ok {
				if known.SpaceName != place.SpaceName {
					place.SpaceName, place.WallName = "", ""
				} else if known.WallName != place.WallName {
					place.WallName = ""
				}
			}
			places[p.ItemID] = place
		}
	}
	return places, nil
}

// releaseLabelSnapshot reads the frozen payload as the organization that
// manufactures the obra, whoever released it. Other organizations get nothing.
func (s *PostgresStore) releaseLabelSnapshot(ctx context.Context, projectID, releaseID string) (*ReleaseManufacturingSnapshot, error) {
	return readReleaseManufacturingSnapshot(projectID, releaseID, s.db(ctx).QueryRow(ctx, `
		SELECT ms.schema_version, ms.payload, pr.design_revision_id::text, COALESCE(pr.quote_revision_id::text, ''),
			pr.manufacturing_fingerprint, pr.release_number, pr.status
		FROM production_releases pr, release_label_snapshot(pr.project_id, pr.id) ms
		WHERE pr.id = $1 AND pr.project_id = $2`, releaseID, projectID))
}

// releaseLabelContent projects the frozen snapshot into the label content.
func (s *PostgresStore) releaseLabelContent(ctx context.Context, projectID, releaseID string) (*ReleaseLabelContent, error) {
	snapshot, err := s.releaseLabelSnapshot(ctx, projectID, releaseID)
	if err != nil {
		return nil, err
	}
	if snapshot.Routing == nil {
		// Without the frozen routing the physical pieces have no identity.
		return nil, ErrReleaseRoutingUnavailable
	}
	labels := snapshot.Labels
	if labels == nil {
		if labels, err = s.historicReleaseLabelContext(ctx, projectID, snapshot); err != nil {
			return nil, err
		}
	}
	unitViews := make([]engine.ReleaseExecutionUnitView, 0, len(snapshot.Units))
	for _, unit := range snapshot.Units {
		unitViews = append(unitViews, engine.ReleaseExecutionUnitView{
			FurnitureInstanceID: unit.Resolved.FurnitureInstanceID, Parts: unit.Resolved.BOM.BoardParts,
		})
	}
	parts, units, err := engine.DeriveCanonicalPartExecutions(releaseID, unitViews, snapshot.Routing)
	if err != nil {
		return nil, ErrReleaseSnapshotUnavailable
	}
	type partKey struct{ unit, part string }
	partIDs := map[partKey][]string{}
	for _, part := range parts {
		key := partKey{part.ProjectItemID, part.PartDefinitionID}
		partIDs[key] = append(partIDs[key], part.ID)
	}
	unitIDs := map[string]string{}
	for _, unit := range units {
		unitIDs[unit.ProjectItemID] = unit.ID
	}
	cnc := map[partKey]bool{}
	for _, unit := range snapshot.Routing.Units {
		for _, part := range unit.Parts {
			cnc[partKey{unit.FurnitureInstanceID, part.PartID}] = part.CncRequired
		}
	}

	content := &ReleaseLabelContent{
		LabelSchemaVersion: domain.ReleaseLabelSchemaVersion,
		ProjectName:        labels.ProjectName,
		CustomerName:       labels.CustomerName,
		Demand:             *releaseCuttingDemand(snapshot),
	}
	for i, unit := range content.Demand.Units {
		labelUnit := ReleaseLabelUnit{
			FurnitureInstanceID: unit.FurnitureInstanceID,
			UnitID:              unitIDs[unit.FurnitureInstanceID],
			Context:             labels.Units[unit.FurnitureInstanceID],
			Pieces:              make([]ReleaseLabelPiece, 0, len(unit.Pieces)),
		}
		for _, line := range snapshot.Units[i].Resolved.BOM.HardwareLines {
			labelUnit.HardwareCount += line.Quantity
		}
		for _, piece := range unit.Pieces {
			key := partKey{unit.FurnitureInstanceID, piece.PartID}
			ids := partIDs[key]
			if len(ids) != piece.Quantity {
				return nil, ErrReleaseSnapshotUnavailable
			}
			labelUnit.Pieces = append(labelUnit.Pieces, ReleaseLabelPiece{
				PartID: piece.PartID, PartInstanceIDs: ids, CncRequired: cnc[key],
				MaterialName: labels.Materials[piece.MaterialID], EdgeBand: labels.EdgeBands[piece.EdgeBandID],
			})
		}
		content.Units = append(content.Units, labelUnit)
	}
	return content, nil
}

// historicReleaseLabelContext serves releases frozen before the label section:
// names come from the pinned quote revision, never from the current project.
func (s *PostgresStore) historicReleaseLabelContext(ctx context.Context, projectID string, snapshot *ReleaseManufacturingSnapshot) (*ReleaseLabelContext, error) {
	historic := &ReleaseLabelContext{Units: map[string]ReleaseLabelUnitContext{}}
	if quoteID := snapshot.Release.QuoteRevisionID; quoteID != "" {
		err := s.db(ctx).QueryRow(ctx, `
			SELECT COALESCE(commercial_snapshot->'project'->>'name', ''), COALESCE(commercial_snapshot->'customer'->>'name', '')
			FROM quote_revisions WHERE id = $1 AND project_id = $2`, quoteID, projectID).
			Scan(&historic.ProjectName, &historic.CustomerName)
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return nil, err
		}
	}
	links, err := s.releaseUnitItems(ctx, projectID, snapshot.Release.ID)
	if err != nil {
		return nil, err
	}
	for instanceID, itemID := range links {
		historic.Units[instanceID] = ReleaseLabelUnitContext{ProjectItemID: itemID}
	}
	return historic, nil
}

func (c *ReleaseLabelContent) sha256() (string, error) {
	raw, err := json.Marshal(c)
	if err != nil {
		return "", err
	}
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:]), nil
}

// labelIDs lists every printable identity of one kind.
func (c *ReleaseLabelContent) labelIDs(kind domain.ReleaseLabelKind) map[string]bool {
	ids := map[string]bool{}
	for _, unit := range c.Units {
		if kind == domain.ReleaseLabelModules {
			ids[unit.UnitID] = true
			continue
		}
		for _, piece := range unit.Pieces {
			for _, id := range piece.PartInstanceIDs {
				ids[id] = true
			}
		}
	}
	return ids
}

// releaseLabelStanding reads whether the release still governs the obra. The
// newest canonical release is the authority, listed first. Only the
// organization that manufactures the obra gets an answer (#327).
func (s *PostgresStore) releaseLabelStanding(ctx context.Context, projectID, releaseID string) (domain.ReleaseLabelState, []ReleaseLabelRef, *domain.ReleaseWorkState, error) {
	rows, err := s.db(ctx).Query(ctx, `
		SELECT id::text, release_number FROM production_releases
		WHERE project_id = $1 AND app_manufactures_project(project_id)
		ORDER BY release_number DESC`, projectID)
	if err != nil {
		return "", nil, nil, err
	}
	releases, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (ReleaseLabelRef, error) {
		var ref ReleaseLabelRef
		err := row.Scan(&ref.ReleaseID, &ref.ReleaseNumber)
		return ref, err
	})
	if err != nil {
		return "", nil, nil, err
	}
	if !slices.ContainsFunc(releases, func(ref ReleaseLabelRef) bool { return ref.ReleaseID == releaseID }) {
		return "", nil, nil, domain.ErrReleaseNotFound
	}
	work, err := s.releaseWorkState(ctx, s.db(ctx), releaseID)
	if err != nil {
		return "", nil, nil, err
	}
	state := domain.ReleaseLabelSuperseded
	if releases[0].ReleaseID == releaseID {
		state = domain.ReleaseLabelCurrent
	}
	return state, releases, work, nil
}

// GetReleaseLabels reads the labels of one exact release, current or not.
func (s *PostgresStore) GetReleaseLabels(ctx context.Context, projectID, releaseID string) (*ReleaseLabelsView, error) {
	state, releases, work, err := s.releaseLabelStanding(ctx, projectID, releaseID)
	if err != nil {
		return nil, err
	}
	content, err := s.releaseLabelContent(ctx, projectID, releaseID)
	if err != nil {
		return nil, err
	}
	hash, err := content.sha256()
	if err != nil {
		return nil, err
	}
	rows, err := s.db(ctx).Query(ctx, `
		SELECT print_number, kind, format, cardinality(label_ids), reprinted_count,
			content_sha256, release_state, printed_by_name, printed_at
		FROM production_release_label_prints
		WHERE release_id = $1 AND project_id = $2 AND organization_id = $3
		ORDER BY print_number DESC LIMIT 100`, releaseID, projectID, OrgFromCtx(ctx))
	if err != nil {
		return nil, err
	}
	prints, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (ReleaseLabelPrint, error) {
		var p ReleaseLabelPrint
		err := row.Scan(&p.PrintNumber, &p.Kind, &p.Format, &p.LabelCount, &p.ReprintedCount,
			&p.ContentSHA256, &p.State, &p.PrintedByName, &p.PrintedAt)
		return p, err
	})
	if err != nil {
		return nil, err
	}
	return &ReleaseLabelsView{
		Content: *content, ContentSHA256: hash, State: state, CurrentReleaseNumber: releases[0].ReleaseNumber,
		WorkStatus: work.Status, Releases: releases, Prints: prints,
	}, nil
}

// RecordReleaseLabelPrint appends the receipt of one print. It never touches
// the release, its work or its executions, so it stays available for replaced
// and stopped work: reprinting history is not producing.
func (s *PostgresStore) RecordReleaseLabelPrint(ctx context.Context, cmd RecordReleaseLabelPrintCommand) (*ReleaseLabelPrint, error) {
	ids := slices.Compact(slices.Sorted(slices.Values(cmd.LabelIDs)))
	actor := nonEmptyOrDefault(cmd.ActorUserID, tenantActorUserID(ctx))
	if !isValidUUID(cmd.ProjectID) || !isValidUUID(cmd.ReleaseID) || !isValidUUID(actor) ||
		!domain.ValidReleaseLabelPrint(cmd.Kind, cmd.Format) || len(ids) == 0 || len(ids) > domain.ReleaseLabelMaxPerPrint {
		return nil, domain.ErrInvalidReleaseCommand
	}
	if transactionFromContext(ctx) == nil {
		tenantActor, ok := TenantActorFromCtx(ctx)
		if !ok {
			return nil, ErrInvalidTenantActor
		}
		var receipt *ReleaseLabelPrint
		err := s.WithinTenantTx(ctx, tenantActor, func(inner context.Context) error {
			var err error
			receipt, err = s.RecordReleaseLabelPrint(inner, cmd)
			return err
		})
		return receipt, err
	}
	// The project row lock serializes print numbers.
	var projectID string
	err := s.db(ctx).QueryRow(ctx, `SELECT id FROM projects WHERE id = $1 FOR UPDATE`, cmd.ProjectID).Scan(&projectID)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, domain.ErrReleaseNotFound
	}
	if err != nil {
		return nil, err
	}
	state, _, _, err := s.releaseLabelStanding(ctx, cmd.ProjectID, cmd.ReleaseID)
	if err != nil {
		return nil, err
	}
	content, err := s.releaseLabelContent(ctx, cmd.ProjectID, cmd.ReleaseID)
	if err != nil {
		return nil, err
	}
	known := content.labelIDs(cmd.Kind)
	for _, id := range ids {
		if !known[id] {
			return nil, domain.ErrInvalidReleaseCommand
		}
	}
	hash, err := content.sha256()
	if err != nil {
		return nil, err
	}
	receipt := &ReleaseLabelPrint{
		Kind: cmd.Kind, Format: cmd.Format, LabelCount: len(ids), ContentSHA256: hash, State: state, PrintedByName: cmd.ActorName,
	}
	err = s.db(ctx).QueryRow(ctx, `
		INSERT INTO production_release_label_prints
			(release_id, print_number, project_id, organization_id, kind, format, label_ids, reprinted_count,
			 label_schema_version, content_sha256, release_state, printed_by, printed_by_name)
		SELECT $1, COALESCE((SELECT MAX(print_number) FROM production_release_label_prints WHERE release_id = $1), 0) + 1,
			$2, $3, $4, $5, $6::text[],
			(SELECT COUNT(*) FROM unnest($6::text[]) AS label(id) WHERE EXISTS (
				SELECT 1 FROM production_release_label_prints previous
				WHERE previous.release_id = $1 AND label.id = ANY(previous.label_ids))),
			$7, $8, $9, $10, $11
		RETURNING print_number, reprinted_count, printed_at
	`, cmd.ReleaseID, cmd.ProjectID, OrgFromCtx(ctx), string(cmd.Kind), string(cmd.Format), ids,
		domain.ReleaseLabelSchemaVersion, hash, string(state), actor, cmd.ActorName).
		Scan(&receipt.PrintNumber, &receipt.ReprintedCount, &receipt.PrintedAt)
	if err != nil {
		return nil, fmt.Errorf("record label print: %w", err)
	}
	return receipt, nil
}

// ResolveReleaseLabel tells what one scanned identity is and whether its
// release still governs. It never writes: a QR is a reference, not a permit.
func (s *PostgresStore) ResolveReleaseLabel(ctx context.Context, projectID, labelID string) (*ReleaseLabelScan, error) {
	releaseID := domain.ReleaseIDFromLabel(labelID)
	if !isValidUUID(projectID) || !isValidUUID(releaseID) {
		return nil, domain.ErrReleaseNotFound
	}
	content, err := s.releaseLabelContent(ctx, projectID, releaseID)
	if err != nil {
		if errors.Is(err, ErrReleaseSnapshotUnavailable) {
			return nil, domain.ErrReleaseNotFound
		}
		return nil, err
	}
	state, releases, work, err := s.releaseLabelStanding(ctx, projectID, releaseID)
	if err != nil {
		return nil, err
	}
	scan := &ReleaseLabelScan{
		LabelID: labelID, ReleaseID: releaseID,
		ReleaseNumber: content.Demand.ReleaseNumber, DesignRevisionNumber: content.Demand.DesignRevisionNumber,
		State: state, CurrentReleaseNumber: releases[0].ReleaseNumber, WorkStatus: work.Status,
	}
	for i, unit := range content.Units {
		if unit.UnitID == labelID {
			scan.Kind, scan.Description = domain.ReleaseLabelModules, content.Demand.Units[i].ModuleName
		}
		for j, piece := range unit.Pieces {
			if slices.Contains(piece.PartInstanceIDs, labelID) {
				scan.Kind, scan.Description = domain.ReleaseLabelPieces, content.Demand.Units[i].Pieces[j].Description
			}
		}
	}
	if scan.Kind == "" {
		return nil, domain.ErrReleaseNotFound
	}
	column := "part_instances"
	if scan.Kind == domain.ReleaseLabelModules {
		column = "module_units"
	}
	err = s.db(ctx).QueryRow(ctx, `
		SELECT COALESCE(entry->>'status', '')
		FROM projects p, jsonb_array_elements(COALESCE(NULLIF(p.`+column+`, 'null'::jsonb), '[]'::jsonb)) AS entry
		WHERE p.id = $1 AND entry->>'id' = $2 LIMIT 1`, projectID, labelID).Scan(&scan.ExecutionStatus)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return nil, err
	}
	scan.Notice = domain.ReleaseLabelNotice(state, work.Status, scan.ReleaseNumber, scan.CurrentReleaseNumber, scan.ExecutionStatus != "")
	return scan, nil
}
