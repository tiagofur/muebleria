package storage

import (
	"context"
	"encoding/json"
	"fmt"

	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/domain/engine"
)

// Design-opening commercial derivation (#1263) — ONE resolution shared by the
// design-first Q1 path and the requote path: the same persisted intent, the
// same pin-first profile slice and the same body context produce the same
// frozen lines and the same pricing demand. The design opening endpoint's
// payload comes from the same engine functions; there is no second
// interpretation of a design's opening.
//
// Fail-closed: a gola selection that cannot produce its BOM fails the quote
// with ErrInvalidRevisionSnapshot — a design that DECLARES a gola never
// quotes without it (never a silent under-quote). A selection whose datasheet
// declares no members legitimately produces no lines and no demand.

// designOpeningUnit is the design-unit slice the derivation resolves against:
// one furniture of the design with its stable commercial line. Transform,
// RoomID and GripRunBreaks are the design item's placement facts the gola
// runs read (#1584 §15.1); a unit without a transform never joins a run.
type designOpeningUnit struct {
	FurnitureInstanceID   string
	FurnitureDefinitionID string
	QuoteLineID           string
	Parameters            map[string]any
	MaterialChoices       map[string]string
	Transform             *domain.Transform3D
	RoomID                string
	GripRunBreaks         []string
}

// designOpeningCommercial is the derived commercial truth of one design's
// opening: the frozen snapshot section plus the pricing demand per furniture
// instance (merged into the profileDemandPerItem matrix by the snapshot
// builders — the one hardware channel, one validation). Runs are the frozen
// gola runs across furniture (#1584): their lines ride in the anchor
// member's section entry and demand.
type designOpeningCommercial struct {
	Snapshot         []domain.QuoteCommercialOpeningBOM
	DemandByInstance map[string][]engine.HardwareProfileDemandLine
	Runs             []domain.QuoteCommercialGripRun
	// Recipes (#1968) is the gola each furniture is priced with: its strips,
	// its shorter fronts and the handles it replaces.
	Recipes map[string]*domain.GripSnapshotRecipe
	// instanceOf is the furniture of each Snapshot entry.
	instanceOf []string
}

func (o *designOpeningCommercial) linesByInstance() map[string][]domain.QuoteCommercialOpeningBOMLine {
	out := make(map[string][]domain.QuoteCommercialOpeningBOMLine, len(o.Snapshot))
	for i, entry := range o.Snapshot {
		out[o.instanceOf[i]] = entry.Lines
	}
	return out
}

// designOpeningUnitState is one gola unit after the first pass: everything
// its own BOM and the run detection need.
type designOpeningUnitState struct {
	unit designOpeningUnit
	// furnitureType (#1584 R9): only base cabinets («inferior») run.
	furnitureType string
	recipe        *domain.GripSnapshotRecipe
	dims          *domain.ItemCustomDims
	interiorWidth int
	sideThickness int
	placement     engine.OpeningGripPlacement
}

// deriveDesignOpeningCommercial resolves the design's opening from the
// project grip (#1532): each unit's effective frozen snapshot (its override,
// else the project's) yields the recipe for its furniture type, and the
// engine resolves the BOM from the FROZEN profiles — the top run with the v1
// rules plus one run of the between profile per between edge of the unit's
// stack. nil return = no furniture takes a gola — pricing stays
// byte-identical.
//
// #1584: adjacent units that mount the same frozen top profile form a gola
// run (§15.2). The run quotes its profile, supports and caps once, through
// its anchor (first member along the run); the members' own top lines are
// left out. frozenRuns (price refresh) replays a quote's frozen membership
// and lengths instead of detecting — the configuration is the quoted one.
// A unit alone keeps its lines byte-identical.
//
// Fail-closed: a grip that cannot produce its BOM fails the quote with
// ErrInvalidRevisionSnapshot — a design that DECLARES a gola never quotes
// without it (never a silent under-quote). A recipe without declared
// members legitimately produces no lines and no demand.
func (s *PostgresStore) deriveDesignOpeningCommercial(ctx context.Context, projectID string, units []designOpeningUnit, frozenRuns []domain.QuoteCommercialGripRun) (*designOpeningCommercial, error) {
	if len(units) == 0 {
		return nil, nil
	}
	grip, err := s.GetProjectGrip(ctx, projectID)
	if err != nil {
		return nil, err
	}
	catalog, err := s.GetFullCatalog(ctx)
	if err != nil {
		return nil, err
	}
	return s.resolveOpeningCommercial(ctx, grip, catalog, units, frozenRuns)
}

// resolveOpeningCommercial is deriveDesignOpeningCommercial over a grip and a
// catalog already read.
func (s *PostgresStore) resolveOpeningCommercial(ctx context.Context, grip *ProjectGrip, catalog domain.Catalog, units []designOpeningUnit, frozenRuns []domain.QuoteCommercialGripRun) (*designOpeningCommercial, error) {
	states := make([]designOpeningUnitState, 0, len(units))
	for _, unit := range units {
		var override *domain.GripSnapshot
		for _, candidate := range grip.Overrides {
			if candidate.FurnitureInstanceID == unit.FurnitureInstanceID {
				override = candidate.Snapshot
				break
			}
		}
		snapshot := domain.EffectiveGripSnapshot(override, grip.Snapshot)
		if snapshot == nil {
			continue
		}
		if err := domain.ValidateGripSnapshotShape(snapshot); err != nil {
			return nil, fmt.Errorf("%w: la copia congelada del agarre no se puede usar: %s", domain.ErrInvalidRevisionSnapshot, err.Error())
		}
		ftype := catalogModuleType(catalog, unit.FurnitureDefinitionID)
		recipe, recipeErr := snapshot.GripRecipeFor(ftype)
		if recipeErr != nil {
			return nil, fmt.Errorf("%w: %s", domain.ErrInvalidRevisionSnapshot, recipeErr.Error())
		}
		if recipe == nil || recipe.Mode != domain.GripModeGola {
			// Handle consumes nothing; a bottom_overhang recipe carries no
			// profile and no hardware (no BOM, no demand).
			continue
		}
		dims := domain.CommercialDimsFromParameters(unit.Parameters)
		if dims == nil {
			return nil, fmt.Errorf("%w: la apertura del diseño no puede resolverse sin dimensiones explícitas", domain.ErrInvalidRevisionSnapshot)
		}
		// #1723: no door or drawer front, no gola — nothing to buy and
		// no seat in a run.
		applies, err := unitTakesGrip(catalog, unit.FurnitureDefinitionID, dims.WidthMm, dims.HeightMm, dims.DepthMm, unit.MaterialChoices, unit.Parameters)
		if err != nil {
			return nil, fmt.Errorf("%w: los frentes de %s no se pueden leer: %s", domain.ErrInvalidRevisionSnapshot, unit.FurnitureInstanceID, err.Error())
		}
		if !applies {
			continue
		}
		placement, err := s.designGripPlacement(ctx, catalog, unit, recipe, dims)
		if err != nil {
			return nil, err
		}
		states = append(states, designOpeningUnitState{
			unit:          unit,
			furnitureType: ftype,
			recipe:        recipe,
			dims:          dims,
			interiorWidth: openingQuoteInteriorWidth(unit, dims.WidthMm, catalog),
			sideThickness: openingQuoteSideThickness(unit, catalog),
			placement:     placement,
		})
	}
	runs := designGripRuns(states, frozenRuns)
	runOf := map[string]*engine.GripRun{}
	for i := range runs {
		for _, member := range runs[i].MemberIDs {
			runOf[member] = &runs[i]
		}
	}

	commercial := &designOpeningCommercial{
		Snapshot:         []domain.QuoteCommercialOpeningBOM{},
		DemandByInstance: map[string][]engine.HardwareProfileDemandLine{},
		Recipes:          make(map[string]*domain.GripSnapshotRecipe, len(states)),
	}
	for _, state := range states {
		unit, recipe := state.unit, state.recipe
		commercial.Recipes[unit.FurnitureInstanceID] = recipe
		placement := state.placement
		run := runOf[unit.FurnitureInstanceID]
		if run != nil {
			// The run buys this member's top profile (§15.6).
			placement.TopGrip = false
		}
		lines, bomErr := engine.ResolveProjectGripBOM(engine.ProjectGripBOMInput{
			CabinetInteriorWidthMm: state.interiorWidth,
			Ends:                   engine.OpeningBOMDefaultEnds,
			Top:                    frozenBOMProfile(recipe.TopProfile),
			Between:                frozenBOMProfile(recipe.BetweenProfile),
			Bottom:                 frozenBOMProfile(recipe.BottomProfile),
			Placement:              placement,
		})
		if bomErr != nil {
			return nil, fmt.Errorf("%w: %s", domain.ErrInvalidRevisionSnapshot, golaUnresolvedReason(catalog, unit.FurnitureDefinitionID, state.interiorWidth, bomErr))
		}
		if run != nil && run.MemberIDs[0] == unit.FurnitureInstanceID {
			runBOM, runErr := engine.ResolveGripRunBOM(run.LengthMm, frozenBOMProfile(recipe.TopProfile),
				engine.GripRunEnds{FirstCorner: run.FirstEndCorner, LastCorner: run.LastEndCorner, Single: len(run.MemberIDs) == 1, CornerPieceEnd: run.CornerPieceEnd})
			if runErr != nil {
				return nil, fmt.Errorf("%w: la corrida de gola %s no puede resolverse (%s)", domain.ErrInvalidRevisionSnapshot, run.RunID, runErr.Code)
			}
			if len(runBOM.Lines) > 0 {
				lines = append(lines, runBOM.Lines...)
				commercial.Runs = append(commercial.Runs, domain.QuoteCommercialGripRun{
					RunID:                      run.RunID,
					Boundary:                   run.Boundary,
					MemberFurnitureInstanceIDs: append([]string(nil), run.MemberIDs...),
					AnchorQuoteLineID:          unit.QuoteLineID,
					LengthMm:                   run.LengthMm,
					Bars:                       runBOM.Bars,
					BarLengthMm:                runBOM.BarLengthMm,
					Supports:                   runBOM.Supports,
					EndCaps:                    runBOM.EndCaps,
					CornerPieces:               runBOM.CornerPieces,
					FirstEndCorner:             run.FirstEndCorner,
					LastEndCorner:              run.LastEndCorner,
					CornerPieceEnd:             run.CornerPieceEnd,
					ProfileID:                  recipe.TopProfile.ProfileID,
					ProfileCode:                recipe.TopProfile.Code,
					ProfileVersion:             recipe.TopProfile.BOMVersion,
					Issues:                     runBOM.Issues,
				})
			}
		}
		if len(lines) == 0 {
			// The frozen profiles declare no hardware members — or the
			// distribution mounts nothing (a stack the pairs cover): nothing
			// to price, no section to freeze — the truthful emptiness.
			continue
		}
		if unit.QuoteLineID == "" {
			return nil, fmt.Errorf("%w: el BOM de apertura de la unidad %s no tiene línea comercial estable", domain.ErrInvalidRevisionSnapshot, unit.FurnitureInstanceID)
		}
		demand := make([]engine.HardwareProfileDemandLine, 0, len(lines))
		quoteLines := make([]domain.QuoteCommercialOpeningBOMLine, 0, len(lines))
		for _, line := range lines {
			// The FROZEN identity names the profile in the quote (A7): the
			// live catalog code is editable and a join could lie about what
			// was quoted. The version is the frozen revision too.
			quoteLines = append(quoteLines, domain.QuoteCommercialOpeningBOMLine{
				LineID: line.LineID, MemberKey: line.MemberKey, HardwareID: line.HardwareID,
				ProfileID: line.ProfileID, ProfileCode: frozenProfileCode(recipe, line.ProfileID),
				ProfileVersion: line.ProfileVersion,
				Boundary:       line.Boundary, Rule: line.Rule, Quantity: line.Quantity,
				Unit: line.Unit, CutLengthMm: line.CutLengthMm,
			})
			demand = append(demand, engine.HardwareProfileDemandLine{
				HardwareID: line.HardwareID,
				Quantity:   line.Quantity,
			})
		}
		commercial.Snapshot = append(commercial.Snapshot, domain.QuoteCommercialOpeningBOM{
			QuoteLineID:  unit.QuoteLineID,
			UnitQuantity: 1,
			Lines:        quoteLines,
		})
		commercial.instanceOf = append(commercial.instanceOf, unit.FurnitureInstanceID)
		commercial.DemandByInstance[unit.FurnitureInstanceID] = demand
	}
	if len(commercial.Recipes) == 0 {
		return nil, nil
	}
	return commercial, nil
}

// designGripRuns returns the gola runs of the gola units, with the corners
// their ends meet (#1584 slice 2): the frozen
// membership when the caller replays a quote (a frozen run whose members are
// no longer all mountable gola tops is dropped — the replay then differs and
// the caller reports the configuration change), otherwise the detection.
func designGripRuns(states []designOpeningUnitState, frozenRuns []domain.QuoteCommercialGripRun) []engine.GripRun {
	topUnits := map[string]designOpeningUnitState{}
	for _, state := range states {
		if state.placement.TopGrip && state.recipe.TopProfile != nil {
			topUnits[state.unit.FurnitureInstanceID] = state
		}
	}
	if frozenRuns != nil {
		runs := []engine.GripRun{}
		for _, frozen := range frozenRuns {
			// A one-member run exists only at a corner (slice 2).
			minMembers := 2
			if frozen.FirstEndCorner != "" || frozen.LastEndCorner != "" {
				minMembers = 1
			}
			complete := len(frozen.MemberFurnitureInstanceIDs) >= minMembers
			for _, member := range frozen.MemberFurnitureInstanceIDs {
				if _, ok := topUnits[member]; !ok {
					complete = false
				}
			}
			if !complete {
				continue
			}
			runs = append(runs, engine.GripRun{
				RunID: frozen.RunID, Boundary: frozen.Boundary,
				MemberIDs: append([]string(nil), frozen.MemberFurnitureInstanceIDs...), LengthMm: frozen.LengthMm,
				FirstEndCorner: frozen.FirstEndCorner, LastEndCorner: frozen.LastEndCorner,
				CornerPieceEnd: domain.FrozenGripRunCornerPieceEnd(frozen),
			})
		}
		return runs
	}
	candidates := make([]engine.GripRunCandidate, 0, len(topUnits))
	for _, state := range states {
		if _, ok := topUnits[state.unit.FurnitureInstanceID]; !ok || state.unit.Transform == nil || state.sideThickness <= 0 {
			continue
		}
		// R9: wall cabinets keep their gola between their own sides and
		// tall cabinets stay per furniture — only base cabinets run.
		if state.furnitureType != "inferior" {
			continue
		}
		depth := 0.0
		if state.recipe.TopProfile.ProfileDepthMm != nil {
			depth = *state.recipe.TopProfile.ProfileDepthMm
		}
		key := gripRunProfileKey(state.recipe.TopProfile)
		if key == "" {
			continue
		}
		candidates = append(candidates, engine.GripRunCandidate{
			FurnitureInstanceID:  state.unit.FurnitureInstanceID,
			RoomID:               state.unit.RoomID,
			TranslationMm:        state.unit.Transform.TranslationMm,
			RotationDeg:          state.unit.Transform.RotationDeg,
			WidthMm:              float64(state.dims.WidthMm),
			DepthMm:              float64(state.dims.DepthMm),
			HeightMm:             float64(state.dims.HeightMm),
			SidePanelThicknessMm: float64(state.sideThickness),
			ProfileKey:           key,
			Breaks:               state.unit.GripRunBreaks,
			ProfileDepthMm:       depth,
		})
	}
	// #1584 slice 2: the corners between the runs and the singles (§15.5);
	// a single that meets a corner becomes a one-member run.
	runs, _ := engine.DetectGripCorners(candidates, engine.DetectGripRuns(candidates))
	return runs
}

// gripRunProfileKey is the frozen top profile's run identity (§15.2 rule 1):
// id, version and the profile/supports/endCaps parts — never the style name.
// "" = the profile declares no purchasable part (nothing to run).
func gripRunProfileKey(top *domain.FrozenGripProfile) string {
	if top == nil {
		return ""
	}
	parts := map[string]domain.OpeningBOMMember{}
	for _, key := range []string{domain.GolaRoleProfile, domain.GolaRoleSupports, domain.GolaRoleEndCaps} {
		if member, ok := top.BOMMembers[key]; ok {
			parts[key] = member
		}
	}
	if len(parts) == 0 {
		return ""
	}
	raw, err := json.Marshal(struct {
		ID      string                             `json:"id"`
		Version int64                              `json:"version"`
		Parts   map[string]domain.OpeningBOMMember `json:"parts"`
	}{top.ProfileID, top.BOMVersion, parts})
	if err != nil {
		return ""
	}
	return string(raw)
}

// designGripPlacement resolves the unit's stack grip distribution (#1706) —
// whether the top profile mounts and which between edges carry the between
// profile, the exact input the BOM's run count needs. A unit whose stack
// cannot be read fails closed (never a guessed distribution).
func (s *PostgresStore) designGripPlacement(ctx context.Context, catalog domain.Catalog, unit designOpeningUnit, recipe *domain.GripSnapshotRecipe, dims *domain.ItemCustomDims) (engine.OpeningGripPlacement, error) {
	var module *domain.Module
	for i := range catalog.Modules {
		if catalog.Modules[i].ID == unit.FurnitureDefinitionID {
			module = &catalog.Modules[i]
			break
		}
	}
	if module == nil {
		return engine.OpeningGripPlacement{}, fmt.Errorf("%w: la definición %s del mueble no existe en el catálogo", domain.ErrInvalidRevisionSnapshot, unit.FurnitureDefinitionID)
	}
	grips, gripsErr := engine.ProjectGripEdgeGrips(recipe)
	if gripsErr != nil {
		return engine.OpeningGripPlacement{}, fmt.Errorf("%w: %s", domain.ErrInvalidRevisionSnapshot, gripsErr.Message)
	}
	stack, stackErr := engine.OpeningFrontStackReport(*module, catalog, engine.LayoutDims{
		WidthMm: dims.WidthMm, HeightMm: dims.HeightMm, DepthMm: dims.DepthMm,
	}, unit.MaterialChoices, grips)
	if stackErr != nil {
		return engine.OpeningGripPlacement{}, fmt.Errorf("%w: la pila de frentes de %s no se puede leer: %s", domain.ErrInvalidRevisionSnapshot, unit.FurnitureInstanceID, stackErr.Error())
	}
	if stack == nil {
		// #1723: no front rows, nothing mounts.
		return engine.OpeningGripPlacement{}, nil
	}
	return engine.OpeningGripPlacementFor(len(stack.Rows)), nil
}

// frozenBOMProfile adapts a frozen profile onto the engine's BOM slice.
func frozenBOMProfile(profile *domain.FrozenGripProfile) *engine.ProjectGripBOMProfile {
	if profile == nil {
		return nil
	}
	members := make(map[string]engine.OpeningContractBOMMember, len(profile.BOMMembers))
	for key, member := range profile.BOMMembers {
		members[key] = engine.OpeningContractBOMMember{
			HardwareID: member.HardwareID, ComponentID: member.ComponentID,
			Rule: member.Rule, Unit: member.Unit, SpacingMm: member.SpacingMm,
			BarLengthMm: member.BarLengthMm,
		}
	}
	return &engine.ProjectGripBOMProfile{
		ProfileID: profile.ProfileID, Version: profile.BOMVersion, BOMMembers: members,
	}
}

// frozenProfileCode names the quoted profile from the frozen copy itself.
func frozenProfileCode(recipe *domain.GripSnapshotRecipe, profileID string) string {
	if recipe.TopProfile != nil && recipe.TopProfile.ProfileID == profileID {
		return recipe.TopProfile.Code
	}
	if recipe.BetweenProfile != nil && recipe.BetweenProfile.ProfileID == profileID {
		return recipe.BetweenProfile.Code
	}
	if recipe.BottomProfile != nil && recipe.BottomProfile.ProfileID == profileID {
		return recipe.BottomProfile.Code
	}
	return ""
}

// catalogModuleType maps a definition id onto its furniture type (” =
// inferior) — the recipe lookup key.
func catalogModuleType(catalog domain.Catalog, definitionID string) string {
	for i := range catalog.Modules {
		if catalog.Modules[i].ID == definitionID {
			if catalog.Modules[i].FurnitureType == "" {
				return "inferior"
			}
			return catalog.Modules[i].FurnitureType
		}
	}
	return "inferior"
}

// golaUnresolvedReason tells which furniture cannot take its gola and why
// (#1964). The code stays for support.
func golaUnresolvedReason(catalog domain.Catalog, definitionID string, interiorWidthMm int, bomErr *engine.OpeningResolutionError) string {
	furniture := definitionID
	for _, module := range catalog.Modules {
		if module.ID == definitionID {
			furniture = module.Name
			break
		}
	}
	reason := bomErr.Message
	if interiorWidthMm <= 0 {
		reason = "no se puede calcular su ancho interior; revisá que la estructura tenga costados y que sean del mismo espesor"
	}
	return fmt.Sprintf("la gola de «%s» no se puede resolver: %s (%s)", furniture, reason, bomErr.Code)
}

// openingQuoteInteriorWidth derives the run input from the unit's structure
// (commercial width minus the two lateral panels); 0 = underivable body
// context — reported truthfully by the engine, never guessed here.
func openingQuoteInteriorWidth(unit designOpeningUnit, widthMm int, catalog domain.Catalog) int {
	if unit.FurnitureDefinitionID == "" {
		return 0
	}
	for _, module := range catalog.Modules {
		if module.ID != unit.FurnitureDefinitionID || module.StructureID == "" {
			continue
		}
		for _, structure := range catalog.Structures {
			if structure.ID != module.StructureID {
				continue
			}
			if thickness, ok := engine.StructureSidePanelThicknessMm(structure, catalog); ok {
				if interior := widthMm - 2*thickness; interior > 0 {
					return interior
				}
			}
		}
		break
	}
	return 0
}

// openingQuoteSideThickness is the unit's lateral panel thickness (the body
// fact the run length subtracts at its outer ends); 0 = underivable — the
// unit then never joins a run (it keeps its own lines).
func openingQuoteSideThickness(unit designOpeningUnit, catalog domain.Catalog) int {
	for _, module := range catalog.Modules {
		if module.ID != unit.FurnitureDefinitionID || module.StructureID == "" {
			continue
		}
		for _, structure := range catalog.Structures {
			if structure.ID == module.StructureID {
				if thickness, ok := engine.StructureSidePanelThicknessMm(structure, catalog); ok {
					return thickness
				}
			}
		}
		break
	}
	return 0
}

// sameOpeningCommercialLines reports whether the base quote's frozen opening
// section and the design revision's freshly derived one are the SAME
// commercial truth (identity-to-identity: hardware, quantity and cut). An
// opening-only change — add, remove or profile swap — differs here even when
// no design item changed.
func sameOpeningCommercialLines(frozen *domain.QuoteCommercialSnapshot, opening *designOpeningCommercial) bool {
	var frozenLines []domain.QuoteCommercialOpeningBOMLine
	if frozen != nil {
		for _, entry := range frozen.OpeningBOM {
			frozenLines = append(frozenLines, entry.Lines...)
		}
	}
	var derivedLines []domain.QuoteCommercialOpeningBOMLine
	if opening != nil {
		for _, entry := range opening.Snapshot {
			derivedLines = append(derivedLines, entry.Lines...)
		}
	}
	if len(frozenLines) != len(derivedLines) {
		return false
	}
	key := func(line domain.QuoteCommercialOpeningBOMLine) string {
		return fmt.Sprintf("%s|%s|%d|%g", line.HardwareID, line.LineID, line.CutLengthMm, line.Quantity)
	}
	seen := make(map[string]int, len(frozenLines))
	for _, line := range frozenLines {
		seen[key(line)]++
	}
	for _, line := range derivedLines {
		k := key(line)
		if seen[k] == 0 {
			return false
		}
		seen[k]--
	}
	return true
}

// unitTakesGrip is engine.OpeningGripApplies over a unit of a design or a
// release (#1723). A definition missing from the catalog stays true so the
// caller's own check reports it.
func unitTakesGrip(catalog domain.Catalog, definitionID string, widthMm, heightMm, depthMm int, choices map[string]string, parameters map[string]any) (bool, error) {
	for i := range catalog.Modules {
		if catalog.Modules[i].ID == definitionID {
			return engine.OpeningGripApplies(catalog.Modules[i], catalog, engine.LayoutDims{
				WidthMm: widthMm, HeightMm: heightMm, DepthMm: depthMm,
			}, choices, parameters)
		}
	}
	return true, nil
}
