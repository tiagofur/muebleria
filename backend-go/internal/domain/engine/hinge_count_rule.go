package engine

import (
	"math"
	"strings"

	"github.com/tiagofur/muebles-backend/internal/domain"
)

// #1579 PR2 — the hinge COUNT RULE pattern on aggregate-door recipes
// (AGR-PUE-*): one placement with CountRule is a PATTERN, not a piece. The
// engine expands it to as many positions as the door's effective demand
// buys (component exception → the chosen hinge's table → factory policy →
// library ladder — domain.HingeDemandForDoor) with the door board's REAL
// dimensions for that bay, and the demand prices through the exclusive
// hingeband-agr-… line (no module-band duplicate, no recipe bulk of the
// same hardware). Fixed placements of the same hardware are authored intent
// and win: the pattern neither duplicates nor demands. A door with no
// CountRule anywhere behaves byte-identically.
//
// TS parity: packages/domain/src/agregados.ts
// (expandHingeCountRulePositions + resolveAgregadoInstance count-rule path)
// and engine/bom.ts (context + module-band exclusion). The shared
// hingeDemandBands fixture pins the ladder; the position distribution is
// mirrored arithmetic (extremes at the offsets, intermediates even).
//
// #1721: under an opening grip (gola/rebase) the front pass A3 shortens the
// door board AFTER this expansion froze mm positions — the pattern carries
// its CountRule on every expanded position and the pass re-distributes it
// over the final length (opening_layout_pass.go). The
// COUNT stays the bought demand: la compra no cambia.

// hingeCountRuleYs returns the door-local Y positions (mm from the door
// bottom) of the pattern: first at the bottom offset, last at height minus
// the top offset, intermediates distributed evenly. Count 1 centers on the
// door. Mirrors TS expandHingeCountRulePositions.
func hingeCountRuleYs(bottomMm, topMm, heightMm float64, count int) []float64 {
	if !(heightMm > 0) || count <= 0 {
		return nil
	}
	if count == 1 {
		return []float64{heightMm / 2}
	}
	bottom := math.Max(0, bottomMm)
	top := math.Max(0, topMm)
	first := math.Min(bottom, heightMm/2)
	last := heightMm - math.Min(top, heightMm/2)
	if last-first <= 0 {
		return []float64{heightMm / 2}
	}
	ys := make([]float64, 0, count)
	ys = append(ys, first)
	for i := 1; i < count-1; i++ {
		ys = append(ys, first+((last-first)*float64(i))/float64(count-1))
	}
	ys = append(ys, last)
	return ys
}

// hingePattern is one hinge count pattern of an aggregate's door (#1969: a
// two-door recipe carries one per leaf, and each leaf buys its own hinges).
type hingePattern struct {
	door      *domain.ComponentInstance
	placement *domain.HardwarePlacement
}

// hingePatternsOf returns the patterns declared on the doors
// (placementOverride puerta) of the recipe, in recipe order.
func hingePatternsOf(agr domain.Agregado) []hingePattern {
	var patterns []hingePattern
	for ci := range agr.Components {
		comp := &agr.Components[ci]
		if comp.PlacementOverride == nil || *comp.PlacementOverride != domain.PlacementPuerta || comp.Overrides == nil {
			continue
		}
		for pi := range comp.Overrides.HardwarePlacements {
			if comp.Overrides.HardwarePlacements[pi].CountRule != nil {
				patterns = append(patterns, hingePattern{door: comp, placement: &comp.Overrides.HardwarePlacements[pi]})
			}
		}
	}
	return patterns
}

// resolvedHingePattern is what one pattern buys and draws in one bay.
type resolvedHingePattern struct {
	hardwareID   string
	role         string
	count        domain.HingeCount
	doorHeightMm float64
}

// resolveHingePattern applies the demand ladder to one pattern. ok is false
// when it buys nothing here: no choice for its group, or fixed positions of
// the same hardware (the author's intent wins).
func resolveHingePattern(p hingePattern, agr domain.Agregado, inst domain.ModuleAgregadoInstance, catalog domain.Catalog, optionChoices map[string]string, unit agregadoUnit) (resolvedHingePattern, bool) {
	hardwareID := hingeCountRuleResolvedHardware(p.placement, inst, optionChoices, catalog.ConstructionPolicy.HingeDemandForComponent(p.door.ComponentID))
	if hardwareID == "" || hingeCountRuleFixedSameHardware(catalog, agr, inst, optionChoices, hardwareID) {
		return resolvedHingePattern{}, false
	}
	var hinge *domain.Hardware
	if found, ok := findHardwareByID(catalog, hardwareID); ok {
		hinge = &found
	}
	doorHeight, doorWidth := hingeCountRuleDoorDims(catalog, p.door, unit, optionChoices)
	policy := catalog.ConstructionPolicy.HingeDemandForDoor(p.door.ComponentID, hinge)
	count := domain.ResolveHingeCount(doorHeight, int(math.Round(doorWidth)), policy)
	if count.Hinges <= 0 {
		return resolvedHingePattern{}, false
	}
	return resolvedHingePattern{hardwareID: hardwareID, role: domain.HingeDemandEffectiveRole(policy), count: count, doorHeightMm: doorHeight}, true
}

// hingeCountRuleDoorDims evaluates the door board's REAL dimensions for the
// unit: the catalog component's formulas against the unit box (PW/PH of the
// bay, effective T — the same frame expandComponentInstances uses), falling back to
// the instance overrides and then the box. Mirrors the TS evaluation in
// engine/bom.ts countRuleContext.
func hingeCountRuleDoorDims(catalog domain.Catalog, comp *domain.ComponentInstance, unit agregadoUnit, optionChoices map[string]string) (heightMm, widthMm float64) {
	heightMm = unit.h
	widthMm = unit.w
	catalogComp, ok := findComponent(catalog, comp.ComponentID)
	doorT := legacyEnvelopeThicknessMm
	if ok {
		// #1852: the door's own effective thickness — the T its cut uses.
		doorT = componentThicknessOrLegacy(catalogComp, optionChoices, catalog)
		dims := formulaDims{
			W: int(math.Round(unit.w)), H: int(math.Round(unit.h)), D: int(math.Round(unit.d)),
			PW: int(math.Round(unit.w)), PH: int(math.Round(unit.h)), PD: int(math.Round(unit.d)),
			T: doorT,
		}
		if catalogComp.LengthFormula != "" {
			if v, err := evaluatePartFormula(catalogComp.LengthFormula, dims); err == nil && v > 0 {
				heightMm = float64(v)
			}
		} else if catalogComp.LengthMm > 0 {
			heightMm = float64(catalogComp.LengthMm)
		}
		if catalogComp.WidthFormula != "" {
			if v, err := evaluatePartFormula(catalogComp.WidthFormula, dims); err == nil && v > 0 {
				widthMm = float64(v)
			}
		} else if catalogComp.WidthMm > 0 {
			widthMm = float64(catalogComp.WidthMm)
		}
	}
	if comp.Overrides != nil {
		if comp.Overrides.LengthFormula != "" {
			if v, err := evaluatePartFormula(comp.Overrides.LengthFormula, formulaDims{
				W: int(math.Round(unit.w)), H: int(math.Round(unit.h)), D: int(math.Round(unit.d)),
				PW: int(math.Round(unit.w)), PH: int(math.Round(unit.h)), PD: int(math.Round(unit.d)),
				T: doorT,
			}); err == nil && v > 0 {
				heightMm = float64(v)
			}
		}
		if comp.Overrides.WidthFormula != "" {
			if v, err := evaluatePartFormula(comp.Overrides.WidthFormula, formulaDims{
				W: int(math.Round(unit.w)), H: int(math.Round(unit.h)), D: int(math.Round(unit.d)),
				PW: int(math.Round(unit.w)), PH: int(math.Round(unit.h)), PD: int(math.Round(unit.d)),
				T: doorT,
			}); err == nil && v > 0 {
				widthMm = float64(v)
			}
		}
	}
	return heightMm, widthMm
}

// hingeCountRuleResolvedHardware resolves the pattern's hardware identity:
// concrete id → instance option override → effective option choices. Empty
// when the role has no choice anywhere (the quote gate owns that failure).
func hingeCountRuleResolvedHardware(pattern *domain.HardwarePlacement, inst domain.ModuleAgregadoInstance, optionChoices map[string]string, preHingePolicy *domain.HingeDemandPolicy) string {
	if id := strings.TrimSpace(pattern.HardwareID); id != "" {
		return id
	}
	role := strings.TrimSpace(pattern.OptionRole)
	if role == "" {
		role = domain.HingeDemandEffectiveRole(preHingePolicy)
	}
	if id := strings.TrimSpace(inst.OptionOverrides[role]); id != "" {
		return id
	}
	return strings.TrimSpace(optionChoices[role])
}

// hingeCountRuleFixedSameHardware reports whether the recipe carries a FIXED
// placement (no count rule) of the same resolved hardware — authored intent
// wins: the pattern stays out of demand and drawing.
func hingeCountRuleFixedSameHardware(catalog domain.Catalog, agr domain.Agregado, inst domain.ModuleAgregadoInstance, optionChoices map[string]string, hardwareID string) bool {
	for _, comp := range agr.Components {
		if comp.Overrides == nil {
			continue
		}
		for _, p := range comp.Overrides.HardwarePlacements {
			if p.CountRule != nil {
				continue
			}
			resolved := hingeCountRuleResolvedHardware(&p, inst, optionChoices, catalog.ConstructionPolicy.HingeDemandForComponent(comp.ComponentID))
			if resolved != "" && resolved == hardwareID {
				return true
			}
		}
	}
	return false
}

// expandHingeCountRuleComponentsForUnit expands the pattern placements of
// the unit's components into concrete positions (drawing layout for hosts).
// Components without a count rule pass through untouched; a suppressed
// pattern (fixed wins, no choice, no usable dims) is dropped from the
// drawing — drilled equals bought. The expansion happens BEFORE the opening
// front pass, so the positions are frozen against the UNTRIMMED door: they
// keep their CountRule (#1721) so that pass can re-distribute them over the
// door's final length. The bool tells whether any pattern was expanded.
func expandHingeCountRuleComponentsForUnit(agr domain.Agregado, inst domain.ModuleAgregadoInstance, catalog domain.Catalog, optionChoices map[string]string, unit agregadoUnit) ([]domain.ComponentInstance, bool) {
	patterns := hingePatternsOf(agr)
	if len(patterns) == 0 {
		return agr.Components, false
	}
	positions := make(map[*domain.HardwarePlacement][]float64, len(patterns))
	for _, p := range patterns {
		if resolved, ok := resolveHingePattern(p, agr, inst, catalog, optionChoices, unit); ok {
			positions[p.placement] = hingeCountRuleYs(p.placement.CountRule.EndOffsetBottomMm, p.placement.CountRule.EndOffsetTopMm, resolved.doorHeightMm, resolved.count.Hinges)
		}
	}
	expandedAny := false
	out := append([]domain.ComponentInstance(nil), agr.Components...)
	for i := range out {
		if out[i].Overrides == nil {
			continue
		}
		source := out[i].Overrides.HardwarePlacements
		placements := make([]domain.HardwarePlacement, 0, len(source))
		for pi := range source {
			if source[pi].CountRule == nil {
				placements = append(placements, source[pi])
				continue
			}
			for _, y := range positions[&source[pi]] {
				expanded := source[pi]
				expanded.RelativePosition.YMm = y
				expanded.RelativePosition.YFormula = ""
				placements = append(placements, expanded)
				expandedAny = true
			}
		}
		out[i].Overrides = cloneOverridesWithPlacements(out[i].Overrides, placements)
	}
	return out, expandedAny
}

// cloneOverridesWithPlacements returns a NEW ComponentOverrides carrying the
// given placements. The instance copy above shares the Overrides POINTER with
// the caller's catalog entry (#1710): assigning HardwarePlacements in place
// rewrote the shared recipe, so the estimate pass (choices=nil, which drops
// the pattern) silently stripped the count rule from the live catalog and
// every later resolution in the same process bought jaladera-only. The
// pattern lives in the recipe; expansions are per-resolution views.
//
// The clone still SHARES Edges, RotateX/Y/Z and the rule pointers with the
// recipe — fine today because the engine only READS them per resolution
// (#1710 review): any future per-resolution write to those fields needs the
// same clone treatment, or it corrupts the shared catalog again.
func cloneOverridesWithPlacements(src *domain.ComponentInstanceOverrides, placements []domain.HardwarePlacement) *domain.ComponentInstanceOverrides {
	if src == nil {
		return nil
	}
	clone := *src
	clone.HardwarePlacements = placements
	return &clone
}

// findHardwareByID resolves one catalog hardware by exact id.
func findHardwareByID(catalog domain.Catalog, id string) (domain.Hardware, bool) {
	for _, hw := range catalog.Hardware {
		if hw.ID == id {
			return hw, true
		}
	}
	return domain.Hardware{}, false
}
