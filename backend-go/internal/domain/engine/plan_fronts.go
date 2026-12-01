package engine

// #1671 PS-8 (ADR-0011) — the front leaves a plan sheet draws, read from the
// SAME governed definition-default resolve the release routing uses: front
// boards are the published `puerta` / `frente_cajon` slot boards (never the
// opening strips) and a door's hinge side is the pivot side of the motion
// the resolve derives from `doorSwing` — never guessed in React, never from
// names or geometry. Presentation only: nothing here feeds BOM, pricing,
// machining or a manufacturing fingerprint.

import (
	"fmt"
	"math"
	"sort"
	"strings"

	"github.com/tiagofur/muebles-backend/internal/domain"
)

// Plan front kinds (OpenAPI PlanFrontKind).
const (
	PlanFrontDoorLeft  = "door_left"
	PlanFrontDoorRight = "door_right"
	PlanFrontDoor      = "door"
	PlanFrontDrawer    = "drawer"
	PlanFrontFlap      = "flap"
)

// PlanFront is one front leaf on the unit's front face (local y = depth):
// FromMm/ToMm along the width from the unit origin, BottomMm/TopMm from the
// unit's bottom.
type PlanFront struct {
	FrontID  string
	Kind     string
	FromMm   float64
	ToMm     float64
	BottomMm float64
	TopMm    float64
}

// ResolvePlanFronts resolves the unit's definition-default state with its
// dims, material choices and stored parameters and returns its fronts,
// ordered left → right, top → bottom. An empty result means the unit has no
// front leaves (open shelving); an error means the state did not resolve.
func ResolvePlanFronts(module domain.Module, catalog domain.Catalog, dims LayoutDims, optionChoices map[string]string, parameters map[string]any) ([]PlanFront, error) {
	// The same definitions the release unit evaluates: the module's own plus
	// the project dimension parameters a revision item stores.
	definitions := append([]domain.FurnitureParameterDefinition(nil), module.ParameterDefinitions...)
	definitions = append(definitions, domain.ProjectFurnitureDimensionParameters()...)
	evaluated, issues, err := domain.EvaluateFurnitureParameters(definitions, parameters)
	if err != nil {
		return nil, err
	}
	if len(issues) > 0 {
		return nil, fmt.Errorf("parámetros inválidos: %s", issues[0].Message)
	}
	resolved, err := ResolveAuthoringLayout(AuthoringResolveInput{
		Module:              module,
		Catalog:             catalog,
		Dims:                &dims,
		OptionChoices:       optionChoices,
		EvaluatedParameters: evaluated,
	})
	if err != nil {
		return nil, err
	}
	if len(resolved.StructuralIssues) > 0 {
		return nil, fmt.Errorf("%s", resolved.StructuralIssues[0].Message)
	}
	pivotByComponent := map[string]string{}
	for _, motion := range resolved.ResolvedAgregadoMotions {
		if motion.Motion.Kind != "rotate" {
			continue
		}
		for _, id := range motion.ComponentInstanceIDs {
			pivotByComponent[id] = motion.Motion.PivotSide
		}
	}
	round := func(v float64) float64 { return math.Round(v*10) / 10 }
	fronts := []PlanFront{}
	for _, comp := range resolved.Layout.Components {
		if comp.Kind != "board" || strings.HasPrefix(comp.ComponentInstanceID, "opening-strip-") {
			continue
		}
		kind := ""
		switch comp.SlotID {
		case string(domain.PlacementFrenteCajon):
			kind = PlanFrontDrawer
		case string(domain.PlacementPuerta):
			switch pivotByComponent[comp.ComponentInstanceID] {
			case doorSwingLeft:
				kind = PlanFrontDoorLeft
			case doorSwingRight:
				kind = PlanFrontDoorRight
			default:
				kind = PlanFrontDoor
			}
		default:
			continue
		}
		min, size := comp.Transform.TranslationMm, comp.DimensionsMm
		fronts = append(fronts, PlanFront{
			FrontID: comp.ComponentInstanceID, Kind: kind,
			FromMm: round(min[0]), ToMm: round(min[0] + size[0]),
			BottomMm: round(min[2]), TopMm: round(min[2] + size[2]),
		})
	}
	sort.SliceStable(fronts, func(i, j int) bool {
		if fronts[i].FromMm != fronts[j].FromMm {
			return fronts[i].FromMm < fronts[j].FromMm
		}
		if fronts[i].TopMm != fronts[j].TopMm {
			return fronts[i].TopMm > fronts[j].TopMm
		}
		return fronts[i].FrontID < fronts[j].FrontID
	})
	return fronts, nil
}
