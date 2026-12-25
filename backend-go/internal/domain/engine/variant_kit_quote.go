package engine

import (
	"errors"
	"fmt"
	"math"
	"slices"
	"strings"

	"github.com/tiagofur/muebles-backend/internal/domain"
)

// #1493 slice 3: el kit comercial de la variante se cotiza POR BAHÍA. Una
// receta que declara kits por variante (una altura Blum MERIVOBOX N/M/K/E =
// un kit) no tenía ninguna línea de kit en la cotización — el BOM del resolve
// (role commercial_kit) sólo lo ve la simulación de receta. Aquí cada bahía
// resuelve SU variante y aporta la línea del kit efectivo (1 por bahía).
//
// Contrato:
//   - Sólo recetas que declaran kits POR VARIANTE generan líneas: las recetas
//     legacy (kit a nivel agregado o sin kit) quedan byte-idénticas.
//   - Una bahía donde ninguna variante cabe NO aporta kit (el layout la
//     rechaza visiblemente via assemblyRejections; la cotización no inventa
//     demanda para un cajón que no se dibuja).
//   - Si la receta ya autoriza una línea bulk que resuelve al mismo kit, no
//     se duplica (posiciones/autoría mandan, mismo orden de dedupe que TS).
func collectVariantKitHardwareLines(
	module domain.Module,
	catalog domain.Catalog,
	optionChoices map[string]string,
	dims formulaDims,
	baseClearance int,
) []domain.HardwareLine {
	lines := make([]domain.HardwareLine, 0)
	forEachAgregadoBay(module, catalog, optionChoices, dims, baseClearance, func(inst domain.ModuleAgregadoInstance, effectiveID string, agr domain.Agregado, quantity int, unit agregadoUnit) {
		if !agregadoDeclaresVariantKit(agr) {
			return
		}
		params := AssemblyResolutionParams{WidthMm: unit.w, HeightMm: unit.h, DepthMm: unit.d}
		selected, err := SelectAgregadoVariants(agr, params)
		if err != nil {
			return
		}
		kit, err := EffectiveKitHardwareID(agr, selected)
		if err != nil || kit == "" {
			return
		}
		instanceKey := strings.TrimSpace(inst.ID)
		if instanceKey == "" {
			instanceKey = effectiveID
		}
		// #1502: los accesorios elegidos para ESTE kit se cotizan por
		// bahía — demanda adicional que NO participa del dedupe contra
		// bulk del kit principal (ese dedupe sólo evita duplicar el kit,
		// nunca sus accesorios). Sin elección cotiza la primera opción
		// activa, la misma que el layout dibuja (effectiveAccessoryChoice).
		lines = append(lines, collectAccessoryKitHardwareLines(catalog, optionChoices, kit, instanceKey, unit.index, agregadoAssemblyInstanceID(inst, quantity, unit.index))...)
		if agregadoBulkLinesReferenceKit(agr, optionChoices, kit) {
			return
		}
		lines = append(lines, domain.HardwareLine{
			ID:         fmt.Sprintf("kit-agr-%s-u%d", instanceKey, unit.index),
			Quantity:   1,
			OptionRole: "COMMERCIAL_KIT",
			HardwareID: kit,
		})
	})
	return lines
}

// forEachAgregadoBay visits every physical bay (unit) of the module's agregado
// instances with the exact space chain of the parts expansion and the layout.
func forEachAgregadoBay(
	module domain.Module,
	catalog domain.Catalog,
	optionChoices map[string]string,
	dims formulaDims,
	baseClearance int,
	visit func(inst domain.ModuleAgregadoInstance, effectiveID string, agr domain.Agregado, quantity int, unit agregadoUnit),
) {
	instances := append(append([]domain.ModuleAgregadoInstance{}, structureAgregadosOf(module, catalog)...), module.Agregados...)
	for _, inst := range instances {
		effectiveID := ResolveEffectiveAgregadoID(inst, optionChoices)
		if effectiveID == "" {
			continue
		}
		agr, ok := findAgregado(catalog, effectiveID)
		if !ok {
			continue
		}
		quantity := inst.Quantity
		if quantity <= 0 {
			quantity = 1
		}
		parentDims := formulaDims{
			W: dims.W, H: dims.H, D: dims.D,
			PW: dims.W, PH: dims.H, PD: dims.D,
			T: envelopeThicknessMm(module.StructureID, optionChoices, catalog), B: baseClearance,
		}
		// Cadena de fallback EXACTA del layout (layout.go) y de la expansión de
		// partes (resolve.go): fórmula vacía o fallada → externalDims de la
		// receta → dims del módulo. Review slice 3 (blocker): con externalDims
		// + fórmulas parciales el quote cotizaba contra la caja equivocada.
		spaceW, spaceH, spaceD := float64(dims.W), float64(dims.H), float64(dims.D)
		if inst.Dimensions != nil {
			if inst.Dimensions.WidthFormula != "" {
				if v, err := evaluatePartFormula(inst.Dimensions.WidthFormula, parentDims); err == nil {
					spaceW = float64(v)
				}
			} else if agr.WidthMm > 0 {
				spaceW = float64(agr.WidthMm)
			}
			if inst.Dimensions.HeightFormula != "" {
				if v, err := evaluatePartFormula(inst.Dimensions.HeightFormula, parentDims); err == nil {
					spaceH = float64(v)
				}
			} else if agr.HeightMm > 0 {
				spaceH = float64(agr.HeightMm)
			}
			if inst.Dimensions.DepthFormula != "" {
				if v, err := evaluatePartFormula(inst.Dimensions.DepthFormula, parentDims); err == nil {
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

		units := agregadoSubspaceUnits(quantity, spaceW, spaceH, spaceD, 0, 0, 0, inst.LayoutDirection, inst.GapMm)
		// #1386: pose formulas with i/N make every unit full-size (the split
		// stays off) — mirror of resolve.go's parts expansion and the TS quote,
		// so the kit per bay matches the bay the layout draws (review slice 3).
		if formulaUsesCopyIndex(inst.Position) {
			units = make([]agregadoUnit, 0, quantity)
			for idx := 0; idx < quantity; idx++ {
				units = append(units, agregadoUnit{index: idx, w: spaceW, h: spaceH, d: spaceD})
			}
		}
		for _, unit := range units {
			visit(inst, effectiveID, agr, quantity, unit)
		}
	}
}

// collectVariantNotices (#1852) names every bay whose variant selection
// failed: it quotes with its base measures (no rule, no variant kit), and the
// quote must say so. Unique, in bay order. Mirrors the notices of TS
// resolveComposedModule.
func collectVariantNotices(
	module domain.Module,
	catalog domain.Catalog,
	optionChoices map[string]string,
	dims formulaDims,
	baseClearance int,
) []string {
	var notices []string
	forEachAgregadoBay(module, catalog, optionChoices, dims, baseClearance, func(_ domain.ModuleAgregadoInstance, _ string, agr domain.Agregado, _ int, unit agregadoUnit) {
		if len(agr.VariantSets) == 0 {
			return
		}
		selected, err := SelectAgregadoVariants(agr, AssemblyResolutionParams{WidthMm: unit.w, HeightMm: unit.h, DepthMm: unit.d})
		if err == nil && agregadoDeclaresVariantKit(agr) {
			_, err = EffectiveKitHardwareID(agr, selected)
		}
		if err == nil {
			return
		}
		notice := fmt.Sprintf("Agregado %s: %s", agr.Code, err.Error())
		var notFound *domain.ErrAssemblyVariantNotFound
		if errors.As(err, &notFound) {
			notice = variantNotFittingNotice(agr, notFound)
		}
		if !slices.Contains(notices, notice) {
			notices = append(notices, notice)
		}
	})
	return notices
}

// variantNotFittingNotice mirrors TS variantNotFittingNotice byte for byte.
func variantNotFittingNotice(agr domain.Agregado, err *domain.ErrAssemblyVariantNotFound) string {
	kit := ""
	if agregadoDeclaresVariantKit(agr) {
		kit = " y no se compra el kit de la variante"
	}
	return fmt.Sprintf("Agregado %s: ninguna variante de «%s» entra en el espacio de %.0f mm. Se usan las medidas base%s.",
		agr.Code, err.VariantSetID, math.Round(err.RequestedSpaceMm), kit)
}

// structureAgregadosOf returns the agregado instances carried by the module's
// structure (empty when the module has no structure).
func structureAgregadosOf(module domain.Module, catalog domain.Catalog) []domain.ModuleAgregadoInstance {
	if strings.TrimSpace(module.StructureID) == "" {
		return nil
	}
	if st, ok := findStructure(catalog, module.StructureID); ok {
		return st.Agregados
	}
	return nil
}

// agregadoDeclaresVariantKit reports whether ANY variant of the recipe
// declares its own commercial kit (#1493).
func agregadoDeclaresVariantKit(agr domain.Agregado) bool {
	for _, vs := range agr.VariantSets {
		for _, v := range vs.Variants {
			if strings.TrimSpace(v.CommercialKitHardwareID) != "" {
				return true
			}
		}
	}
	return false
}

// agregadoBulkLinesReferenceKit reports whether the recipe's authored bulk
// hardware lines already resolve to the given kit (authoring wins, no
// duplicate demand).
func agregadoBulkLinesReferenceKit(agr domain.Agregado, optionChoices map[string]string, kitID string) bool {
	if kitID == "" {
		return false
	}
	for _, hl := range agr.HardwareLines {
		if resolvedBulkHardwareID(hl, optionChoices) == kitID {
			return true
		}
	}
	return false
}
