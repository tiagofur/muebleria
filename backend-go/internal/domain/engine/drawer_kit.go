package engine

import (
	"strings"

	"github.com/tiagofur/muebles-backend/internal/domain"
)

// drawerCommercialKit (#1969) is the kit a DRAWER recipe declares for the
// whole assembly: one per drawer, whatever its size. Recipes whose variants
// carry their own kit answer by variant instead. "" when nothing is bought:
// hinge and lift kits are not drawer kits (doors buy hinges per position or
// per height band). Mirrors TS drawerCommercialKit.
func drawerCommercialKit(agr domain.Agregado, catalog domain.Catalog) string {
	if agr.CommercialKitHardwareID == nil || agregadoDeclaresVariantKit(agr) {
		return ""
	}
	kit := strings.TrimSpace(*agr.CommercialKitHardwareID)
	if kit == "" || !isDrawerAgregado(agr, kit, catalog) {
		return ""
	}
	return kit
}

// isDrawerAgregado reads what the recipe declares, never its name or code:
// the drawer-family marker, a member that travels with the drawer or is one of
// its sides, a drawer front, or a kit drawn as a slide.
func isDrawerAgregado(agr domain.Agregado, kit string, catalog domain.Catalog) bool {
	if agr.DrawerSystem != nil {
		return true
	}
	for _, member := range agr.RigidMembers {
		if strings.TrimSpace(member.ActorMembership) == "actor:drawer" || strings.HasPrefix(member.Role, "drawer_side") {
			return true
		}
	}
	for _, inst := range agr.Components {
		for _, comp := range catalog.Components {
			if comp.ID == inst.ComponentID && boardPlacementLabel(comp, inst) == string(domain.PlacementFrenteCajon) {
				return true
			}
		}
	}
	for _, hw := range catalog.Hardware {
		if hw.ID == kit {
			return hw.PreviewShape != nil && strings.TrimSpace(*hw.PreviewShape) == "slide"
		}
	}
	return false
}

// moduleOwnHardware is what the furniture itself already buys, by bulk line or
// by position: a drawer kit listed there by hand is never bought twice.
func moduleOwnHardware(module domain.Module, optionChoices map[string]string, placed map[string]int) map[string]bool {
	own := make(map[string]bool, len(module.HardwareLines)+len(placed))
	for _, line := range module.HardwareLines {
		own[resolvedBulkHardwareID(line, optionChoices)] = true
	}
	for hardwareID := range placed {
		own[hardwareID] = true
	}
	return own
}
