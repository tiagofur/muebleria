package engine

import (
	"fmt"
	"math"
	"strings"

	"github.com/tiagofur/muebles-backend/internal/domain"
)

// agregadoSubspaceBox is the ONE size rule of an agregado bay (#1857), shared
// by the cut list, the layout, the assemblies and the hardware demand, and
// mirrored by TS resolveAgregadoSubspaceBox: the instance formula wins; with
// no formula the recipe's own width and height apply, but NEVER its depth — a
// door recipe declares the 18 mm of its board, and its bay is as deep as the
// furniture. A formula that gives nothing positive falls back to the furniture.
func agregadoSubspaceBox(inst domain.ModuleAgregadoInstance, agr domain.Agregado, parent formulaDims) (w, h, d float64) {
	formulas := domain.AgregadoDimensions{}
	if inst.Dimensions != nil {
		formulas = *inst.Dimensions
	}
	side := func(formula string, own, furniture int) float64 {
		if strings.TrimSpace(formula) != "" {
			if v, err := evaluatePartFormula(formula, parent); err == nil && v > 0 {
				return float64(v)
			}
			return float64(furniture)
		}
		if own > 0 {
			return float64(own)
		}
		return float64(furniture)
	}
	return side(formulas.WidthFormula, agr.WidthMm, parent.W),
		side(formulas.HeightFormula, agr.HeightMm, parent.H),
		side(formulas.DepthFormula, 0, parent.D)
}

// expandAgregadoParts expands agregado instances into cut-list parts.
//
// Agregados from structure and module (#442 / #434 / #54c93646 parity with
// layout.go and TS bom.ts): evaluate sub-space box + units and disambiguate
// sibling agregado instances with stable instance tags so part identities
// match between BOM, layout and machining evidence without colliding on copy-0.
// #1472/#1473: counts and identity keys use the effectiveAgregadoID resolved by role.
func expandAgregadoParts(
	agregadoInstances []domain.ModuleAgregadoInstance,
	catalog domain.Catalog,
	dims formulaDims,
	envelopeT int,
	optionChoices map[string]string,
	baseMode string,
	baseClearance int,
) ([]domain.BoardPart, error) {
	parts := []domain.BoardPart{}
	agregadoInstanceCount := map[string]int{}
	for _, inst := range agregadoInstances {
		effectiveID := ResolveEffectiveAgregadoID(inst, optionChoices)
		agregadoInstanceCount[effectiveID]++
	}
	seenInstanceIDs := map[string]bool{}
	for _, agrInst := range agregadoInstances {
		effectiveAgregadoID := ResolveEffectiveAgregadoID(agrInst, optionChoices)
		if effectiveAgregadoID == "" {
			return nil, fmt.Errorf("agregado role %q has no selection and instance has no fallback agregadoId", agrInst.OptionRole)
		}
		agr, ok := findAgregado(catalog, effectiveAgregadoID)
		if !ok {
			return nil, fmt.Errorf("agregado not found: %s", effectiveAgregadoID)
		}
		instanceTag := ""
		if agregadoInstanceCount[effectiveAgregadoID] > 1 {
			instanceID := strings.TrimSpace(agrInst.ID)
			if instanceID == "" {
				return nil, fmt.Errorf("repeated agregado %s requires a stable instance id", effectiveAgregadoID)
			}
			identityKey := effectiveAgregadoID + "\x00" + instanceID
			if seenInstanceIDs[identityKey] {
				return nil, fmt.Errorf("repeated agregado %s has duplicate instance id %s", effectiveAgregadoID, instanceID)
			}
			seenInstanceIDs[identityKey] = true
			instanceTag = fmt.Sprintf("instance-%s-", instanceID)
		}
		parentDims := formulaDims{
			W: dims.W, H: dims.H, D: dims.D,
			PW: dims.W, PH: dims.H, PD: dims.D,
			T: envelopeT, B: baseClearance,
		}
		spaceW, spaceH, spaceD := agregadoSubspaceBox(agrInst, agr, parentDims)

		quantity := agrInst.Quantity
		if quantity <= 0 {
			quantity = 1
		}
		units := agregadoSubspaceUnits(quantity, spaceW, spaceH, spaceD, 0, 0, 0, agrInst.LayoutDirection, agrInst.GapMm)
		// #1386: mirror expandLayoutAgregado — pose formulas using i/N make
		// every unit full-size so BOM piece identities and dims match the
		// layout exactly (the split stays off when formulas distribute).
		if formulaUsesCopyIndex(agrInst.Position) {
			units = make([]agregadoUnit, 0, quantity)
			for idx := 0; idx < quantity; idx++ {
				units = append(units, agregadoUnit{index: idx, w: spaceW, h: spaceH, d: spaceD})
			}
		}
		for _, unit := range units {
			unitDims := formulaDims{
				W:  int(math.Round(unit.w)),
				H:  int(math.Round(unit.h)),
				D:  int(math.Round(unit.d)),
				PW: int(math.Round(unit.w)),
				PH: int(math.Round(unit.h)),
				PD: int(math.Round(unit.d)),
				T:  envelopeT,
				B:  baseClearance,
			}
			idPrefix := fmt.Sprintf("agr-%s-%su%d-", effectiveAgregadoID, instanceTag, unit.index)
			// #1493: reglas de dimensión por variante de ESTA bahía (mismo
			// contexto que la vía de tableros del layout).
			agrParts, err := expandComponentInstances(
				filterInstancesForBaseMode(agr.Components, catalog, baseMode),
				catalog, unitDims, idPrefix, optionChoices, baseClearance,
				agregadoDimensionRuleContext(agr, unit),
			)
			if err != nil {
				return nil, err
			}
			parts = append(parts, agrParts...)
		}
	}

	return parts, nil
}
