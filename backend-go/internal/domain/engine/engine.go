package engine

import (
	"errors"
	"fmt"
	"math"

	"github.com/tiagofur/muebles-backend/internal/domain"
)

type BoardLineCost struct {
	AreaM2       float64 `json:"area_m2"`
	EdgeMl       float64 `json:"edge_ml"`
	BoardCost    float64 `json:"board_cost"`
	EdgeCost     float64 `json:"edge_cost"`
	HardwareCost float64 `json:"hardware_cost"`
}

type HardwareLineCost struct {
	AreaM2       float64 `json:"area_m2"`
	EdgeMl       float64 `json:"edge_ml"`
	BoardCost    float64 `json:"board_cost"`
	EdgeCost     float64 `json:"edge_cost"`
	HardwareCost float64 `json:"hardware_cost"`
}

func CalcMaterialCostPerM2(widthMm, lengthMm int, boardPrice, wastePercent float64) float64 {
	if widthMm <= 0 || lengthMm <= 0 {
		return 0
	}
	areaM2 := float64(widthMm*lengthMm) / 1000000.0
	baseCost := boardPrice / areaM2
	return baseCost * (1.0 + wastePercent/100.0)
}

// edgeFlags maps L1/L2/W1/W2 → 0|1. Unknown sides are ignored here;
// callers must run ValidateBoardPart first so typos never reach cost math.
func edgeFlags(edges []domain.EdgeAssignment) map[string]int {
	flags := map[string]int{"L1": 0, "L2": 0, "W1": 0, "W2": 0}
	for _, e := range edges {
		if _, ok := validEdgeSide[e.Side]; !ok {
			continue
		}
		if e.Enabled {
			flags[e.Side] = 1
		}
	}
	return flags
}

func hasAnyEdgeEnabled(edges []domain.EdgeAssignment) bool {
	for _, e := range edges {
		if e.Enabled {
			return true
		}
	}
	return false
}

func CalcBoardLineMetrics(part domain.BoardPart, qtyMultiplier int) (float64, float64) {
	qty := part.Quantity * qtyMultiplier
	flags := edgeFlags(part.Edges)

	areaM2 := float64(qty) * part.LengthMm * float64(part.WidthMm) / 1000000.0

	lSum := flags["L1"] + flags["L2"]
	wSum := flags["W1"] + flags["W2"]
	edgeMl := float64(qty) * (float64(lSum)*part.LengthMm + float64(wSum*part.WidthMm)) / 1000.0

	return areaM2, edgeMl
}

func ResolveEdgeBand(part domain.BoardPart, material domain.MaterialBoard, optionChoices map[string]string, edges []domain.EdgeBand) (*domain.EdgeBand, error) {
	if !hasAnyEdgeEnabled(part.Edges) {
		return nil, nil
	}

	explicitID, ok := optionChoices["EDGE"]
	if ok && explicitID != "" {
		for _, e := range edges {
			if e.ID == explicitID {
				if !e.Active {
					return nil, fmt.Errorf("inactive edge band cannot be used: %s", e.Code)
				}
				return &e, nil
			}
		}
		return nil, fmt.Errorf("edge band not found for choice: %s", explicitID)
	}

	if material.DefaultEdgeBandID == "" {
		return nil, fmt.Errorf("missing edge band for part %s (no EDGE choice and material '%s' has no default_edge_band_id)", part.Code, material.Code)
	}

	for _, e := range edges {
		if e.ID == material.DefaultEdgeBandID {
			if !e.Active {
				return nil, fmt.Errorf("inactive default edge band cannot be used: %s", e.Code)
			}
			return &e, nil
		}
	}

	return nil, fmt.Errorf("default edge band not found: %s (material '%s')", material.DefaultEdgeBandID, material.Code)
}

func ResolveMaterial(part domain.BoardPart, optionChoices map[string]string, materials []domain.MaterialBoard) (*domain.MaterialBoard, error) {
	// #403 / MT-2: same explicit legacy-alias precedence as TS
	// requireMaterialChoice → resolveBoardOptionChoiceId (material_role.go).
	choiceID := resolveBoardOptionChoiceID(part.OptionRole, optionChoices)
	if choiceID == "" {
		return nil, fmt.Errorf("missing option choice for role '%s' on part %s", part.OptionRole, part.Code)
	}

	for _, m := range materials {
		if m.ID == choiceID {
			if !m.Active {
				return nil, fmt.Errorf("inactive material cannot be used: %s", m.Code)
			}
			return &m, nil
		}
	}

	return nil, fmt.Errorf("material not found for choice: %s", choiceID)
}

func ResolveHardware(line domain.HardwareLine, optionChoices map[string]string, hardware []domain.Hardware) (*domain.Hardware, error) {
	hardwareID := line.HardwareID
	if hardwareID == "" {
		var ok bool
		hardwareID, ok = optionChoices[line.OptionRole]
		if !ok || hardwareID == "" {
			return nil, fmt.Errorf("missing hardware choice for role '%s' on line %s", line.OptionRole, line.ID)
		}
	}

	for _, h := range hardware {
		if h.ID == hardwareID {
			if !h.Active {
				return nil, fmt.Errorf("inactive hardware cannot be used: %s", h.Code)
			}
			return &h, nil
		}
	}

	return nil, fmt.Errorf("hardware not found for ID: %s", hardwareID)
}

func CalcBoardLineCost(part domain.BoardPart, material domain.MaterialBoard, edgeBand *domain.EdgeBand, qtyMultiplier int) (BoardLineCost, error) {
	if part.LengthMm <= 0 || part.WidthMm <= 0 {
		return BoardLineCost{}, fmt.Errorf(
			"board part dimensions must be > 0 (lengthMm=%g, widthMm=%d)",
			part.LengthMm, part.WidthMm,
		)
	}
	if part.Quantity <= 0 {
		return BoardLineCost{}, fmt.Errorf("board part quantity must be > 0 (got %d)", part.Quantity)
	}
	if !material.Active {
		return BoardLineCost{}, fmt.Errorf("inactive material cannot be used: %s", material.Code)
	}

	areaM2, edgeMl := CalcBoardLineMetrics(part, qtyMultiplier)
	boardCost := areaM2 * material.CostPerM2

	edgeCost := 0.0
	if hasAnyEdgeEnabled(part.Edges) {
		if edgeBand == nil {
			return BoardLineCost{}, fmt.Errorf("missing resolved edgeBand for part: %s", part.Code)
		}
		// Mirrors TS calcBoardLineCost: reject inactive edge even if already resolved.
		if !edgeBand.Active {
			return BoardLineCost{}, fmt.Errorf("inactive edge band cannot be used: %s", edgeBand.Code)
		}
		edgeCost = edgeMl * edgeBand.CostPerMl
	}

	return BoardLineCost{
		AreaM2:    areaM2,
		EdgeMl:    edgeMl,
		BoardCost: boardCost,
		EdgeCost:  edgeCost,
	}, nil
}

// resolveProjectItemBom resolves one quote line with its own authority — the
// ONE path the live price and the frozen unit prices share (#1852).
//
// #974: the design estimate prices the placed physical truth — explicit
// dimensions are authoritative and measure presets are neither required nor
// consulted (the same #727 authority boundary as releases). Quotation keeps
// commercialPresetAuthority and its preset gate untouched.
func resolveProjectItemBom(project domain.Project, item domain.ProjectItem, module domain.Module, catalog domain.Catalog, layoutBase *kitchenLayoutBaseInfo) (domain.ResolvedBom, error) {
	choices := choicesForItem(project, item)
	baseContext := resolveBaseContextForItem(layoutBase, project, item, &catalog)
	// #1884: the unit's parameters decide its pieces, exactly as in the release.
	prepared, values, err := ComposePricedModule(module, catalog, item.Parameters)
	if err != nil {
		return domain.ResolvedBom{}, err
	}
	opening, err := pricedGripOpening(item.GripRecipe)
	if err != nil {
		return domain.ResolvedBom{}, err
	}
	authority, presetID, pin := commercialPresetAuthority, item.MeasurePresetID, item.StructureRevisionPin
	if item.DimsAuthoritative {
		authority, presetID, pin = publishedDesignAuthority, "", nil
	}
	bom, err := resolveBomCommon(prepared, choices, catalog, authority, presetID, pin, item.CustomDims, baseContext,
		opening.Fronts, opening.Modifiers, opening.Members)
	if err != nil || item.InnerEdits.IsEmpty() {
		return bom, err
	}
	return priceInnerEdits(bom, item, module, prepared, values, choices, catalog)
}

func CalcProjectBreakdown(project domain.Project, catalog domain.Catalog) (domain.QuoteBreakdown, error) {
	return CalcProjectBreakdownWithProfileDemand(project, catalog, nil)
}

// CalcProjectBreakdownWithProfileDemand prices the live project truth plus the
// per-item profile hardware demand (#917/#986). profileDemandPerItem is
// index-aligned with project.Items and comes from the ONE governed derivation
// (DeriveQuoteUnitProfileDemand — the same one the release freeze persists);
// nil or short entries contribute nothing, so a project without demand prices
// byte-identically to CalcProjectBreakdown. Demand quantities join the SAME
// hardware total through the SAME catalog validation and unit price as manual
// lines — additive, one quantity multiplier per item, no new rounding stage
// (the engine never rounds; display layers do).
func CalcProjectBreakdownWithProfileDemand(
	project domain.Project,
	catalog domain.Catalog,
	profileDemandPerItem [][]HardwareProfileDemandLine,
) (domain.QuoteBreakdown, error) {
	if project.MarginFactor <= 0 {
		return domain.QuoteBreakdown{}, errors.New("margin factor must be > 0")
	}
	if project.LaborFixedCost < 0 {
		return domain.QuoteBreakdown{}, errors.New("labor fixed cost must be >= 0")
	}

	// Si el proyecto ya está cerrado (quoted/accepted) y tiene un snapshot, se devuelve el snapshot congelado
	if IsProjectClosed(project.Status) && project.PriceSnapshot != nil {
		return project.PriceSnapshot.Breakdown, nil
	}

	var materialsCost float64
	var edgeTotal float64
	var hardwareTotal float64
	var laborModular float64

	modulesMap := make(map[string]domain.Module)
	for _, m := range catalog.Modules {
		modulesMap[m.ID] = m
	}

	// #442: the kitchen plan is parsed once per project — every item then gets
	// its effective base context (item baseMode override + plan B + F088 side
	// exposure), mirroring TS calcProjectBreakdown → baseContextForItem.
	layoutBase, err := parseKitchenLayoutBase(project.KitchenLayout)
	if err != nil {
		return domain.QuoteBreakdown{}, err
	}

	for i, item := range project.Items {
		// Mirrors TS calcLiveProjectBreakdown: reject non-positive item qty.
		if item.Quantity <= 0 {
			return domain.QuoteBreakdown{}, fmt.Errorf(
				"project item quantity must be > 0 (got %d)", item.Quantity,
			)
		}

		module, ok := modulesMap[item.ModuleID]
		if !ok {
			return domain.QuoteBreakdown{}, fmt.Errorf("module not found for project item: %s", item.ModuleID)
		}

		// Composed modules (structure + components) expand via the canonical
		// context-aware resolver — NEVER iterate module.BoardParts alone (empty
		// after F053 composition). Mirrors packages/domain
		// calcLiveProjectBreakdown → resolveBom(..., baseContextForItem(...)).
		bom, err := resolveProjectItemBom(project, item, module, catalog, layoutBase)
		if err != nil {
			return domain.QuoteBreakdown{}, err
		}

		for _, part := range bom.BoardParts {
			material, ok := findMaterial(catalog, part.MaterialID)
			if !ok {
				return domain.QuoteBreakdown{}, fmt.Errorf(
					"material not found: %s", part.MaterialID,
				)
			}
			var edgeBand *domain.EdgeBand
			if part.EdgeBandID != "" {
				edge, ok := findEdgeBand(catalog, part.EdgeBandID)
				if !ok {
					return domain.QuoteBreakdown{}, fmt.Errorf(
						"edge band not found: %s", part.EdgeBandID,
					)
				}
				edgeBand = &edge
			}
			// Cost math reuses BoardPart shape (dims/edges/qty only).
			// #1317: the finished measure can be decimal (a reduced panel),
			// the cost helper stays in the template's integer domain — the
			// nearest-millimetre rounding happens here, at one boundary.
			raw := domain.BoardPart{
				ID:          part.ID,
				Code:        part.Code,
				Description: part.Description,
				Quantity:    part.Quantity,
				LengthMm:    math.Round(part.LengthMm),
				WidthMm:     int(math.Round(part.WidthMm)),
				Edges:       part.Edges,
				OptionRole:  part.OptionRole,
			}
			lineCost, err := CalcBoardLineCost(raw, material, edgeBand, item.Quantity)
			if err != nil {
				return domain.QuoteBreakdown{}, err
			}
			materialsCost += lineCost.BoardCost
			edgeTotal += lineCost.EdgeCost
		}

		for _, line := range bom.HardwareLines {
			// Cast each qty to float64 before multiply — int*int can overflow
			// on 32-bit before conversion (issue #10; TS multiplies as float).
			lineCost, err := CalcHardwareLineCost(line, catalog, item.Quantity)
			if err != nil {
				return domain.QuoteBreakdown{}, err
			}
			hardwareTotal += lineCost.HardwareCost
		}

		// Profile-driven demand (#917/#986): the governed resolve's commercial
		// consumption prices through the same validation and unit price as
		// manual lines. A demand hardware that is missing, inactive or carries
		// a non-positive quantity fails the quote exactly like a broken manual
		// line — never a silent zero.
		if i < len(profileDemandPerItem) {
			for _, demandLine := range profileDemandPerItem[i] {
				lineCost, err := CalcHardwareLineCost(domain.ResolvedHardwareLine{
					ID:         demandLine.HardwareID,
					Quantity:   demandLine.Quantity,
					HardwareID: demandLine.HardwareID,
				}, catalog, item.Quantity)
				if err != nil {
					return domain.QuoteBreakdown{}, fmt.Errorf("profile hardware demand %s: %w", demandLine.HardwareID, err)
				}
				hardwareTotal += lineCost.HardwareCost
			}
		}

		laborModular += float64(item.Quantity) * module.BaseLaborCost
	}

	directCost := materialsCost + edgeTotal + hardwareTotal

	// Sale formula: (direct_cost * margin_factor) + modular_labor + fixed_labor.
	// No intermediate rounding — same policy as packages/domain (TS). Display/export
	// layers round to 2 decimals for presentation only (issue #7).
	salePrice := directCost*project.MarginFactor + laborModular + project.LaborFixedCost

	return domain.QuoteBreakdown{
		MaterialsCost:  materialsCost,
		EdgeTotal:      edgeTotal,
		HardwareTotal:  hardwareTotal,
		DirectCost:     directCost,
		LaborModular:   laborModular,
		LaborFixedCost: project.LaborFixedCost,
		MarginFactor:   project.MarginFactor,
		SalePrice:      salePrice,
	}, nil
}
