package storage

import (
	"context"
	"fmt"
	"sort"
	"strings"
)

// #1633 «Quitar altura»: what pins the kit of one height of a drawer family.

// HeightRemovalSelector is an insert selector (option group) tied to the
// height's kit; it goes away with the height.
type HeightRemovalSelector struct {
	ID      string
	Code    string
	Version int64
}

// HeightRemovalCheck is the pre-write answer of «Quitar altura». The kit and
// its linked design parts are counted EXCLUDING the family's own recipe (the
// family always references its kit; removing the height drops that
// reference). Anything left pins the height.
type HeightRemovalCheck struct {
	KitCode   string
	Usage     HardwareUsage
	Selectors []HeightRemovalSelector
	// PartGroups are selectors that use a PART of the kit as their kit: they
	// are not removed with the height, so they block it.
	PartGroups []string
}

// Blocked reports whether the height cannot be removed.
func (c *HeightRemovalCheck) Blocked() bool {
	return c.Usage.Total() > 0 || len(c.PartGroups) > 0
}

// Reason renders the block in Spanish as predicates of «la altura» (empty
// when removable).
func (c *HeightRemovalCheck) Reason() string {
	if !c.Blocked() {
		return ""
	}
	parts := []string{}
	if c.Usage.Total() > 0 {
		parts = append(parts, "está en uso en "+c.Usage.Describe())
	}
	if len(c.PartGroups) > 0 {
		parts = append(parts, "tiene partes en grupos de opciones: "+strings.Join(c.PartGroups, ", "))
	}
	return strings.Join(parts, "; ")
}

func addUsage(a, b HardwareUsage) HardwareUsage {
	a.TemplateLines += b.TemplateLines
	a.QuoteChoices += b.QuoteChoices
	a.DesignAssets += b.DesignAssets
	a.ComponentPlacements += b.ComponentPlacements
	a.Agregados += b.Agregados
	a.HardwareProfiles += b.HardwareProfiles
	a.OpeningProfiles += b.OpeningProfiles
	a.GripStyles += b.GripStyles
	a.ProjectGrips += b.ProjectGrips
	a.DesignChoices += b.DesignChoices
	return a
}

// CheckHeightRemoval inspects the kit (and its linked design parts) of one
// height of the family `agregadoID`. The caller row-locks the kit first so the
// answer cannot change under the write that follows.
func (s *PostgresStore) CheckHeightRemoval(ctx context.Context, agregadoID, kitID string) (*HeightRemovalCheck, error) {
	canonical, ok := canonicalHardwareID(kitID)
	if !ok {
		return nil, fmt.Errorf("hardware not found")
	}
	kitID = canonical
	org := OrgFromCtx(ctx)
	check := &HeightRemovalCheck{}
	if err := s.db(ctx).QueryRow(ctx,
		`SELECT code FROM hardwares WHERE id = $1 AND organization_id = $2`, kitID, org).Scan(&check.KitCode); err != nil {
		return nil, fmt.Errorf("height removal kit: %w", err)
	}

	type part struct{ id, code string }
	ids := []string{kitID}
	parts := []part{}
	rows, err := s.db(ctx).Query(ctx,
		`SELECT id::text, code FROM hardwares WHERE kit_hardware_id = $1 AND organization_id = $2 ORDER BY code`, kitID, org)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var p part
		if err := rows.Scan(&p.id, &p.code); err != nil {
			rows.Close()
			return nil, err
		}
		parts = append(parts, p)
		ids = append(ids, p.id)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}

	for _, id := range ids {
		usage, err := s.HardwareUsageOf(ctx, id)
		if err != nil {
			return nil, err
		}
		// The family's own recipe is the reference being removed.
		var own int64
		if err := s.db(ctx).QueryRow(ctx, `
			SELECT COUNT(*) FROM agregados a
			LEFT JOIN agregado_revisions ar
			  ON ar.id = a.current_revision_id AND ar.organization_id = a.organization_id
			WHERE a.id = $2 AND a.organization_id = $3
			  AND (a.hardware_lines::text LIKE '%' || $1 || '%'
			       OR a.components::text LIKE '%' || $1 || '%'
			       OR COALESCE(ar.recipe::text, '') LIKE '%' || $1 || '%')`,
			id, agregadoID, org).Scan(&own); err != nil {
			return nil, err
		}
		usage.Agregados -= own
		if usage.Agregados < 0 {
			usage.Agregados = 0
		}
		check.Usage = addUsage(check.Usage, usage)
	}

	selRows, err := s.db(ctx).Query(ctx,
		`SELECT id::text, code, version FROM option_groups
		  WHERE kit_hardware_id = $1 AND organization_id = $2 ORDER BY code`, kitID, org)
	if err != nil {
		return nil, err
	}
	for selRows.Next() {
		var sel HeightRemovalSelector
		if err := selRows.Scan(&sel.ID, &sel.Code, &sel.Version); err != nil {
			selRows.Close()
			return nil, err
		}
		check.Selectors = append(check.Selectors, sel)
	}
	selRows.Close()
	if err := selRows.Err(); err != nil {
		return nil, err
	}

	for _, p := range parts {
		codes, err := s.collectCodes(ctx,
			`SELECT code FROM option_groups WHERE kit_hardware_id = $1 AND organization_id = $2 ORDER BY code`, p.id, org)
		if err != nil {
			return nil, err
		}
		check.PartGroups = append(check.PartGroups, codes...)
	}
	sort.Strings(check.PartGroups)
	return check, nil
}
