package storage

import (
	"context"
	"encoding/json"
	"fmt"

	"github.com/jackc/pgx/v5"
	"github.com/tiagofur/muebles-backend/internal/domain"
)

func (s *PostgresStore) loadStructureComponents(ctx context.Context, structureID string) ([]domain.ComponentInstance, error) {
	rows, err := s.db(ctx).Query(ctx, `
		SELECT component_id, quantity, placement_override, overrides
		FROM structure_components
		WHERE structure_id = $1
		ORDER BY created_at ASC, id ASC;
	`, structureID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var out []domain.ComponentInstance
	for rows.Next() {
		ci, err := scanStructureComponent(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, ci)
	}
	if out == nil {
		out = []domain.ComponentInstance{}
	}
	return out, rows.Err()
}

// scanStructureComponent reads one structure_components row (incl. overrides JSONB).
func scanStructureComponent(rows pgx.Rows) (domain.ComponentInstance, error) {
	var ci domain.ComponentInstance
	var placementOverride *string
	var overridesJSON []byte
	if err := rows.Scan(&ci.ComponentID, &ci.Quantity, &placementOverride, &overridesJSON); err != nil {
		return ci, err
	}
	if placementOverride != nil && *placementOverride != "" {
		p := domain.ComponentPlacement(*placementOverride)
		ci.PlacementOverride = &p
	}
	ci.Overrides = parseComponentInstanceOverridesJSON(overridesJSON)
	return ci, nil
}

func (s *PostgresStore) loadStructurePresets(ctx context.Context, structureID string) ([]domain.DimensionPreset, error) {
	presetsQuery := `
		SELECT id, name, width_mm, height_mm, depth_mm
		FROM structure_presets
		WHERE structure_id = $1
		ORDER BY width_mm ASC, height_mm ASC, depth_mm ASC, id ASC;
	`
	rows, err := s.db(ctx).Query(ctx, presetsQuery, structureID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var presets []domain.DimensionPreset
	for rows.Next() {
		var pr domain.DimensionPreset
		var name *string
		if err := rows.Scan(&pr.ID, &name, &pr.WidthMm, &pr.HeightMm, &pr.DepthMm); err != nil {
			return nil, err
		}
		if name != nil {
			pr.Name = *name
		}
		presets = append(presets, pr)
	}
	if presets == nil {
		presets = []domain.DimensionPreset{}
	}
	return presets, rows.Err()
}

// loadStructureHistory loads the immutable revision snapshots for a structure
// (#108). Returns newest-first (created_at DESC) to mirror the TS history
// field ordering. Empty (non-nil) slice when there are no historical revisions.
func (s *PostgresStore) loadStructureHistory(ctx context.Context, structureID string) ([]domain.StructureRevision, error) {
	rows, err := s.db(ctx).Query(ctx, `
		SELECT revision, snapshot
		FROM structure_revisions
		WHERE structure_id = $1
		ORDER BY revision DESC;
	`, structureID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := []domain.StructureRevision{}
	for rows.Next() {
		var rev int
		var raw []byte
		if err := rows.Scan(&rev, &raw); err != nil {
			return nil, err
		}
		var snap domain.StructureRevision
		if err := json.Unmarshal(raw, &snap); err != nil {
			return nil, fmt.Errorf("decoding structure revision %d snapshot: %w", rev, err)
		}
		// Trust the row's revision column over whatever is in the JSON payload.
		snap.Revision = rev
		out = append(out, snap)
	}
	return out, rows.Err()
}

// structureRevisionSnapshot serialises the BOM-relevant fields of st into the
// JSON shape stored in structure_revisions.snapshot. Mirrors the TS
// StructureRevision shape (revision/code/name/dims/components/presets).
func structureRevisionSnapshot(revision int, st domain.Structure) ([]byte, error) {
	snap := domain.StructureRevision{
		Revision:   revision,
		Code:       st.Code,
		Name:       st.Name,
		WidthMm:    st.WidthMm,
		HeightMm:   st.HeightMm,
		DepthMm:    st.DepthMm,
		Components: st.Components,
		Agregados:  st.Agregados,
		Presets:    st.Presets,
	}
	return json.Marshal(snap)
}

// loadStructureComponentsTx is the transaction-scoped variant of
// loadStructureComponents, used by UpdateStructure to read the previous
// component set inside the same tx before mutating it (#108 snapshot).
func loadStructureComponentsTx(ctx context.Context, tx pgx.Tx, structureID string) ([]domain.ComponentInstance, error) {
	rows, err := tx.Query(ctx, `
		SELECT component_id, quantity, placement_override, overrides
		FROM structure_components
		WHERE structure_id = $1
		ORDER BY created_at ASC, id ASC;
	`, structureID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var out []domain.ComponentInstance
	for rows.Next() {
		ci, err := scanStructureComponent(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, ci)
	}
	if out == nil {
		out = []domain.ComponentInstance{}
	}
	return out, rows.Err()
}

// loadStructurePresetsTx is the transaction-scoped variant of
// loadStructurePresets (see loadStructureComponentsTx).
func loadStructurePresetsTx(ctx context.Context, tx pgx.Tx, structureID string) ([]domain.DimensionPreset, error) {
	rows, err := tx.Query(ctx, `
		SELECT id, name, width_mm, height_mm, depth_mm
		FROM structure_presets
		WHERE structure_id = $1
		ORDER BY width_mm ASC, height_mm ASC, depth_mm ASC, id ASC;
	`, structureID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var presets []domain.DimensionPreset
	for rows.Next() {
		var pr domain.DimensionPreset
		var name *string
		if err := rows.Scan(&pr.ID, &name, &pr.WidthMm, &pr.HeightMm, &pr.DepthMm); err != nil {
			return nil, err
		}
		if name != nil {
			pr.Name = *name
		}
		presets = append(presets, pr)
	}
	if presets == nil {
		presets = []domain.DimensionPreset{}
	}
	return presets, rows.Err()
}

// ListStructures returns all engineering structures with their component
// instances and measure presets (F049/F053). Since F053 structures compose
// reusable Component instances instead of carrying their own board parts.
func (s *PostgresStore) ListStructures(ctx context.Context) ([]domain.Structure, error) {
	query := `
		SELECT id, code, name, width_mm, height_mm, depth_mm, notes, active, revision, agregados, joint_drilling_rules, created_at, updated_at, version
		FROM structures
		WHERE organization_id = $1
		ORDER BY name ASC, id ASC;
	`
	rows, err := s.db(ctx).Query(ctx, query, OrgFromCtx(ctx))
	if err != nil {
		return nil, fmt.Errorf("error query structures: %w", err)
	}
	defer rows.Close()

	var out []domain.Structure
	for rows.Next() {
		var st domain.Structure
		var w, h, d *int
		var notes *string
		var agrsRaw []byte
		var jointRulesRaw []byte
		if err := rows.Scan(&st.ID, &st.Code, &st.Name, &w, &h, &d, &notes, &st.Active, &st.Revision, &agrsRaw, &jointRulesRaw, &st.CreatedAt, &st.UpdatedAt, &st.Version); err != nil {
			return nil, err
		}
		if w != nil {
			st.WidthMm = *w
		}
		if h != nil {
			st.HeightMm = *h
		}
		if d != nil {
			st.DepthMm = *d
		}
		if notes != nil {
			st.Notes = *notes
		}
		if len(agrsRaw) > 0 {
			_ = json.Unmarshal(agrsRaw, &st.Agregados)
		}
		if st.Agregados == nil {
			st.Agregados = []domain.ModuleAgregadoInstance{}
		}
		if len(jointRulesRaw) > 0 {
			_ = json.Unmarshal(jointRulesRaw, &st.JointDrillingRules)
		}
		out = append(out, st)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	rows.Close()
	for i := range out {
		components, err := s.loadStructureComponents(ctx, out[i].ID)
		if err != nil {
			return nil, err
		}
		out[i].Components = components
		presets, err := s.loadStructurePresets(ctx, out[i].ID)
		if err != nil {
			return nil, err
		}
		out[i].Presets = presets
		history, err := s.loadStructureHistory(ctx, out[i].ID)
		if err != nil {
			return nil, err
		}
		out[i].History = history
	}
	if out == nil {
		out = []domain.Structure{}
	}
	return out, nil
}

func (s *PostgresStore) GetStructureByID(ctx context.Context, id string) (*domain.Structure, error) {
	query := `
		SELECT id, code, name, width_mm, height_mm, depth_mm, notes, active, revision, agregados, joint_drilling_rules, created_at, updated_at, version
		FROM structures WHERE id = $1 AND organization_id = $2;
	`
	var st domain.Structure
	var w, h, d *int
	var notes *string
	var agrsRaw []byte
	var jointRulesRaw []byte
	err := s.db(ctx).QueryRow(ctx, query, id, OrgFromCtx(ctx)).Scan(
		&st.ID, &st.Code, &st.Name, &w, &h, &d, &notes, &st.Active, &st.Revision, &agrsRaw, &jointRulesRaw, &st.CreatedAt, &st.UpdatedAt, &st.Version,
	)
	if err != nil {
		return nil, fmt.Errorf("structure not found: %w", err)
	}
	if w != nil {
		st.WidthMm = *w
	}
	if h != nil {
		st.HeightMm = *h
	}
	if d != nil {
		st.DepthMm = *d
	}
	if notes != nil {
		st.Notes = *notes
	}
	if len(agrsRaw) > 0 {
		_ = json.Unmarshal(agrsRaw, &st.Agregados)
	}
	if st.Agregados == nil {
		st.Agregados = []domain.ModuleAgregadoInstance{}
	}
	if len(jointRulesRaw) > 0 {
		_ = json.Unmarshal(jointRulesRaw, &st.JointDrillingRules)
	}
	components, err := s.loadStructureComponents(ctx, st.ID)
	if err != nil {
		return nil, err
	}
	st.Components = components

	presets, err := s.loadStructurePresets(ctx, st.ID)
	if err != nil {
		return nil, err
	}
	st.Presets = presets

	history, err := s.loadStructureHistory(ctx, st.ID)
	if err != nil {
		return nil, err
	}
	st.History = history

	return &st, nil
}

// nullableJSON marshals nil profiles to SQL NULL (F129 joint rules column).
func nullableJSON(b []byte) any {
	if len(b) == 0 || string(b) == "null" {
		return nil
	}
	return b
}

func nullIfEmpty(s string) interface{} {
	if s == "" {
		return nil
	}
	return s
}

// nullIfZeroFloat stores NULL when value is 0 so "unset" tile size uses client default.
func nullIfZeroFloat(v float64) interface{} {
	if v == 0 {
		return nil
	}
	return v
}

func placementOverrideArg(p *domain.ComponentPlacement) interface{} {
	if p == nil {
		return nil
	}
	return string(*p)
}

func (s *PostgresStore) CreateStructure(ctx context.Context, st *domain.Structure) error {
	tx, err := s.beginTx(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)

	var w, h, d interface{}
	if st.WidthMm > 0 {
		w = st.WidthMm
	}
	if st.HeightMm > 0 {
		h = st.HeightMm
	}
	if st.DepthMm > 0 {
		d = st.DepthMm
	}
	// New structures are always created active — consistent with every other
	// catalog entity (handlers POST create as active; deactivation is via PUT).
	active := true

	agrsJSON, _ := json.Marshal(st.Agregados)
	if st.Agregados == nil {
		agrsJSON = []byte("[]")
	}
	jointRulesJSON, _ := json.Marshal(st.JointDrillingRules)

	if st.ID != "" {
		err = tx.QueryRow(ctx, `
			INSERT INTO structures (id, code, name, width_mm, height_mm, depth_mm, notes, active, agregados, joint_drilling_rules, organization_id)
			VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
			RETURNING created_at, updated_at, version;
		`, st.ID, st.Code, st.Name, w, h, d, nullIfEmpty(st.Notes), active, agrsJSON, nullableJSON(jointRulesJSON), OrgFromCtx(ctx)).Scan(&st.CreatedAt, &st.UpdatedAt, &st.Version)
	} else {
		err = tx.QueryRow(ctx, `
			INSERT INTO structures (code, name, width_mm, height_mm, depth_mm, notes, active, agregados, joint_drilling_rules, organization_id)
			VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
			RETURNING id, created_at, updated_at, version;
		`, st.Code, st.Name, w, h, d, nullIfEmpty(st.Notes), active, agrsJSON, nullableJSON(jointRulesJSON), OrgFromCtx(ctx)).Scan(&st.ID, &st.CreatedAt, &st.UpdatedAt, &st.Version)
	}
	if err != nil {
		return fmt.Errorf("error inserting structure: %w", err)
	}
	st.Active = active

	for _, c := range st.Components {
		overridesJSON := fullComponentInstanceOverridesJSON(c.Overrides)
		_, err = tx.Exec(ctx, `
			INSERT INTO structure_components (structure_id, component_id, quantity, placement_override, overrides, organization_id)
			VALUES ($1,$2,$3,$4,$5,$6);
		`, st.ID, c.ComponentID, c.Quantity, placementOverrideArg(c.PlacementOverride), overridesJSON, OrgFromCtx(ctx))
		if err != nil {
			return fmt.Errorf("error inserting structure component: %w", err)
		}
	}

	for _, pr := range st.Presets {
		presetID := pr.ID
		if !isValidUUID(presetID) {
			presetID = ""
		}
		if presetID != "" {
			_, err = tx.Exec(ctx, `
				INSERT INTO structure_presets (id, structure_id, name, width_mm, height_mm, depth_mm, organization_id)
				VALUES ($1,$2,$3,$4,$5,$6,$7);
			`, presetID, st.ID, nullIfEmpty(pr.Name), pr.WidthMm, pr.HeightMm, pr.DepthMm, OrgFromCtx(ctx))
		} else {
			_, err = tx.Exec(ctx, `
				INSERT INTO structure_presets (structure_id, name, width_mm, height_mm, depth_mm, organization_id)
				VALUES ($1,$2,$3,$4,$5,$6);
			`, st.ID, nullIfEmpty(pr.Name), pr.WidthMm, pr.HeightMm, pr.DepthMm, OrgFromCtx(ctx))
		}
		if err != nil {
			return fmt.Errorf("error inserting structure preset: %w", err)
		}
	}

	return tx.Commit(ctx)
}

// UpdateStructure applies an edit to a published structure (#108 Slice 2):
// before mutating the row we snapshot the previous BOM-relevant fields into
// structure_revisions and bump structures.revision by one. Components/presets
// are then replaced as before. The bumped revision is written back onto st.
func (s *PostgresStore) UpdateStructure(ctx context.Context, id string, expectedVersion int64, st *domain.Structure) error {
	tx, err := s.beginTx(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)

	// --- #108: capture previous state for the immutable snapshot -------------
	var prev domain.Structure
	var pw, ph, pd *int
	var prevAgrsRaw []byte
	err = tx.QueryRow(ctx, `
		SELECT id, code, name, width_mm, height_mm, depth_mm, revision, agregados
		FROM structures WHERE id = $1 AND organization_id = $2;
	`, id, OrgFromCtx(ctx)).Scan(&prev.ID, &prev.Code, &prev.Name, &pw, &ph, &pd, &prev.Revision, &prevAgrsRaw)
	if err != nil {
		return fmt.Errorf("structure not found: %w", err)
	}
	if pw != nil {
		prev.WidthMm = *pw
	}
	if ph != nil {
		prev.HeightMm = *ph
	}
	if pd != nil {
		prev.DepthMm = *pd
	}
	if len(prevAgrsRaw) > 0 {
		_ = json.Unmarshal(prevAgrsRaw, &prev.Agregados)
	}
	prevComponents, err := loadStructureComponentsTx(ctx, tx, id)
	if err != nil {
		return fmt.Errorf("loading previous components for snapshot: %w", err)
	}
	prev.Components = prevComponents
	prevPresets, err := loadStructurePresetsTx(ctx, tx, id)
	if err != nil {
		return fmt.Errorf("loading previous presets for snapshot: %w", err)
	}
	prev.Presets = prevPresets

	prevRevision := prev.Revision
	if prevRevision <= 0 {
		prevRevision = 1
	}
	newRevision := prevRevision + 1

	snapshotJSON, err := structureRevisionSnapshot(prevRevision, prev)
	if err != nil {
		return fmt.Errorf("encoding structure revision snapshot: %w", err)
	}
	// INSERT ... ON CONFLICT DO NOTHING keeps the snapshot idempotent if a
	// retry of the same edit ever lands (defensive; should not happen since
	// revision always increments).
	if _, err := tx.Exec(ctx, `
		INSERT INTO structure_revisions (structure_id, revision, snapshot, organization_id)
		VALUES ($1, $2, $3, $4)
		ON CONFLICT (structure_id, revision) DO NOTHING;
	`, id, prevRevision, snapshotJSON, OrgFromCtx(ctx)); err != nil {
		return fmt.Errorf("error inserting structure revision snapshot: %w", err)
	}

	// --- existing row mutation (now with bumped revision) --------------------
	var w, h, d interface{}
	if st.WidthMm > 0 {
		w = st.WidthMm
	}
	if st.HeightMm > 0 {
		h = st.HeightMm
	}
	if st.DepthMm > 0 {
		d = st.DepthMm
	}
	agrsJSON, _ := json.Marshal(st.Agregados)
	if st.Agregados == nil {
		agrsJSON = []byte("[]")
	}
	jointRulesJSON, _ := json.Marshal(st.JointDrillingRules)

	tag, err := tx.Exec(ctx, `
		UPDATE structures
		SET code = $1, name = $2, width_mm = $3, height_mm = $4, depth_mm = $5, notes = $6, active = $7, revision = $8, agregados = $9, joint_drilling_rules = $10, updated_at = CURRENT_TIMESTAMP, version = version + 1
		WHERE id = $11 AND organization_id = $12 AND version = $13;
	`, st.Code, st.Name, w, h, d, nullIfEmpty(st.Notes), st.Active, newRevision, agrsJSON, nullableJSON(jointRulesJSON), id, OrgFromCtx(ctx), expectedVersion)
	if err != nil {
		return fmt.Errorf("error updating structure: %w", err)
	}
	if tag.RowsAffected() == 0 {
		// El 412 lo revierte el savepoint del request (#1833: antes la tx
		// del request confirmaba los 4xx y el snapshot quedaba huérfano);
		// fuera de un request, el Rollback diferido de esta tx.
		return s.disambiguateRowNotFound(ctx, "structures", id, fmt.Errorf("structure not found"))
	}

	if _, err := tx.Exec(ctx, `DELETE FROM structure_presets WHERE structure_id = $1;`, id); err != nil {
		return err
	}

	if _, err := tx.Exec(ctx, `DELETE FROM structure_components WHERE structure_id = $1;`, id); err != nil {
		return err
	}

	for _, c := range st.Components {
		overridesJSON := fullComponentInstanceOverridesJSON(c.Overrides)
		_, err = tx.Exec(ctx, `
			INSERT INTO structure_components (structure_id, component_id, quantity, placement_override, overrides, organization_id)
			VALUES ($1,$2,$3,$4,$5,$6);
		`, id, c.ComponentID, c.Quantity, placementOverrideArg(c.PlacementOverride), overridesJSON, OrgFromCtx(ctx))
		if err != nil {
			return fmt.Errorf("error replacing structure component: %w", err)
		}
	}

	for _, pr := range st.Presets {
		presetID := pr.ID
		if !isValidUUID(presetID) {
			presetID = ""
		}
		if presetID != "" {
			_, err = tx.Exec(ctx, `
				INSERT INTO structure_presets (id, structure_id, name, width_mm, height_mm, depth_mm, organization_id)
				VALUES ($1,$2,$3,$4,$5,$6,$7);
			`, presetID, id, nullIfEmpty(pr.Name), pr.WidthMm, pr.HeightMm, pr.DepthMm, OrgFromCtx(ctx))
		} else {
			_, err = tx.Exec(ctx, `
				INSERT INTO structure_presets (structure_id, name, width_mm, height_mm, depth_mm, organization_id)
				VALUES ($1,$2,$3,$4,$5,$6);
			`, id, nullIfEmpty(pr.Name), pr.WidthMm, pr.HeightMm, pr.DepthMm, OrgFromCtx(ctx))
		}
		if err != nil {
			return fmt.Errorf("error replacing structure presets: %w", err)
		}
	}

	st.ID = id
	st.Revision = newRevision
	st.Version = expectedVersion + 1
	return tx.Commit(ctx)
}

func (s *PostgresStore) DeleteStructure(ctx context.Context, id string, expectedVersion int64) error {
	tag, err := s.db(ctx).Exec(ctx, `DELETE FROM structures WHERE id = $1 AND organization_id = $2 AND version = $3;`, id, OrgFromCtx(ctx), expectedVersion)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return s.disambiguateRowNotFound(ctx, "structures", id, fmt.Errorf("structure not found"))
	}
	return nil
}

func isValidUUID(id string) bool {
	if len(id) != 36 {
		return false
	}
	if id[8] != '-' || id[13] != '-' || id[18] != '-' || id[23] != '-' {
		return false
	}
	for i := 0; i < 36; i++ {
		if i == 8 || i == 13 || i == 18 || i == 23 {
			continue
		}
		c := id[i]
		if !((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F')) {
			return false
		}
	}
	return true
}
