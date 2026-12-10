package engine

import (
	"fmt"
	"strings"

	"github.com/tiagofur/muebles-backend/internal/domain"
)

// AgregadoNotFoundError is the fail-closed rejection of #1564: an agregado
// instance whose effective id (instance override, group choice or the
// instance's own fallback) names nothing in the catalog. Before #1564 the
// quote of a non-composed module skipped that bay in silence — no boards,
// no hardware, no kit — and the #826 consumption dropped the choice, so the
// NEXT resolve fell back to the default agregado without anyone noticing.
// The message keeps the historical "agregado not found: <id>" prefix the
// composed arm and TS bom.ts (R-5) already emit.
type AgregadoNotFoundError struct {
	AgregadoID string
	OptionRole string
	InstanceID string
	// FromChoice is true when the id came from a choice or an instance
	// override, false when it is the instance's own catalog fallback.
	FromChoice bool
}

func (e *AgregadoNotFoundError) Error() string {
	msg := fmt.Sprintf("agregado not found: %s", e.AgregadoID)
	if e.OptionRole != "" {
		msg += fmt.Sprintf(" (role %s)", e.OptionRole)
	}
	return msg
}

// agregadoInstancesOf lists the structure's agregado instances and the
// module's own, in the order every resolve walks them.
func agregadoInstancesOf(module domain.Module, catalog domain.Catalog) []domain.ModuleAgregadoInstance {
	return append(append([]domain.ModuleAgregadoInstance{}, structureAgregadosOf(module, catalog)...), module.Agregados...)
}

// validateEffectiveAgregadosExist rejects the first agregado instance whose
// effective id is set but missing from the catalog. An empty effective id is
// left to each arm (the composed one already rejects it by role).
func validateEffectiveAgregadosExist(module domain.Module, catalog domain.Catalog, choices map[string]string) error {
	for _, inst := range agregadoInstancesOf(module, catalog) {
		effectiveID := ResolveEffectiveAgregadoID(inst, choices)
		if effectiveID == "" {
			continue
		}
		if _, ok := findAgregado(catalog, effectiveID); ok {
			continue
		}
		return &AgregadoNotFoundError{
			AgregadoID: effectiveID,
			OptionRole: strings.TrimSpace(inst.OptionRole),
			InstanceID: strings.TrimSpace(inst.ID),
			FromChoice: effectiveID != strings.TrimSpace(inst.AgregadoID),
		}
	}
	return nil
}
