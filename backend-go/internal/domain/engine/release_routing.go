package engine

import (
	"fmt"
	"sort"
	"strings"

	"github.com/tiagofur/muebles-backend/internal/domain"
)

// #577 frozen manufacturing routing evidence. The ProductionRelease snapshot
// (schema v2) freezes a machine-NEUTRAL routing program per physical unit:
// what each released part requires (cut, edge banding sides, drilling) with
// exact part identity and machining provenance. It deliberately freezes
// manufacturing INTENT, never machine instructions (no PTX/SAW/MPR/CADmatic
// syntax, no controller coordinates) — station/machine adapters own that
// translation later (#591/#351 lane).
//
// Authority: the EXISTING #477 authoring resolve engine, invoked server-side
// at release time over the definition-default state (no authored occurrences,
// no relationships — release units already fail closed on those — and the
// catalog's component-instance hardware placements materialized as the
// effective manual set). No second manufacturing engine, no TS
// projectDrilling port: the Go resolver is the release-side authority.

// ReleaseRoutingProgramContract versions the frozen neutral program shape so
// a future extension never collides with a v1 payload.
const ReleaseRoutingProgramContract = "granete.release-manufacturing-program.v1"

// Neutral operation intents. DRILL and ROUTE are the neutral manufacturing
// intents; the physical execution vocabulary maps them to the existing "cnc"
// station operation at derivation time (domain part execution), never here.
// ROUTE (#1302 / §13.3) is the material-removal intent of the opening's
// resolved side notches — representation only until a machine profile
// evidences routing capability (adapters refuse, never approximate). BEVEL
// (#1327 slice 3) is the angled material-removal intent of the opening's
// resolved door bevels — the same representation-only discipline: a machine
// profile that cannot evidence an angled cut refuses, never approximates
// the wedge into a rectangular route.
const (
	ReleaseRoutingOperationCut      = "cut"
	ReleaseRoutingOperationEdgeBand = "edge_banding"
	ReleaseRoutingOperationDrill    = "drill"
	ReleaseRoutingOperationRoute    = "route"
	ReleaseRoutingOperationBevel    = "bevel"
)

// ReleaseRoutingHole is one frozen board-local machining feature (#477
// ResolveHole parity: face/reference plane, position, diameter, depth, type).
type ReleaseRoutingHole struct {
	Face       string  `json:"face"`
	XMm        float64 `json:"xMm"`
	YMm        float64 `json:"yMm"`
	DiameterMm float64 `json:"diameterMm"`
	DepthMm    float64 `json:"depthMm"`
	Type       string  `json:"type"`
}

// ReleaseRoutingCut is one frozen board-local material-removal box
// (#1302 / §13.3 ResolveRoutingCut parity): the resolved notch subtraction in
// the host part's local frame, never a recomputation.
type ReleaseRoutingCut struct {
	StartMm [3]float64 `json:"startMm"`
	SizeMm  [3]float64 `json:"sizeMm"`
}

// ReleaseRoutingBevel is one frozen board-local angled material removal
// (#1327 slice 3): the resolved bevel wedge in the host part's local frame —
// the bounding prism plus the angle and the hugged edge, never a
// recomputation nor a rectangular approximation of the wedge.
type ReleaseRoutingBevel struct {
	StartMm  [3]float64 `json:"startMm"`
	SizeMm   [3]float64 `json:"sizeMm"`
	AngleDeg float64    `json:"angleDeg"`
	Edge     string     `json:"edge"`
}

// ReleaseRoutingOperation is one frozen machining operation with the exact
// provenance the #477 resolver derived it from. Exactly one payload is
// non-empty: DRILL carries holes, ROUTE carries cuts, BEVEL carries the
// wedge (#1327 slice 3).
type ReleaseRoutingOperation struct {
	OperationID string                      `json:"operationId"`
	Provenance  ResolvedMachiningProvenance `json:"provenance"`
	Operation   string                      `json:"operation"`
	Holes       []ReleaseRoutingHole        `json:"holes"`
	Routing     []ReleaseRoutingCut         `json:"routing,omitempty"`
	Bevel       *ReleaseRoutingBevel        `json:"bevel,omitempty"`
}

// ReleaseRoutingPart is the frozen routing evidence of ONE released part.
// CncRequired is the EXPLICIT resolved verdict of the authoritative machining
// derivation — false means the resolver ran and produced no machining
// operation hosted on this part, never "data missing" (missing evidence keeps
// the whole program invalid and physical execution blocked).
type ReleaseRoutingPart struct {
	PartID           string                    `json:"partId"`
	Cut              bool                      `json:"cut"`
	EdgeBandingSides []string                  `json:"edgeBandingSides,omitempty"`
	CncRequired      bool                      `json:"cncRequired"`
	Operations       []ReleaseRoutingOperation `json:"operations,omitempty"`
}

// ReleaseRoutingUnit is the frozen routing program of one physical unit.
type ReleaseRoutingUnit struct {
	FurnitureInstanceID   string `json:"furnitureInstanceId"`
	FurnitureDefinitionID string `json:"furnitureDefinitionId"`
	// MachiningFingerprint is the #477 resolve fingerprint frozen at P1 time:
	// identical inputs resolve to the identical string, so a later catalog or
	// rule change can never silently reproduce this program.
	MachiningFingerprint string               `json:"machiningFingerprint"`
	Parts                []ReleaseRoutingPart `json:"parts"`
}

// ReleaseRoutingProgram is the neutral frozen routing section of a schema-v2
// ProductionRelease manufacturing snapshot.
type ReleaseRoutingProgram struct {
	Contract                string               `json:"contract"`
	IndustrialRulesRevision string               `json:"industrialRulesRevision"`
	Units                   []ReleaseRoutingUnit `json:"units"`
}

// ReleaseServerInputs carries the server-resolved resolve inputs (#875 slice
// 2) loaded ONCE by the storage loader (ReleaseServerResolveInputs) and
// shared by the #477 authoring resolve and the release gates/freeze: the
// pinned Standard release the profiles came from, the organization's
// synthesized side recipes (#916), its factory construction policy (#875)
// and the pinned profiles the commercial demand derives from (#917). A nil
// pointer or nil members mean "unavailable -> inherit/fail honest", never
// "guess".
type ReleaseServerInputs struct {
	LibraryReleaseID string                            `json:"libraryReleaseId,omitempty"`
	SideRecipes      []ResolvedSideRecipe              `json:"sideRecipes,omitempty"`
	Policy           *FactoryConstructionPolicy        `json:"policy,omitempty"`
	ProfilesByID     map[string]domain.HardwareProfile `json:"profilesById,omitempty"`
}

// DeriveReleaseRoutingProgram derives the neutral routing program of an exact
// release collection, plus each unit's profile hardware demand (#917) when
// server inputs carry pinned profiles. Pure and fail-closed: any structural
// or manufacturing error issue from the authoritative resolve blocks the
// whole derivation (a release can never commit without complete routing
// evidence), and a machining operation hosted outside the frozen BOM part
// identities is an error, never a silent drop.
// openings (#1305) maps each furniture instance to its per-furniture opening
// resolution; the routing resolve consumes the SAME fronts/members/modifiers
// the BOM expansion consumed, so the frozen machining evidence and the cut
// list agree on every constrained front. nil/absent = no opening.
func DeriveReleaseRoutingProgram(items []domain.DesignRevisionItem, units []ResolvedReleaseUnit, catalog domain.Catalog, server *ReleaseServerInputs, openings map[string]ReleaseUnitOpening) (*ReleaseRoutingProgram, [][]HardwareProfileDemandLine, error) {
	if len(items) != len(units) || len(units) == 0 {
		return nil, nil, fmt.Errorf("routing program requires matching nonempty items and units")
	}
	program := &ReleaseRoutingProgram{
		Contract:                ReleaseRoutingProgramContract,
		IndustrialRulesRevision: AuthoringIndustrialRulesRevision(),
		Units:                   make([]ReleaseRoutingUnit, 0, len(units)),
	}
	demand := make([][]HardwareProfileDemandLine, 0, len(units))
	for i := range units {
		unitProgram, unitDemand, err := deriveReleaseRoutingUnit(items[i], units[i], catalog, server, unitOpeningFor(openings, items[i].FurnitureInstanceID))
		if err != nil {
			return nil, nil, fmt.Errorf("routing unit %s: %w", items[i].FurnitureInstanceID, err)
		}
		program.Units = append(program.Units, *unitProgram)
		demand = append(demand, unitDemand)
	}
	if err := ValidateReleaseRoutingProgram(program, units); err != nil {
		return nil, nil, err
	}
	return program, demand, nil
}

func deriveReleaseRoutingUnit(item domain.DesignRevisionItem, unit ResolvedReleaseUnit, catalog domain.Catalog, server *ReleaseServerInputs, opening *ReleaseUnitOpening) (*ReleaseRoutingUnit, []HardwareProfileDemandLine, error) {
	var module domain.Module
	matches := 0
	for _, candidate := range catalog.Modules {
		if candidate.ID == unit.FurnitureDefinitionID {
			module = candidate
			matches++
		}
	}
	if matches != 1 {
		return nil, nil, fmt.Errorf("routing unit requires exactly one matching definition")
	}

	dims, err := releaseUnitLayoutDims(module, item)
	if err != nil {
		return nil, nil, err
	}

	// Definition-default resolve (#477) plus the furniture's inner edits
	// (#1863): no authored relationships, catalog hardware placements materialized as
	// the effective manual set. Same binding application and part identity
	// namespace the BOM resolution already used for this unit. Server
	// inputs (#875 slice 2) inject what the organization contributes to
	// this exact state: side recipes (#916) into structural
	// fixed-shelf-side joints and the factory station policy (#875) over
	// definition-default patterns — the release freezes the SAME governed
	// resolve the designer saw, never a parallel ungoverned one.
	var sideRecipes []ResolvedSideRecipe
	var policy *FactoryConstructionPolicy
	var profilesByID map[string]domain.HardwareProfile
	if server != nil {
		sideRecipes = server.SideRecipes
		policy = server.Policy
		profilesByID = server.ProfilesByID
	}
	input := AuthoringResolveInput{
		Module:                    module,
		Catalog:                   catalog,
		Dims:                      dims,
		OptionChoices:             item.MaterialChoices,
		Occurrences:               nil,
		Relationships:             nil,
		ManualPlacements:          nil,
		ManualPlacementsPresent:   false,
		EvaluatedParameters:       unit.EvaluatedParameters,
		ResolvedSideRecipes:       sideRecipes,
		FactoryConstructionPolicy: policy,
	}
	// #1305: the SAME governed opening the BOM consumed constrains the layout
	// here — fronts shrink the door boards, body modifiers cut the resolved
	// notches (which freeze as route operations) and the pinned members ride
	// as derived hardware. nil opening leaves the resolve byte-identical.
	if opening != nil {
		input.Fronts = opening.Fronts
		input.OpeningMembers = opening.Members
		input.OpeningBodyModifiers = opening.Modifiers
	}
	// #1863: the SAME edits the cut list consumed place the parts and the
	// hardware the machining derives from.
	if !item.InnerEdits.IsEmpty() {
		composed, err := composeInnerEdits(input, item.InnerEdits)
		if err != nil {
			return nil, nil, err
		}
		input.Occurrences = composed.occurrences
		input.ManualPlacements, input.ManualPlacementsPresent = composed.placements, true
	}
	resolved, err := ResolveAuthoringLayout(input)
	if err != nil {
		return nil, nil, err
	}
	if len(resolved.StructuralIssues) > 0 {
		if !item.InnerEdits.IsEmpty() {
			return nil, nil, innerEditErrorFromIssue(resolved.StructuralIssues[0])
		}
		return nil, nil, fmt.Errorf("authoring resolve rejected the definition-default state: %s", resolved.StructuralIssues[0].Message)
	}
	for _, issue := range resolved.ValidationIssues {
		if issue.Severity == domain.IssueSeverityError {
			return nil, nil, fmt.Errorf("machining derivation issue %s: %s", issue.Code, issue.Message)
		}
	}

	operationsByHost, err := releaseRoutingOperationsFromResolved(resolved.Machining.Operations)
	if err != nil {
		return nil, nil, err
	}

	parts := make([]ReleaseRoutingPart, 0, len(unit.BOM.BoardParts))
	knownHosts := make(map[string]bool, len(unit.BOM.BoardParts))
	for _, board := range unit.BOM.BoardParts {
		knownHosts[board.ID] = true
		sides := make([]string, 0, len(board.Edges))
		for _, edge := range board.Edges {
			if edge.Enabled {
				sides = append(sides, edge.Side)
			}
		}
		operations := operationsByHost[board.ID]
		// Deterministic order regardless of resolver map iteration order.
		sort.Slice(operations, func(a, b int) bool {
			return operations[a].OperationID < operations[b].OperationID
		})
		parts = append(parts, ReleaseRoutingPart{
			PartID:           board.ID,
			Cut:              true,
			EdgeBandingSides: sides,
			CncRequired:      len(operations) > 0,
			Operations:       operations,
		})
	}
	for host := range operationsByHost {
		if !knownHosts[host] {
			return nil, nil, fmt.Errorf("machining operation host %s is not a frozen part of this unit", host)
		}
	}
	// Part order is the frozen BOM order (already identity-stable).
	sort.Slice(parts, func(a, b int) bool { return parts[a].PartID < parts[b].PartID })

	// Commercial projection of the resolved profiles (#917): derived from
	// the profile resolution per verified contact of THIS unit — never from
	// the drilling output.
	return &ReleaseRoutingUnit{
		FurnitureInstanceID:   item.FurnitureInstanceID,
		FurnitureDefinitionID: unit.FurnitureDefinitionID,
		MachiningFingerprint:  resolved.Machining.ManufacturingFingerprint,
		Parts:                 parts,
	}, DeriveHardwareProfileDemand(&resolved.Machining, profilesByID), nil
}

// releaseUnitLayoutDims recomputes the exact layout dimensions the BOM
// resolution already validated: structure modules carry explicit positive
// integer dimensions on the item parameters, fixed modules resolve at their
// own definition dimensions (nil override).
func releaseUnitLayoutDims(module domain.Module, item domain.DesignRevisionItem) (*LayoutDims, error) {
	if strings.TrimSpace(module.StructureID) == "" {
		return nil, nil
	}
	dims := &LayoutDims{}
	for i, name := range []string{"widthMm", "heightMm", "depthMm"} {
		value, ok := item.Parameters[name].(float64)
		if !ok || !releaseUnitSafeInteger(value) || value <= 0 {
			return nil, fmt.Errorf("routing unit requires explicit positive integer %s", name)
		}
		switch i {
		case 0:
			dims.WidthMm = int(value)
		case 1:
			dims.HeightMm = int(value)
		case 2:
			dims.DepthMm = int(value)
		}
	}
	return dims, nil
}

// releaseRoutingOperationsFromResolved freezes the authoritative authoring
// machining operations into the neutral program vocabulary: a drilling
// operation (holes) freezes DRILL, a routing operation (cuts, #1302/§13.3)
// freezes ROUTE and a bevel operation (the wedge, #1327 slice 3) freezes
// BEVEL with the SAME resolved geometry. An operation with neither payload
// never freezes an intent — it is skipped exactly like the historical
// empty-hole skip (relationship resolutions may legitimately derive zero
// holes); any dual-payload operation is ambiguous and errors.
func releaseRoutingOperationsFromResolved(operations []ResolvedMachiningOperation) (map[string][]ReleaseRoutingOperation, error) {
	operationsByHost := make(map[string][]ReleaseRoutingOperation, len(operations))
	for _, operation := range operations {
		holes, cuts, wedge := len(operation.Holes) > 0, len(operation.Routing) > 0, operation.Bevel != nil
		payloads := 0
		for _, set := range []bool{holes, cuts, wedge} {
			if set {
				payloads++
			}
		}
		switch {
		case payloads > 1:
			switch {
			case holes && cuts:
				return nil, fmt.Errorf("machining operation %s carries both holes and routing cuts", operation.OperationID)
			case holes && wedge:
				return nil, fmt.Errorf("machining operation %s carries both holes and a bevel", operation.OperationID)
			default:
				return nil, fmt.Errorf("machining operation %s carries both routing cuts and a bevel", operation.OperationID)
			}
		case payloads == 0:
			continue
		case holes:
			frozenHoles := make([]ReleaseRoutingHole, 0, len(operation.Holes))
			for _, hole := range operation.Holes {
				frozenHoles = append(frozenHoles, ReleaseRoutingHole{
					Face: hole.Face, XMm: hole.XMm, YMm: hole.YMm,
					DiameterMm: hole.DiameterMm, DepthMm: hole.DepthMm, Type: hole.Type,
				})
			}
			operationsByHost[operation.HostComponentInstanceID] = append(operationsByHost[operation.HostComponentInstanceID], ReleaseRoutingOperation{
				OperationID: operation.OperationID,
				Provenance:  operation.Provenance,
				Operation:   ReleaseRoutingOperationDrill,
				Holes:       frozenHoles,
			})
		case cuts:
			frozenCuts := make([]ReleaseRoutingCut, 0, len(operation.Routing))
			for _, cut := range operation.Routing {
				frozenCuts = append(frozenCuts, ReleaseRoutingCut{StartMm: cut.StartMm, SizeMm: cut.SizeMm})
			}
			operationsByHost[operation.HostComponentInstanceID] = append(operationsByHost[operation.HostComponentInstanceID], ReleaseRoutingOperation{
				OperationID: operation.OperationID,
				Provenance:  operation.Provenance,
				Operation:   ReleaseRoutingOperationRoute,
				Routing:     frozenCuts,
			})
		default:
			operationsByHost[operation.HostComponentInstanceID] = append(operationsByHost[operation.HostComponentInstanceID], ReleaseRoutingOperation{
				OperationID: operation.OperationID,
				Provenance:  operation.Provenance,
				Operation:   ReleaseRoutingOperationBevel,
				Bevel: &ReleaseRoutingBevel{
					StartMm:  operation.Bevel.StartMm,
					SizeMm:   operation.Bevel.SizeMm,
					AngleDeg: operation.Bevel.AngleDeg,
					Edge:     operation.Bevel.Edge,
				},
			})
		}
	}
	return operationsByHost, nil
}

// ValidateReleaseRoutingProgram is the fail-closed structural validation every
// consumer (freeze and guard) runs over a frozen routing section. It proves
// COMPLETE part coverage and exact unit identity against the frozen collection
// — a program that cannot prove coverage is missing evidence, not no-CNC.
func ValidateReleaseRoutingProgram(program *ReleaseRoutingProgram, units []ResolvedReleaseUnit) error {
	if program == nil {
		return fmt.Errorf("routing program is missing")
	}
	if program.Contract != ReleaseRoutingProgramContract {
		return fmt.Errorf("routing program contract %q is not %s", program.Contract, ReleaseRoutingProgramContract)
	}
	if strings.TrimSpace(program.IndustrialRulesRevision) == "" {
		return fmt.Errorf("routing program requires the industrial rules revision")
	}
	if len(program.Units) != len(units) {
		return fmt.Errorf("routing program covers %d units, collection has %d", len(program.Units), len(units))
	}
	unitByID := make(map[string]ReleaseRoutingUnit, len(program.Units))
	for _, unit := range program.Units {
		if strings.TrimSpace(unit.FurnitureInstanceID) == "" {
			return fmt.Errorf("routing unit requires the furniture instance identity")
		}
		if _, dup := unitByID[unit.FurnitureInstanceID]; dup {
			return fmt.Errorf("routing unit %s appears more than once", unit.FurnitureInstanceID)
		}
		if strings.TrimSpace(unit.MachiningFingerprint) == "" {
			return fmt.Errorf("routing unit %s carries no machining fingerprint", unit.FurnitureInstanceID)
		}
		unitByID[unit.FurnitureInstanceID] = unit
	}
	for _, resolved := range units {
		unit, ok := unitByID[resolved.FurnitureInstanceID]
		if !ok {
			return fmt.Errorf("routing program does not cover unit %s", resolved.FurnitureInstanceID)
		}
		if unit.FurnitureDefinitionID != resolved.FurnitureDefinitionID {
			return fmt.Errorf("routing unit %s definition mismatch", resolved.FurnitureInstanceID)
		}
		frozenParts := make(map[string]bool, len(resolved.BOM.BoardParts))
		for _, board := range resolved.BOM.BoardParts {
			frozenParts[board.ID] = true
		}
		seenParts := make(map[string]bool, len(unit.Parts))
		for _, part := range unit.Parts {
			if strings.TrimSpace(part.PartID) == "" {
				return fmt.Errorf("routing part of unit %s requires identity", resolved.FurnitureInstanceID)
			}
			if _, dup := seenParts[part.PartID]; dup {
				return fmt.Errorf("routing part %s appears more than once", part.PartID)
			}
			seenParts[part.PartID] = true
			if !frozenParts[part.PartID] {
				return fmt.Errorf("routing part %s is not a frozen part of unit %s", part.PartID, resolved.FurnitureInstanceID)
			}
			if !part.Cut {
				return fmt.Errorf("routing part %s requires cut intent", part.PartID)
			}
			if part.CncRequired != (len(part.Operations) > 0) {
				return fmt.Errorf("routing part %s cncRequired verdict contradicts its operations", part.PartID)
			}
			seenOperations := make(map[string]bool, len(part.Operations))
			for _, operation := range part.Operations {
				if strings.TrimSpace(operation.OperationID) == "" {
					return fmt.Errorf("routing operation of part %s requires identity", part.PartID)
				}
				if _, dup := seenOperations[operation.OperationID]; dup {
					return fmt.Errorf("routing operation %s appears more than once", operation.OperationID)
				}
				seenOperations[operation.OperationID] = true
				switch operation.Operation {
				case ReleaseRoutingOperationDrill:
					if len(operation.Holes) == 0 {
						return fmt.Errorf("drilling operation %s freezes no holes", operation.OperationID)
					}
					if len(operation.Routing) > 0 {
						return fmt.Errorf("drilling operation %s must not carry routing cuts", operation.OperationID)
					}
					for _, hole := range operation.Holes {
						if strings.TrimSpace(hole.Face) == "" || strings.TrimSpace(hole.Type) == "" {
							return fmt.Errorf("routing operation %s freezes a hole without face or type", operation.OperationID)
						}
						if !(hole.DiameterMm > 0) || !(hole.DepthMm > 0) {
							return fmt.Errorf("routing operation %s freezes a hole without positive diameter/depth", operation.OperationID)
						}
					}
				case ReleaseRoutingOperationRoute:
					// #1302 / §13.3: a frozen routing operation IS the resolved
					// subtraction box — positive extents and an opening-profile
					// provenance that names the definition it came from.
					if len(operation.Routing) == 0 {
						return fmt.Errorf("routing operation %s freezes no cuts", operation.OperationID)
					}
					if len(operation.Holes) > 0 {
						return fmt.Errorf("routing operation %s must not carry holes", operation.OperationID)
					}
					if operation.Provenance.SourceKind != "openingProfile" {
						return fmt.Errorf("routing operation %s carries provenance %q; routing freezes only openingProfile provenance", operation.OperationID, operation.Provenance.SourceKind)
					}
					for _, cut := range operation.Routing {
						for _, extent := range cut.SizeMm {
							if !(extent > 0) {
								return fmt.Errorf("routing operation %s freezes a cut without positive extents", operation.OperationID)
							}
						}
					}
				case ReleaseRoutingOperationBevel:
					// #1327 slice 3: a frozen bevel operation IS the resolved
					// wedge — bounding prism with positive extents, the v1 45°
					// angle, a named edge and opening-profile provenance.
					if operation.Bevel == nil {
						return fmt.Errorf("bevel operation %s freezes no wedge", operation.OperationID)
					}
					if len(operation.Holes) > 0 || len(operation.Routing) > 0 {
						return fmt.Errorf("bevel operation %s must not carry holes or routing cuts", operation.OperationID)
					}
					if operation.Provenance.SourceKind != "openingProfile" {
						return fmt.Errorf("bevel operation %s carries provenance %q; bevel freezes only openingProfile provenance", operation.OperationID, operation.Provenance.SourceKind)
					}
					if operation.Bevel.AngleDeg != 45 {
						return fmt.Errorf("bevel operation %s freezes a %g° wedge; v1 freezes only 45°", operation.OperationID, operation.Bevel.AngleDeg)
					}
					if operation.Bevel.Edge != "top_front" && operation.Bevel.Edge != "bottom_front" {
						return fmt.Errorf("bevel operation %s freezes an unknown edge %q", operation.OperationID, operation.Bevel.Edge)
					}
					for _, extent := range operation.Bevel.SizeMm {
						if !(extent > 0) {
							return fmt.Errorf("bevel operation %s freezes a wedge without positive extents", operation.OperationID)
						}
					}
				default:
					return fmt.Errorf("routing operation %s carries unknown neutral intent %q", operation.OperationID, operation.Operation)
				}
				switch operation.Provenance.SourceKind {
				case "relationship", "manualHardwarePlacement", "openingProfile":
				default:
					return fmt.Errorf("routing operation %s carries unknown provenance %q", operation.OperationID, operation.Provenance.SourceKind)
				}
			}
		}
		for boardID := range frozenParts {
			if !seenParts[boardID] {
				return fmt.Errorf("routing program does not cover frozen part %s of unit %s", boardID, resolved.FurnitureInstanceID)
			}
		}
	}
	return nil
}
