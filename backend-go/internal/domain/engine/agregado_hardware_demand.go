package engine

import (
	"fmt"
	"math"
	"strings"

	"github.com/tiagofur/muebles-backend/internal/domain"
)

// agregadoHardwareDemand is what the recipes of a furniture's agregados buy
// besides their bulk lines (#1969): every position the author placed and every
// hinge pattern of every door, bay by bay.
type agregadoHardwareDemand struct {
	lines []domain.ResolvedHardwareLine
	// bought keys the instance → hardware its positions or patterns bought:
	// the bulk lines of that hardware in its recipe die (one source of truth).
	bought map[string]map[string]bool
	// Board id prefix of the agregado (agr-<id>-) → the same hardware, and
	// whether its doors declare a pattern: neither goes through the door band.
	boughtByPrefix  map[string]map[string]bool
	patternPrefixes map[string]bool
}

func agregadoInstanceKey(inst domain.ModuleAgregadoInstance, effectiveID string) string {
	return effectiveID + "\x00" + strings.TrimSpace(inst.ID)
}

// collectAgregadoHardwareDemand mirrors TS resolveAgregadoInstance: positions
// > hinge pattern > bulk line, resolved hardwareId → instance override →
// effective choice. A group with no choice fails with its reason, unless the
// workshop declared the group optional: it never costs zero in silence.
func collectAgregadoHardwareDemand(module domain.Module, catalog domain.Catalog, optionChoices map[string]string, moduleDims formulaDims, baseClearance int, withoutHandles bool) (agregadoHardwareDemand, error) {
	demand := agregadoHardwareDemand{
		bought: map[string]map[string]bool{}, boughtByPrefix: map[string]map[string]bool{}, patternPrefixes: map[string]bool{},
	}
	var failure error
	forEachAgregadoBay(module, catalog, optionChoices, moduleDims, baseClearance, func(inst domain.ModuleAgregadoInstance, effectiveID string, agr domain.Agregado, _ int, unit agregadoUnit) {
		if failure == nil {
			failure = demand.addBay(inst, effectiveID, agr, unit, catalog, optionChoices, withoutHandles)
		}
	})
	return demand, failure
}

func (d *agregadoHardwareDemand) addBay(inst domain.ModuleAgregadoInstance, effectiveID string, agr domain.Agregado, unit agregadoUnit, catalog domain.Catalog, optionChoices map[string]string, withoutHandles bool) error {
	key := agregadoInstanceKey(inst, effectiveID)
	prefix := fmt.Sprintf("agr-%s-", effectiveID)
	buy := func(hardwareID string) {
		for _, index := range []struct {
			set map[string]map[string]bool
			key string
		}{{d.bought, key}, {d.boughtByPrefix, prefix}} {
			if index.set[index.key] == nil {
				index.set[index.key] = map[string]bool{}
			}
			index.set[index.key][hardwareID] = true
		}
	}
	lineKey := strings.TrimSpace(inst.ID)
	if lineKey == "" {
		lineKey = effectiveID
	}

	positions := map[string]int{}
	for _, comp := range agr.Components {
		if comp.Overrides == nil {
			continue
		}
		for pi := range comp.Overrides.HardwarePlacements {
			p := &comp.Overrides.HardwarePlacements[pi]
			if p.CountRule != nil || (withoutHandles && isHandleRole(p.OptionRole)) {
				continue
			}
			if strings.TrimSpace(p.HardwareID) == "" && strings.TrimSpace(p.OptionRole) == "" {
				return fmt.Errorf("hardware placement on component %s has neither hardwareId nor optionRole (#1147)", comp.ComponentID)
			}
			hardwareID := hingeCountRuleResolvedHardware(p, inst, optionChoices, nil)
			if hardwareID == "" {
				if err := missingAgregadoHardwareChoice(catalog, agr, p.OptionRole); err != nil {
					return err
				}
				continue
			}
			hw, err := ResolveHardware(domain.HardwareLine{ID: "placement-" + comp.ComponentID, HardwareID: hardwareID}, optionChoices, catalog.Hardware)
			if err != nil {
				return fmt.Errorf("placement demand on component %s: %w", comp.ComponentID, err)
			}
			landed, err := placementCopyCount(*p, max(comp.Quantity, 1), comp.ComponentID)
			if err != nil {
				return err
			}
			positions[hw.ID] += landed
		}
	}
	for _, hardwareID := range sortedKeys(positions) {
		buy(hardwareID)
		d.lines = append(d.lines, domain.ResolvedHardwareLine{
			ID:       fmt.Sprintf("placement-agr-%s-u%d-%s", lineKey, unit.index, hardwareID),
			Quantity: float64(positions[hardwareID]), OptionRole: "POSITIONED", HardwareID: hardwareID,
		})
	}

	type hinges struct {
		quantity   int
		role       string
		overflowMm float64
		overflow   domain.HingeCount
	}
	bands := map[string]*hinges{}
	for _, pattern := range hingePatternsOf(agr) {
		d.patternPrefixes[prefix] = true
		policy := catalog.ConstructionPolicy.HingeDemandForComponent(pattern.door.ComponentID)
		if hingeCountRuleResolvedHardware(pattern.placement, inst, optionChoices, policy) == "" {
			role := strings.TrimSpace(pattern.placement.OptionRole)
			if role == "" {
				role = domain.HingeDemandEffectiveRole(policy)
			}
			if err := missingAgregadoHardwareChoice(catalog, agr, role); err != nil {
				return err
			}
			continue
		}
		resolved, ok := resolveHingePattern(pattern, agr, inst, catalog, optionChoices, unit)
		if !ok {
			continue
		}
		entry := bands[resolved.hardwareID]
		if entry == nil {
			entry = &hinges{role: resolved.role}
			bands[resolved.hardwareID] = entry
		}
		entry.quantity += resolved.count.Hinges * max(pattern.door.Quantity, 1)
		if resolved.count.AboveLastBand && resolved.doorHeightMm > entry.overflowMm {
			entry.overflowMm, entry.overflow = resolved.doorHeightMm, resolved.count
		}
	}
	for _, hardwareID := range sortedKeys(bands) {
		entry := bands[hardwareID]
		buy(hardwareID)
		line := domain.ResolvedHardwareLine{
			ID:       fmt.Sprintf("%sagr-%s-u%d-%s", domain.HingeDemandLinePrefix, lineKey, unit.index, hardwareID),
			Quantity: float64(entry.quantity), DescriptionOverride: domain.HingeDemandLineDescription,
			OptionRole: entry.role, HardwareID: hardwareID,
		}
		if entry.overflowMm > 0 {
			line.Notice = domain.HingeDemandAboveLastBandMessage(entry.overflowMm, entry.overflow)
		}
		d.lines = append(d.lines, line)
	}
	return nil
}

// missingAgregadoHardwareChoice names a group nobody chose; nil when the
// workshop declared it optional (the same rule the layout applies).
func missingAgregadoHardwareChoice(catalog domain.Catalog, agr domain.Agregado, role string) error {
	role = strings.TrimSpace(role)
	if group := findOptionGroupByCode(catalog, role); group != nil && !group.Required {
		return nil
	}
	return fmt.Errorf("falta elegir el herraje del grupo %q que lleva el agregado %s", role, agr.Code)
}

// doorsOutsideAgregadoDemand leaves out of the door band the doors whose
// agregado already bought their hinges, by pattern or by fixed position.
func (d agregadoHardwareDemand) doorsOutsideAgregadoDemand(parts []domain.BoardPart, catalog domain.Catalog, optionChoices map[string]string) []domain.BoardPart {
	if len(d.boughtByPrefix) == 0 && len(d.patternPrefixes) == 0 {
		return parts
	}
	kept := make([]domain.BoardPart, 0, len(parts))
	for _, part := range parts {
		covered := false
		for prefix := range d.patternPrefixes {
			covered = covered || strings.HasPrefix(part.ID, prefix)
		}
		for prefix, bought := range d.boughtByPrefix {
			if !covered && strings.HasPrefix(part.ID, prefix) {
				role := domain.HingeDemandEffectiveRole(catalog.ConstructionPolicy.HingeDemandForComponent(part.CatalogComponentID))
				covered = bought[strings.TrimSpace(optionChoices[role])]
			}
		}
		if !covered {
			kept = append(kept, part)
		}
	}
	return kept
}

// agregadoBulkLines are the lines one instance's recipe declares, without the
// hardware its positions or patterns already bought.
func agregadoBulkLines(inst domain.ModuleAgregadoInstance, catalog domain.Catalog, optionChoices map[string]string, bought map[string]map[string]bool) []domain.HardwareLine {
	effectiveID := ResolveEffectiveAgregadoID(inst, optionChoices)
	agr, ok := findAgregado(catalog, effectiveID)
	if !ok {
		return nil
	}
	covered := bought[agregadoInstanceKey(inst, effectiveID)]
	lines := make([]domain.HardwareLine, 0, len(agr.HardwareLines))
	for _, line := range agr.HardwareLines {
		// TS parity: the hardware chosen for THIS instance wins.
		if override := strings.TrimSpace(inst.OptionOverrides[line.OptionRole]); override != "" {
			line.HardwareID = override
		}
		if covered[resolvedBulkHardwareID(line, optionChoices)] {
			continue
		}
		line.Quantity *= math.Max(float64(inst.Quantity), 1)
		lines = append(lines, line)
	}
	return lines
}
