package engine

import (
	"fmt"
	"math"
	"strings"

	"github.com/tiagofur/muebles-backend/internal/domain"
)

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
		spaceW := float64(dims.W)
		spaceH := float64(dims.H)
		spaceD := float64(dims.D)
		if agrInst.Dimensions != nil {
			if agrInst.Dimensions.WidthFormula != "" {
				if v, err := evaluatePartFormula(agrInst.Dimensions.WidthFormula, parentDims); err == nil {
					spaceW = float64(v)
				}
			} else if agr.WidthMm > 0 {
				spaceW = float64(agr.WidthMm)
			}
			if agrInst.Dimensions.HeightFormula != "" {
				if v, err := evaluatePartFormula(agrInst.Dimensions.HeightFormula, parentDims); err == nil {
					spaceH = float64(v)
				}
			} else if agr.HeightMm > 0 {
				spaceH = float64(agr.HeightMm)
			}
			if agrInst.Dimensions.DepthFormula != "" {
				if v, err := evaluatePartFormula(agrInst.Dimensions.DepthFormula, parentDims); err == nil {
					spaceD = float64(v)
				}
			} else if agr.DepthMm > 0 {
				spaceD = float64(agr.DepthMm)
			}
		} else {
			if agr.WidthMm > 0 {
				spaceW = float64(agr.WidthMm)
			}
			if agr.HeightMm > 0 {
				spaceH = float64(agr.HeightMm)
			}
			if agr.DepthMm > 0 {
				spaceD = float64(agr.DepthMm)
			}
		}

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
