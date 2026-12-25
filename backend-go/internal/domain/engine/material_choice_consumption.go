package engine

import (
	"fmt"
	"strings"

	"github.com/tiagofur/muebles-backend/internal/domain"
)

// #826: consumability of material choices. Commercial materialization merges
// project-level option defaults without knowing what each physical definition
// consumes, so authored items can carry roles the release resolver rejects
// ("choice X is not consumed by the resolved definition"). The helpers here
// expose the exact consumed-role set — derived from the same resolve the
// release gate runs — so seeding surfaces converge BEFORE persisting, instead
// of failing at release time with a generic message.

// unitConsumption is one lenient resolution: the matched module, its resolved
// unit and the consumed-role map derived with the same logic the release gate
// uses.
type unitConsumption struct {
	module   domain.Module
	unit     *ResolvedReleaseUnit
	consumed map[string]string
}

// resolveUnitConsumption resolves leniently: the input may carry the full
// commercial seed with extra roles — exactly what callers want classified,
// not rejected here (the strict gate keeps owning rejection).
func resolveUnitConsumption(item domain.DesignRevisionItem, catalog domain.Catalog) (*unitConsumption, error) {
	// #1863: which roles a definition consumes never depends on the edits.
	item.InnerEdits = nil
	unit, err := resolveReleaseUnitOpt(item, catalog, nil, false, nil, nil)
	if err != nil {
		return nil, err
	}
	module, err := catalogModuleByID(item.FurnitureDefinitionID, catalog)
	if err != nil {
		return nil, err
	}
	return &unitConsumption{
		module:   module,
		unit:     unit,
		consumed: ConsumedOptionRoles(module, item.MaterialChoices, catalog, unit.BOM),
	}, nil
}

// ResolveConsumedOptionRoles resolves one item's BOM and derives the exact
// consumed-role map (same semantics as the release gate). A resolve error
// means consumability is not computable for this item; callers that are not
// the release gate treat it as "skip the check" — the release gate stays the
// final backstop.
func ResolveConsumedOptionRoles(item domain.DesignRevisionItem, catalog domain.Catalog) (map[string]string, error) {
	resolved, err := resolveUnitConsumption(item, catalog)
	if err != nil {
		return nil, err
	}
	return resolved.consumed, nil
}

// IntersectConsumedOptionChoices filters an effective choice map down to the
// roles the item's definition consumes. BOM-neutral by construction: roles the
// resolved BOM does not consume cannot affect pricing, so dropping them never
// changes the frozen commercial truth's amounts. Skipped (ok=false, choices
// untouched) when the unit cannot resolve, and when the BOM carries NO
// manufacturing demand at all (no board parts and no hardware lines): an
// empty demand set proves nothing about any role — dropping choices there
// would fabricate commercial deltas while the release gate already blocks the
// unit for zero demand. A hardware-only BOM (fixed-ID lines, zero consumed
// roles) IS valid demand, so surplus roles converge there.
//
// Accessory groups linked to a kit the module mounts (#1620) are NEVER
// dropped either: without a key the engine mounts the group's first active
// option, so dropping a stale (invalid) explicit pick would silently swap
// "no accessory, visible rejection" for a drawn and quoted default. The
// stale value is kept and the strict release gate rejects it by name.
//
// Base-treatment roles (ZOCLO, ZOCLO_PERFIL, PATAS) are NEVER dropped: their
// consumption depends on the effective base context (project/line/preset),
// which this module-default resolve cannot see. Dropping them could desync
// the frozen choices from the pricing BOM.
func IntersectConsumedOptionChoices(item domain.DesignRevisionItem, catalog domain.Catalog) (choices map[string]string, ok bool) {
	resolved, err := resolveUnitConsumption(item, catalog)
	if err != nil {
		return item.MaterialChoices, false
	}
	if len(resolved.unit.BOM.BoardParts) == 0 && len(resolved.unit.BOM.HardwareLines) == 0 {
		return item.MaterialChoices, false
	}
	mountedAccessories := mountedAccessoryGroupCodes(resolved.module, catalog, item.MaterialChoices)
	// #1583: a bay's insert exception is never BOM-neutral to drop either.
	mountedBayKeys := mountedAccessoryBayKeys(resolved.module, catalog, item.MaterialChoices)
	filtered := make(map[string]string, len(item.MaterialChoices))
	for role, id := range item.MaterialChoices {
		_, mountedBay := mountedBayKeys[role]
		if _, consumedRole := resolved.consumed[role]; consumedRole || baseTreatmentRoles[role] || mountedAccessories[role] || mountedBay {
			filtered[role] = id
		}
	}
	return filtered, true
}

// baseTreatmentRoles are synthesized/filtered by the effective base context
// (base_treatment.go); their consumability is not derivable from the
// module-default resolve alone.
var baseTreatmentRoles = map[string]bool{
	"ZOCLO":        true,
	"ZOCLO_PERFIL": true,
	"PATAS":        true,
}

func catalogModuleByID(id string, catalog domain.Catalog) (domain.Module, error) {
	for _, candidate := range catalog.Modules {
		if candidate.ID == id {
			return candidate, nil
		}
	}
	return domain.Module{}, fmt.Errorf("catalog module %s not found", id)
}

// baseModeUsesRole reports whether the effective base mode itself consumes a
// base-treatment role (same rules as applyBaseTreatment /
// applyBaseModeToHardwareLines): the synthesized melamine plinth (ZOCLO) only
// in plinth_board, the purchased strip (ZOCLO_PERFIL) only in plinth_strip,
// and legs (PATAS) under every mode that stands on legs.
func baseModeUsesRole(mode, role string) bool {
	switch role {
	case zocloBoardRole:
		return mode == baseModePlinthBoard
	case zocloStripRole:
		return mode == baseModePlinthStrip
	case patasRole:
		return mode == baseModeLegs || mode == baseModePlinthBoard || mode == baseModePlinthStrip
	}
	return true
}

// DropUnusedBaseTreatmentChoices (#1815) completes IntersectConsumedOptionChoices
// once the caller KNOWS the effective base mode (the design-first Q1 resolves
// it per unit). A base-treatment role merged from the project-level defaults
// is dropped when the effective base mode never consumes it, the module does
// not carry its own part/line for it, and the design item did not author it:
// e.g. «Material de Zoclo» on a unit standing on legs. Such a role cannot
// reach the BOM, so dropping it is BOM-neutral, and keeping it made the frozen
// Q1 differ from the design revision forever (a commercial change that no
// requote could clear). Authored roles are design truth and always stay.
func DropUnusedBaseTreatmentChoices(item domain.DesignRevisionItem, catalog domain.Catalog, baseMode string, authored map[string]string) map[string]string {
	// A unit the release resolver cannot resolve here (e.g. a fixed module
	// with base synthesis) falls back to the base-mode rule alone: the
	// dropped role is one the design never authored, so the frozen Q1 can
	// only converge on the design revision, and pricing reads the project
	// defaults from the pricing project, never from these frozen choices.
	consumed, err := ResolveConsumedOptionRoles(item, catalog)
	if err != nil {
		consumed = nil
	}
	out := make(map[string]string, len(item.MaterialChoices))
	for role, id := range item.MaterialChoices {
		if baseTreatmentRoles[role] && strings.TrimSpace(authored[role]) == "" && !baseModeUsesRole(baseMode, role) {
			if _, own := consumed[role]; !own {
				continue
			}
		}
		out[role] = id
	}
	return out
}
