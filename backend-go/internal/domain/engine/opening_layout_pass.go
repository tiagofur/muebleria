package engine

import (
	"fmt"
	"math"
	"reflect"
	"sort"
	"strings"

	"github.com/tiagofur/muebles-backend/internal/domain"
)

// Opening fronts layout pass (#1264 / V2 OPEN-FRONT): the server-resolved
// front region CONSTRAINS the expanded door/drawer-front boards. The pass
// runs over []layoutBoard right after expansion, BEFORE the authored-
// translation final pass — under an opening, the vertical placement of a
// front is the opening's, never client-authored — and before the pose
// projection, so AABB/localTransform/machining derive naturally downstream.
//
// Semantics (v1 single-region pilot): every front board keeps its authored
// width split and holguras (the catalog formulas' gaps stay intact); each
// grip consumes from its boundary — a top grip shrinks the board from the
// top, a bottom grip lifts its bottom edge (z += consumed). A negative
// consumption (case C's overhang, #1138) extends the board downward with
// the same arithmetic. Fail-closed: a board that would end non-positive
// rejects the resolve — never an invented size.
//
// Identity is never inferred from names or order: the boards are selected
// by the managed vocabulary (placement puerta/frente_cajon, or the FRENTE
// role the door-swing criterion already owns).

// applyOpeningFrontsToBoards applies the resolved front region to the door
// and drawer-front boards. It returns the set of constrained board indexes —
// their authored translation is superseded by the opening's constraint.
//
// #1529: contract v2 (front.EdgeGrips) always resolves with A3. A v1 pin
// keeps its v1 arithmetic on fronts side by side; over STACKED fronts, which
// #1528 blocked, it resolves with A3 using its discount as the top discount.
func applyOpeningFrontsToBoards(boards []layoutBoard, fronts []OpeningResolvedFront, cabinetHeightMm float64) (map[int]bool, error) {
	if len(fronts) == 0 {
		return nil, nil
	}
	// One front region per furniture: the project grip produces the v2
	// EdgeGrips (#1532); the stack inside it is read from the boards (A3,
	// #1529). There is no v1 arithmetic left: every producer of fronts is
	// the project grip.
	front := fronts[0]
	if front.EdgeGrips == nil {
		return nil, fmt.Errorf(
			"el frente resuelto no declara agarres por borde (contrato v2): el agarre del proyecto produce EdgeGrips siempre")
	}
	return applyOpeningA3ToBoards(boards, front, *front.EdgeGrips, cabinetHeightMm)
}

// applyOpeningA3ToBoards writes the A3 poses onto the front boards.
func applyOpeningA3ToBoards(boards []layoutBoard, front OpeningResolvedFront, grips OpeningEdgeGrips, cabinetHeightMm float64) (map[int]bool, error) {
	constrained := map[int]bool{}
	if !grips.resizesFronts() {
		// The wall cabinet's gola: the doors stay as the catalog builds them
		// and only lose the handle.
		for i := range boards {
			if !grips.empty() && boardIsOpeningFront(&boards[i]) {
				pruneOpeningHandleHardware(&boards[i], front)
			}
		}
		return constrained, nil
	}
	poses, _, err := openingA3Poses(boards, grips, cabinetHeightMm)
	if err != nil {
		return nil, err
	}
	for index, pose := range poses {
		board := &boards[index]
		board.z = pose[0]
		board.lengthMm = pose[1]
		constrained[index] = true
		// #1721: the pose above is the door's FINAL geometry — a count-rule
		// hinge pattern frozen before the grip re-distributes over the
		// trimmed length now (extremes keep their offsets from the REAL
		// edges, intermediates spread evenly; the count stays the bought
		// demand).
		reexpandHingePatternOnBoard(board)
		if !grips.empty() {
			pruneOpeningHandleHardware(board, front)
		}
	}
	return constrained, nil
}

// reexpandHingePatternOnBoard (#1721): the count-rule pattern hinges were
// frozen in mm against the door board's UNTRIMMED length; the A3 pose just
// wrote the door's final one. Re-distribute the pattern over that length —
// the owner's rule: with 90/90 and a 40 gola discount the top cup drops the
// same 40, because the offsets measure from the door's REAL edges. Boards
// without an expanded pattern (fixed placements, no pattern, suppressed
// pattern, body boards) pass through untouched.
func reexpandHingePatternOnBoard(board *layoutBoard) {
	if board.hingePattern == nil || len(board.hardware) == 0 {
		return
	}
	ys := hingeCountRuleYs(
		board.hingePattern.bottomMm,
		board.hingePattern.topMm,
		board.lengthMm,
		board.hingePattern.count,
	)
	if len(ys) == 0 {
		return
	}
	// The expansion emitted one copy per frozen Y of EVERY distinct pattern
	// placement (the 2P recipe carries two, one per door half) — all copies
	// of one pattern are identical except the frozen Y. Deduplicate back to
	// the distinct patterns first, or each copy would re-expand to N more.
	kept := make([]domain.HardwarePlacement, 0, len(board.hardware))
	var patterns []domain.HardwarePlacement
	for _, hp := range board.hardware {
		if hp.CountRule == nil {
			kept = append(kept, hp)
			continue
		}
		normalized := hp
		normalized.RelativePosition.YMm = 0
		normalized.RelativePosition.YFormula = ""
		duplicate := false
		for _, seen := range patterns {
			if reflect.DeepEqual(normalized, seen) {
				duplicate = true
				break
			}
		}
		if duplicate {
			continue
		}
		patterns = append(patterns, normalized)
	}
	for _, p := range patterns {
		for _, y := range ys {
			expanded := p
			expanded.RelativePosition.YMm = y
			expanded.RelativePosition.YFormula = ""
			kept = append(kept, expanded)
		}
	}
	board.hardware = kept
}

// pruneOpeningHandleHardware: gola / integrated grips are handle-free, so
// the 3D layout does not mount a pull bar (JALADERA) on a gripped front.
func pruneOpeningHandleHardware(board *layoutBoard, front OpeningResolvedFront) {
	if (len(front.Grips) == 0 && front.EdgeGrips.empty()) || len(board.hardware) == 0 {
		return
	}
	filtered := make([]domain.HardwarePlacement, 0, len(board.hardware))
	for _, hp := range board.hardware {
		if strings.EqualFold(hp.OptionRole, "JALADERA") || strings.EqualFold(hp.OptionRole, "JALADERAS") {
			continue
		}
		filtered = append(filtered, hp)
	}
	board.hardware = filtered
}

// boardIsOpeningFront reports whether a board is a door/drawer-front the
// opening region constrains: the managed placements plus the FRENTE role
// criterion the door-swing accessories already own.
func boardIsOpeningFront(board *layoutBoard) bool {
	// #1536: an opening STRIP is a real board but never a front of the A3
	// stack — server-declared at emission, excluded however its role reads.
	if board.openingStrip {
		return false
	}
	return board.placement == string(domain.PlacementPuerta) ||
		board.placement == string(domain.PlacementFrenteCajon) ||
		isDoorBoard(board)
}

// appendOpeningBetweenProfileHardware (#1536 r2): the BETWEEN profile's
// hardware run — one derived placement per BETWEEN EDGE of the resolved A3
// stack. The edges are the ROW boundaries (componentFrontRows: fronts whose
// vertical extents overlap share ONE row), never front-board pairs — two
// side-by-side doors are one row with ZERO between edges. The run hangs
// below row k−1's bottom edge, full furniture width, the envelope from the
// frozen datasheet, and is HOSTED ON THE CARCASS board (#1300: hosting on
// the front made the whole grip swing with the drawer/door motion — the
// truthful host is the carcass board, exactly like the top run).
// Fail-soft: a catalog hardware absent or inactive places nothing — the
// quote's BOM still demands it (the model sketch is the representation,
// never the demand).
func appendOpeningBetweenProfileHardware(layout *FurnitureLayout, catalog domain.Catalog, members OpeningMembers, dims LayoutDims) {
	hw, ok := findHardware(catalog, members.BetweenProfileHardwareID)
	if !ok || !hw.Active || members.BetweenProfileHeightMm <= 0 || members.BetweenProfileDepthMm <= 0 {
		return
	}
	rows := componentFrontRows(layout.Components)
	// #1706: one run per GRIPT edge of the resolved distribution — never one
	// per boundary.
	placement := OpeningGripPlacementFor(len(rows))
	if placement.BetweenEdgeCount() == 0 {
		return
	}
	// Carcass host (#1300): the first board that is NOT a stack front and
	// NOT a strip — the same truthful-host rule the top run applies.
	host := ""
	for i := range layout.Components {
		comp := &layout.Components[i]
		if comp.Kind != "board" ||
			comp.SlotID == "frente_cajon" || comp.SlotID == "puerta" ||
			strings.HasPrefix(comp.ComponentInstanceID, "opening-strip-") {
			continue
		}
		host = comp.ComponentInstanceID
		break
	}
	if host == "" {
		return
	}
	for k := 1; k < len(rows); k++ {
		if !placement.BetweenGripped[k-1] {
			continue
		}
		// Run k is CENTERED on the gripped edge's gap (#1729, owner vivo:
		// «la gola C quedó muy abajo» with the hang-below rule): its center
		// = the center of the space between the two fronts of the pair —
		// the same centered rule the between strips follow.
		gapCenter := (rows[k-1][0] + rows[k][1]) / 2
		z := gapCenter - members.BetweenProfileHeightMm/2
		layout.Hardware = append(layout.Hardware, buildDerivedHardware(
			hw,
			fmt.Sprintf("opening-profile-between-%s-%d", hw.ID, k),
			// #1689: min corner — the run's depth reaches BACK from the
			// front plane (dims[1] inside), never floating ahead of it.
			[3]float64{0, float64(dims.DepthMm) - members.BetweenProfileDepthMm, z},
			LayoutBasis{
				X: [3]float64{1, 0, 0},
				Y: [3]float64{0, 1, 0},
				Z: [3]float64{0, 0, 1},
			},
			[3]float64{float64(dims.WidthMm), members.BetweenProfileDepthMm, members.BetweenProfileHeightMm},
			host,
			"bottom",
		))
	}
}

// componentFrontRows mirrors openingFrontRows over the PUBLISHED components:
// the front-slot boards (frente_cajon/puerta, never the strips) grouped into
// rows by vertical overlap ({bottom, top} pairs, top → bottom).
func componentFrontRows(components []LayoutComponent) [][2]float64 {
	type rowSpan struct{ bottom, top float64 }
	var rows []rowSpan
	for i := range components {
		comp := &components[i]
		if comp.Kind != "board" ||
			(comp.SlotID != "frente_cajon" && comp.SlotID != "puerta") ||
			strings.HasPrefix(comp.ComponentInstanceID, "opening-strip-") {
			continue
		}
		bottom, top := comp.Transform.TranslationMm[2], comp.Transform.TranslationMm[2]+comp.LengthMm
		placed := false
		for r := range rows {
			overlap := math.Min(top, rows[r].top) - math.Max(bottom, rows[r].bottom)
			if overlap <= openingStackToleranceMm {
				continue
			}
			if math.Abs(bottom-rows[r].bottom) > openingRowAlignToleranceMm ||
				math.Abs(top-rows[r].top) > openingRowAlignToleranceMm {
				return nil // mixed side-by-side + stacked: not a single column
			}
			placed = true
			break
		}
		if !placed {
			rows = append(rows, rowSpan{bottom: bottom, top: top})
		}
	}
	sort.SliceStable(rows, func(a, b int) bool { return rows[a].bottom > rows[b].bottom })
	pairs := make([][2]float64, 0, len(rows))
	for _, row := range rows {
		pairs = append(pairs, [2]float64{row.bottom, row.top})
	}
	return pairs
}

// OpeningMembersFromFrozenPin projects the pin's declared members onto the
// layout's derived-hardware input (#1274). ONE projection feeds the authoring
// resolve and the production release — a copy here and a copy there would
// drift. nil when the pin declares no members.
func OpeningMembersFromFrozenPin(selection *domain.DesignOpeningSelection) *OpeningMembers {
	if selection == nil || selection.ProfilePin == nil || selection.ProfilePin.BOM == nil {
		return nil
	}
	var spacing int
	if support := selection.ProfilePin.BOM.Members["supports"]; support.HardwareID != "" && support.SpacingMm != nil {
		spacing = *support.SpacingMm
	}
	members := &OpeningMembers{
		ProfileHardwareID: selection.ProfilePin.BOM.Members["profile"].HardwareID,
		SupportHardwareID: selection.ProfilePin.BOM.Members["supports"].HardwareID,
		CapHardwareID:     selection.ProfilePin.BOM.Members["endCaps"].HardwareID,
		SupportSpacingMm:  spacing,
		ProfileHeightMm:   selection.ProfilePin.ProfileHeightMm,
		ProfileDepthMm:    selection.ProfilePin.ProfileDepthMm,
	}
	if dims := selection.ProfilePin.BOM.Members["supports"].DimensionsMm; dims != nil {
		members.SupportDimsMm = &(*dims)
	}
	if dims := selection.ProfilePin.BOM.Members["endCaps"].DimensionsMm; dims != nil {
		members.CapDimsMm = &(*dims)
	}
	// #1327: component members (panels) freeze with the BOM slice — the key
	// is the member identity, component_id the reference, dims [along-run,
	// depth, height] the placed envelope. Without declared dims the member
	// places nothing (truthful absence, never an invented envelope).
	for key, member := range selection.ProfilePin.BOM.Members {
		if member.ComponentID == "" || member.DimensionsMm == nil {
			continue
		}
		depth, height := (*member.DimensionsMm)[1], (*member.DimensionsMm)[2]
		if depth <= 0 || height <= 0 {
			continue
		}
		members.ComponentMembers = append(members.ComponentMembers, OpeningComponentMember{
			Key: key, ComponentID: member.ComponentID, DepthMm: depth, HeightMm: height,
		})
	}
	if members.ProfileHardwareID == "" && members.SupportHardwareID == "" && members.CapHardwareID == "" && len(members.ComponentMembers) == 0 {
		return nil
	}
	return members
}

// applyOpeningFrontsToBomParts (#1305) mirrors applyOpeningFrontsToBoards
// over the BOM expansion so the cut list and the layout can never disagree
// about a constrained front's size. The BOM carries no pose: when the stack
// matters (contract v2, or any consuming grip), stackBoards supplies the
// layout boards of the SAME furniture and the A3 measure is copied to each
// part by its id (BoardPart.ID = layoutBoard.id for the composed expansion).
// Fail-closed: a front part without its board, or a part that would end
// non-positive, rejects the resolve — never an invented size.
func applyOpeningFrontsToBomParts(parts []domain.BoardPart, fronts []OpeningResolvedFront, stackBoards func() ([]layoutBoard, float64, error)) error {
	if len(fronts) == 0 {
		return nil
	}
	front := fronts[0]
	if !front.EdgeGrips.resizesFronts() {
		return nil
	}
	var boards []layoutBoard
	var cabinetHeightMm float64
	if stackBoards != nil {
		var err error
		if boards, cabinetHeightMm, err = stackBoards(); err != nil {
			return err
		}
	}
	if boards == nil {
		// No poses (legacy flat module): the stack is unreadable — the
		// fail-closed state, never a shrink the layout would contradict.
		return stackedFrontsError()
	}
	poses, _, err := openingA3Poses(boards, *front.EdgeGrips, cabinetHeightMm)
	if err != nil {
		return err
	}
	lengthByID := map[string]float64{}
	for index, pose := range poses {
		lengthByID[boards[index].id] = pose[1]
	}
	for i := range parts {
		if !bomPartIsOpeningFront(&parts[i]) {
			continue
		}
		length, ok := lengthByID[parts[i].ID]
		if !ok {
			return fmt.Errorf("el frente %s del despiece no tiene su tablero en el layout; no se puede aplicar el agarre", parts[i].ID)
		}
		parts[i].LengthMm = length
	}
	return nil
}

// openingStackToleranceMm absorbs formula rounding when two fronts share a
// row: their vertical extents must overlap by more than this to count as
// side by side.
const openingStackToleranceMm = 0.5

// stackedFrontsError is the fail-closed state for stacks A3 cannot read
// (#1528/#1529): a bottom gola over stacked fronts, or a stack without poses.
func stackedFrontsError() *OpeningResolutionError {
	return openingFail(OpeningErrStackedFronts,
		"este agarre no se puede aplicar a los frentes apilados de este mueble")
}

// bomPartIsOpeningFront is the BOM twin of boardIsOpeningFront: the SAME
// managed placements plus the SAME FRENTE role criterion, evaluated on the
// placement the composed expansion copied from the component (#1305).
func bomPartIsOpeningFront(part *domain.BoardPart) bool {
	return part.Placement == string(domain.PlacementPuerta) ||
		part.Placement == string(domain.PlacementFrenteCajon) ||
		strings.EqualFold(part.OptionRole, "FRENTE")
}

// openingDepthReductionAnnotations (#1317) is the BOM twin of the layout
// pass's TECHO correction: every full-depth panel of the boundary's
// canonical placement (superior at a top gola, base at a rebase) has its
// finished WIDTH (the depth extent of a horizontal panel — widthFormula
// "PD", the same convention the layout pose publishes) reduced by the
// declared reduction. The manguete frontal carries its own depth (≠ PD) and
// its correction is position-only — no annotation, the cut line is intact.
// The map keys by part ID; nil = nothing declared. The BOM carries no pose,
// so the annotation keys on the managed placement vocabulary plus the
// full-depth signature — the same criterion as the layout pass over
// canonical structures.
//
// #1725: the layout pass only touches wood whose ConstructiveRole is the
// role the profile declares; the twin applies the SAME role filter (read
// from the catalog component each part was expanded from), so a full-depth
// panel of another role is a no-op on both sides — never a layout no-op
// with a trimmed cut line.
func openingDepthReductionAnnotations(
	parts []domain.BoardPart,
	modifiers []ResolvedOpeningBodyModifier,
	depthMm int,
	components []domain.Component,
) (map[string]float64, error) {
	var annotations map[string]float64
	var roleByComponent map[string]string
	for _, modifier := range modifiers {
		if modifier.Effect != OpeningModifierEffectDepthReduction {
			continue
		}
		kind := openingBoundaryKind(modifier.Boundary)
		if kind != "top" && kind != "bottom" {
			return nil, fmt.Errorf(
				"la reducción de profundidad del perfil %s sobre la frontera %q no tiene consumidor en el BOM",
				modifier.ProfileID, kind)
		}
		wantedPlacement := string(domain.PlacementSuperior)
		if kind == "bottom" {
			wantedPlacement = string(domain.PlacementBase)
		}
		if roleByComponent == nil {
			roleByComponent = make(map[string]string, len(components))
			for _, comp := range components {
				roleByComponent[comp.ID] = constructionConstructiveRole(comp)
			}
		}
		for i := range parts {
			part := &parts[i]
			// At the bottom every floor is trimmed (see the layout pass): a floor
			// set back from the rear wall still reaches the front.
			if part.Placement != wantedPlacement || (kind == "top" && part.WidthMm != depthMm) {
				continue
			}
			role := roleByComponent[part.CatalogComponentID]
			if role != modifier.Role && !(kind == "bottom" && isUndeclaredFloor(part.Placement, role)) {
				continue
			}
			if previous, seen := annotations[part.ID]; seen && previous != modifier.DepthReductionMm {
				return nil, fmt.Errorf(
					"la pieza %s recibe dos reducciones de profundidad distintas (%g y %g)",
					part.ID, previous, modifier.DepthReductionMm)
			}
			if annotations == nil {
				annotations = map[string]float64{}
			}
			annotations[part.ID] = modifier.DepthReductionMm
		}
	}
	return annotations, nil
}

// OpeningMembers is the pinned member set (#1274) the layout materializes
// as DERIVED hardware placements when the design's opening constrained a
// furniture's fronts: the gola run plus its factory-declared companions.
// The ids and the spacing come from the selection's profile pin — never
// the live catalog — so a datasheet change never drifts a resolved model.
//
// #1283 / §13.2: the declared datasheet geometry rides with the pin too.
// ProfileHeightMm/ProfileDepthMm are the profile's physical envelope
// (8006: 56.5 tall × 27.2 deep); Support/Cap dims are each accessory's
// declared envelope [along-run, depth, height]. Zero/nil = the pin does not
// declare the geometry (pre-#1283 pin) and the layout places nothing — the
// truthful absence, never an engine constant.
type OpeningMembers struct {
	ProfileHardwareID string
	SupportHardwareID string
	CapHardwareID     string
	SupportSpacingMm  int
	ProfileHeightMm   float64
	ProfileDepthMm    float64
	SupportDimsMm     *[3]float64
	CapDimsMm         *[3]float64
	// #1327: component members (panels — the italian gola strip) the profile
	// places as BOARDS, not hardware. Declared dims [along-run, depth,
	// height]: the layout uses depth as the furniture-depth extent and height
	// as the vertical extent; members without declared dims place nothing
	// (truthful absence, never an invented envelope).
	ComponentMembers []OpeningComponentMember
	// #1536: the strip members the BETWEEN profile declares — one board per
	// between edge of the front stack (the top-strip rule mirrored at every
	// horizontal joint). Empty = the recipe declares no between strips.
	BetweenComponentMembers []OpeningComponentMember
	// #1536: the BETWEEN profile's own hardware run (the C profile between
	// fronts) — id + declared datasheet envelope. Empty id = the recipe
	// declares no between profile hardware (truthful absence).
	BetweenProfileHardwareID string
	BetweenProfileHeightMm   float64
	BetweenProfileDepthMm    float64
}

// OpeningComponentMember is one component reference the profile places as a
// board (#1327).
type OpeningComponentMember struct {
	Key         string
	ComponentID string
	DepthMm     float64
	HeightMm    float64
}

// attachOpeningMembers appends the member placements to the FIRST
// constrained front board (the door/drawer-front the opening shrank) — the
// channel physically sits on that front's freed edge: anchorFace top for a
// top-boundary grip (gola), bottom for rebase. Placements live in the front
// board's face frame: x runs across the front's width (≈ the useful span),
// y sits at the freed edge. Industry conventions (#1274 research): one run
// centered on the span, ceil(span/spacing)+1 supports spread evenly, one
// cap per exposed end. Honest absences: no constrained front or no profile
// member places nothing.
// appendOpeningMemberLayoutHardware emits the derived opening hardware directly
// in furniture space (#1274 / #1276): the profile spans the full furniture width
// [0, dims.WidthMm], aligned at the top-front of the carcass [0, DepthMm, HeightMm].
// #1296: supports mount on the sides' INNER faces (sideThicknessMm in from each
// outer face), behind the profile and centered on its height; the right support
// mirrors the left in X.
//
// #1283 / §13.2: every envelope comes from the pinned datasheet declaration,
// never from engine constants. The references are explicit:
//   - Height reference: the carcass top plane at a top-boundary gola
//     (dims.HeightMm; the bottom plane at a bottom boundary). The support's
//     local origin sits at profile height / 2 from that reference — the
//     support SKP must be modeled with its grip point as local origin.
//   - Depth reference: the carcass front plane (the profile's front face is
//     flush with it; the declared depth reaches back under the top).
func appendOpeningMemberLayoutHardware(layout *FurnitureLayout, catalog domain.Catalog, members OpeningMembers, dims LayoutDims, bottomBoundary bool, floorZ float64, hostBoardID string, sideThicknessMm float64) {
	face := "top"
	if bottomBoundary {
		face = "bottom"
	}
	// #1706: the stack's distribution decides whether the top profile mounts
	// at all — with four or more fronts the between pairs reach the top
	// front and the top run/soportes/tapas do not exist. A furniture without
	// front rows keeps the historical rule (no stack to consult), and a
	// bottom boundary (v1) keeps its own mounting.
	if !bottomBoundary {
		rows := componentFrontRows(layout.Components)
		if len(rows) > 0 && !OpeningGripPlacementFor(len(rows)).TopGrip {
			return
		}
	}
	if members.ProfileHardwareID == "" {
		return
	}
	// §13.2 fail-closed: a pin without declared datasheet geometry (pre-#1283
	// rows) places no opening hardware — an invented envelope is never a
	// fallback for a missing declaration.
	if members.ProfileHeightMm <= 0 || members.ProfileDepthMm <= 0 {
		return
	}
	totalW := float64(dims.WidthMm)
	totalH := float64(dims.HeightMm)
	totalD := float64(dims.DepthMm)

	zPos := totalH
	if bottomBoundary {
		zPos = floorZ
	}
	yPos := totalD

	// The wall cabinet's gola fits the floor's front edge BETWEEN the sides,
	// so its run is exactly as long as the floor.
	profileX, profileW := 0.0, totalW
	if bottomBoundary {
		profileX, profileW = sideThicknessMm, totalW-2*sideThicknessMm
	}
	profileZ := zPos - members.ProfileHeightMm
	if bottomBoundary {
		profileZ = zPos
	}

	// 1. Profile: spanning the entire furniture width from X = 0 to X = totalW,
	// front face flush with the carcass front plane, vertical envelope from
	// the declared datasheet (8006: 56.5 tall × 27.2 deep).
	// #1689: the box publishes its MIN CORNER — the same convention the
	// supports/caps below and every board use. The anchor (front-top plane)
	// stays the geometry's derivation reference; the published translation is
	// the corner of [0,dims] in the published basis, so every consumer that
	// draws the box lands it inside the band instead of floating off the
	// front plane.
	if hw, ok := findHardware(catalog, members.ProfileHardwareID); ok && hw.Active {
		layout.Hardware = append(layout.Hardware, buildDerivedHardware(
			hw,
			fmt.Sprintf("opening-profile-%s", hw.ID),
			[3]float64{profileX, yPos - members.ProfileDepthMm, profileZ},
			LayoutBasis{
				X: [3]float64{1, 0, 0},
				Y: [3]float64{0, 1, 0},
				Z: [3]float64{0, 0, 1},
			},
			[3]float64{profileW, members.ProfileDepthMm, members.ProfileHeightMm},
			hostBoardID,
			face,
		))
	}

	// 2. Supports (#1296, owner convention): the bracket screws to the side
	// panel's INNER face, sits BEHIND the profile band and centers on the
	// profile's height. The re-modeled SU116 SKP carries its local (0,0,0) at
	// the L's corner — the plate's mounting face (X=0, against the side),
	// the arm's rear edge (Y=0) and the bracket's bottom (Z=0) — growing
	// +X (into the cabinet), +Y (toward the front) and +Z (up). The engine
	// places that origin at:
	//   X = the side's inner face (sideThicknessMm from each outer face)
	//   Y = profileBack − armDepth (the arm tip meets the profile's rear face)
	//   Z = the profile section's center − bracketHeight/2 (centered in height)
	// Members without declared geometry place nothing.
	if members.SupportHardwareID != "" && members.SupportDimsMm != nil {
		if hw, ok := findHardware(catalog, members.SupportHardwareID); ok && hw.Active {
			supportDims := *members.SupportDimsMm
			xLeft := sideThicknessMm
			xRight := totalW - sideThicknessMm
			ySupport := yPos - members.ProfileDepthMm - supportDims[1]
			zSupport := zPos - members.ProfileHeightMm/2 - supportDims[2]/2
			if bottomBoundary {
				zSupport = zPos + members.ProfileHeightMm/2 - supportDims[2]/2
			}
			// Left support: plate against the left side's inner face.
			layout.Hardware = append(layout.Hardware, buildDerivedHardware(
				hw,
				fmt.Sprintf("opening-support-left-%s", hw.ID),
				[3]float64{xLeft, ySupport, zSupport},
				LayoutBasis{
					X: [3]float64{1, 0, 0},
					Y: [3]float64{0, 1, 0},
					Z: [3]float64{0, 0, 1},
				},
				supportDims,
				hostBoardID,
				face,
			))
			// Intermediate supports if width exceeds spacing: spread over the
			// INNER span between the side plates.
			if members.SupportSpacingMm > 0 && totalW > float64(members.SupportSpacingMm) {
				count := int(totalW / float64(members.SupportSpacingMm))
				innerSpan := xRight - xLeft
				for i := 1; i <= count; i++ {
					stepX := xLeft + (innerSpan/float64(count+1))*float64(i)
					layout.Hardware = append(layout.Hardware, buildDerivedHardware(
						hw,
						fmt.Sprintf("opening-support-mid-%d-%s", i, hw.ID),
						[3]float64{stepX, ySupport, zSupport},
						LayoutBasis{
							X: [3]float64{1, 0, 0},
							Y: [3]float64{0, 1, 0},
							Z: [3]float64{0, 0, 1},
						},
						supportDims,
						hostBoardID,
						face,
					))
				}
			}
			// Right support: plate against the right side's inner face, mirrored in X.
			layout.Hardware = append(layout.Hardware, buildDerivedHardware(
				hw,
				fmt.Sprintf("opening-support-right-%s", hw.ID),
				[3]float64{xRight, ySupport, zSupport},
				LayoutBasis{
					X: [3]float64{-1, 0, 0},
					Y: [3]float64{0, 1, 0},
					Z: [3]float64{0, 0, 1},
				},
				supportDims,
				hostBoardID,
				face,
			))
		}
	}

	// 3. End Caps: the cap covers the profile's exposed section end, so its
	// envelope sits INSIDE the profile's band — origin at the box's MIN
	// corner (the host's fallback box extends +axes from the translation;
	// an origin at the top-front plane would float above/in front of the
	// cabinet). Left cap spans X [0, 3]; right mirrors at the far end.
	if members.CapHardwareID != "" && members.CapDimsMm != nil {
		if hw, ok := findHardware(catalog, members.CapHardwareID); ok && hw.Active {
			capDims := *members.CapDimsMm
			capY := yPos - capDims[1]
			capZ := zPos - capDims[2]
			layout.Hardware = append(layout.Hardware,
				buildDerivedHardware(hw, fmt.Sprintf("opening-cap-left-%s", hw.ID), [3]float64{0, capY, capZ}, LayoutBasis{X: [3]float64{1, 0, 0}, Y: [3]float64{0, 1, 0}, Z: [3]float64{0, 0, 1}}, capDims, hostBoardID, face),
				buildDerivedHardware(hw, fmt.Sprintf("opening-cap-right-%s", hw.ID), [3]float64{totalW, capY, capZ}, LayoutBasis{X: [3]float64{-1, 0, 0}, Y: [3]float64{0, 1, 0}, Z: [3]float64{0, 0, 1}}, capDims, hostBoardID, face),
			)
		}
	}
}

func buildDerivedHardware(hw domain.Hardware, placementID string, translation [3]float64, basis LayoutBasis, dims [3]float64, hostBoardID string, anchorFace string) LayoutHardware {
	shape := "custom"
	if hw.PreviewShape != nil && *hw.PreviewShape != "" {
		shape = *hw.PreviewShape
	}
	var assetID, assetRevisionID, sha256, rep, valState, prepState string
	var expectedBytes int64
	var mountFrame *domain.HardwareMountFrame
	if hw.VisualAsset != nil {
		assetID = hw.VisualAsset.AssetID
		assetRevisionID = hw.VisualAsset.AssetRevisionID
		sha256 = hw.VisualAsset.SHA256
		rep = string(hw.VisualAsset.Representation)
		valState = string(hw.VisualAsset.ValidationState)
		expectedBytes = hw.VisualAsset.SizeBytes
		prepState = string(hw.VisualAsset.PreparationState)
		mountFrame = hw.VisualAsset.MountFrame
	}

	return LayoutHardware{
		PlacementID:             placementID,
		HardwareID:              hw.ID,
		Name:                    hw.Name,
		Shape:                   shape,
		AnchorFace:              anchorFace,
		HostComponentInstanceID: hostBoardID,
		PlacementKind:           HardwarePlacementKindDerived,
		Transform:               LayoutTransform{TranslationMm: translation},
		DimensionsMm:            dims,
		LocalTransform:          LayoutLocalTransform{TranslationMm: translation, Basis: basis},
		AssetID:                 assetID,
		AssetRevisionID:         assetRevisionID,
		SHA256:                  sha256,
		ExpectedBytes:           expectedBytes,
		Representation:          rep,
		ValidationState:         valState,
		PreparationState:        prepState,
		MountFrame:              mountFrame,
	}
}

// openingFrontsBottomBoundary reports the zone edge the member hardware
// anchors to: a bottom grip (rebase) frees the front's bottom edge,
// anything else (gola's top consumption) the top edge.
func openingFrontsBottomBoundary(fronts []OpeningResolvedFront) bool {
	if grips := fronts[0].EdgeGrips; grips != nil && grips.BottomGola {
		return true
	}
	for _, grip := range fronts[0].Grips {
		if grip.Boundary == "bottom" {
			return true
		}
	}
	return false
}

// openingStripCutWidthMm (#1816): an opening strip is cut from its catalog
// component's board, so of the two declared section measures (depth along
// furniture Y, height along Z) the one equal to the board thickness IS the
// thickness and the other is the cut width. A horizontal strip (depth 40,
// height 18 on an 18 mm board) cuts 40 wide; a vertical one — the italian
// gola band seated in the 15 × 70 side notches, 15 mm board — cuts 70 wide.
// When neither matches (or the thickness is unknown) the historical rule
// stands: the declared depth.
func openingStripCutWidthMm(strip OpeningComponentMember, catalog domain.Catalog) int {
	width := strip.DepthMm
	if comp, found := findComponent(catalog, strip.ComponentID); found && comp.ThicknessMm > 0 {
		thickness := float64(comp.ThicknessMm)
		if math.Abs(strip.DepthMm-thickness) < 0.5 && math.Abs(strip.HeightMm-thickness) >= 0.5 {
			width = strip.HeightMm
		}
	}
	return int(math.Round(width))
}
