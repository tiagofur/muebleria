package engine

import (
	"fmt"
	"math"

	"github.com/tiagofur/muebles-backend/internal/domain"
)

// Opening notch layout pass (#1287 / §13.3): the profile's DECLARED side
// notch — resolved once by ResolveOpeningBodyModifiers over the same
// resolution the fronts use — materializes as an exact local subtraction box
// on every side board. The box travels on LayoutComponent.Notches so the
// host geometry, the future machining operation and any renderer consume
// ONE definition — never two independent derivations.
//
// v1 geometry contract: only the top/bottom-boundary corner notch is
// materializable, at WHATEVER dimensions the profile declares — the engine
// never carries notch constants. (Provenance correction #1305/#1282: the
// 10×19 figures floated in early investigation are NOT a datasheet pass-
// through notch — on the p.42 drawing those callouts dimension the SU116
// support-mount machining on the gable, a 19-wide relief band with 10-deep
// notches. Whether an installation cuts the side at all is the §13.6
// construction decision, never an engine default.) #1529: a between
// boundary notches the sides under the front above each between edge. A
// non-zero front offset has no geometry consumer yet and fails closed; so
// does a notch that does not fit the board.

// applyOpeningNotchesToBoards materializes every resolved notch modifier
// onto the side boards it names by constructive role. It runs right after
// the fronts pass (the notches live on the body the opening constrained)
// and before the component projection, so AABB/transform derive with the
// notch attached — the published board stays a valid AABB whose SUBTRACTION
// is structured data, never a shrunk surrogate board.
func applyOpeningNotchesToBoards(boards []layoutBoard, modifiers []ResolvedOpeningBodyModifier) error {
	for _, modifier := range modifiers {
		if modifier.Effect != OpeningModifierEffectNotch {
			continue
		}
		if modifier.Role != "lateral" {
			return fmt.Errorf(
				"la muesca del perfil %s declara el rol %q; sólo el rol \"lateral\" tiene consumidor de geometría en v1",
				modifier.ProfileID, modifier.Role)
		}
		kind := openingBoundaryKind(modifier.Boundary)
		if kind != "top" && kind != "bottom" && kind != "between" {
			return fmt.Errorf(
				"la muesca del perfil %s sobre la frontera %q no tiene consumidor de geometría",
				modifier.ProfileID, kind)
		}
		if modifier.NotchOffsetMm != 0 {
			return fmt.Errorf(
				"la muesca del perfil %s con offset %d mm no tiene consumidor de geometría en v1 (sólo la esquina)",
				modifier.ProfileID, modifier.NotchOffsetMm)
		}
		// #1529 + #1706: a between notch serves each GRIPT between edge of
		// the stack (the resolved distribution, not every boundary), and a
		// top notch only exists when the top profile mounts. #1729: the
		// notch is CENTERED on the edge's gap — its Z range matches the
		// centered strip's range, the housing of the italian V-groove —
		// no longer hanging from the front above.
		var hangFromZ []float64
		if kind == "between" {
			rows, err := openingFrontRows(boards)
			if err != nil {
				return err
			}
			placement := OpeningGripPlacementFor(len(rows))
			for r, gripped := range placement.BetweenGripped {
				if gripped {
					gapCenter := (rows[r].bottomMm + rows[r+1].topMm) / 2
					hangFromZ = append(hangFromZ, gapCenter+modifier.NotchHeightMm/2)
				}
			}
			if len(hangFromZ) == 0 {
				// #1685/#1706: a furniture without stacked fronts — or whose
				// distribution grips no edge — has no boundary this modifier
				// addresses. Truthful absence, exactly like the between
				// runs/strips/BOM treat zero edges: nothing to cut, the
				// resolve keeps the boundaries that do exist.
				continue
			}
		}
		if kind == "top" {
			rows, err := openingFrontRows(boards)
			if err != nil {
				return err
			}
			if len(rows) > 0 && !OpeningGripPlacementFor(len(rows)).TopGrip {
				// #1706: the distribution leaves the top front to a between
				// grip — no top profile mounts, so its notch does not exist.
				// A furniture without front rows keeps the historical rule
				// (no stack to consult).
				continue
			}
		}
		placed := false
		for i := range boards {
			// #1708: the truthful host of a side notch is a CARCASS side
			// panel — the profile band lives at the carcass front plane, the
			// same host doctrine #1300 applies to the profile run. Drawer-box
			// walls carry the same lateral placement but are their own
			// agregado boards: their extent is the box's, and a joint the
			// distribution moved can fall outside it (the live failure that
			// froze a whole batch). Never cut an assembly board.
			if boards[i].assemblyInstanceID != "" {
				continue
			}
			if !boardIsOpeningSide(&boards[i]) {
				continue
			}
			if kind != "between" {
				notch, err := localNotchBox(&boards[i], modifier, kind)
				if err != nil {
					return err
				}
				boards[i].notches = append(boards[i].notches, notch)
				placed = true
				continue
			}
			for _, z := range hangFromZ {
				notch, err := localNotchBoxAt(&boards[i], modifier, z)
				if err != nil {
					return err
				}
				boards[i].notches = append(boards[i].notches, notch)
				placed = true
			}
		}
		if !placed {
			return fmt.Errorf(
				"la muesca del perfil %s no encontró tableros laterales que recortar",
				modifier.ProfileID)
		}
	}
	return nil
}

// resolveOpeningStripNotchDepths completes the notches whose depth follows the
// strip (#1530, §14.6): the strip's effective thickness — the material chosen
// for the fronts, else the component's own — plus the declared clearance. It
// is the thickness the cut list gives that same strip. The input is never
// mutated: one resolved recipe serves several furniture.
func resolveOpeningStripNotchDepths(modifiers []ResolvedOpeningBodyModifier, members *OpeningMembers, optionChoices map[string]string, catalog domain.Catalog) ([]ResolvedOpeningBodyModifier, error) {
	out := append([]ResolvedOpeningBodyModifier(nil), modifiers...)
	for i := range out {
		if out[i].Effect != OpeningModifierEffectNotch || out[i].NotchDepthSource != domain.NotchDepthFromStripThickness {
			continue
		}
		var strips []OpeningComponentMember
		if members != nil {
			strips = members.ComponentMembers
			if openingBoundaryKind(out[i].Boundary) == "between" {
				strips = members.BetweenComponentMembers
			}
		}
		thickness := 0
		for _, strip := range strips {
			comp, found := findComponent(catalog, strip.ComponentID)
			if !found || strip.Key != domain.GolaRoleStrip {
				continue
			}
			resolved, err := effectiveThicknessMm("FRENTE", comp.ThicknessMm, optionChoices, catalog.Materials)
			if err != nil {
				return nil, err
			}
			thickness = resolved
		}
		if thickness <= 0 {
			return nil, fmt.Errorf(
				"la muesca del perfil %s sigue el espesor de la tira, y el perfil no tiene una tira con alto y componente activos",
				out[i].ProfileID)
		}
		out[i].NotchDepthMm = float64(thickness) + out[i].NotchClearanceMm
	}
	return out, nil
}

// boardIsOpeningSide reports whether a board is a body side panel — the
// constructive role the profile's notch modifier addresses. Placement is
// the managed vocabulary, never a name match.
func boardIsOpeningSide(board *layoutBoard) bool {
	return board.placement == string(domain.PlacementLateralIzquierdo) ||
		board.placement == string(domain.PlacementLateralDerecho)
}

// localNotchBox derives the EXACT local subtraction box for one side board:
// the notch hugs the board's top (or bottom) end and its furniture-front
// edge, running through the full board thickness. The mapping reads the
// board's published basis (the same transform the contract carries), so a
// mirrored or flipped panel never receives a mirrored cut by accident.
func localNotchBox(board *layoutBoard, modifier ResolvedOpeningBodyModifier, kind string) (LayoutNotch, error) {
	lt, err := boardLocalTransform(board)
	if err != nil {
		return LayoutNotch{}, err
	}
	axis, sign, err := localAxisForFurnitureAxis(lt.Basis, 2, "vertical")
	if err != nil {
		return LayoutNotch{}, fmt.Errorf("componente %s: %w", board.id, err)
	}
	frontAxis, frontSign, err := localAxisForFurnitureAxis(lt.Basis, 1, "frente")
	if err != nil {
		return LayoutNotch{}, fmt.Errorf("componente %s: %w", board.id, err)
	}
	if frontAxis == axis {
		return LayoutNotch{}, fmt.Errorf("componente %s: el frente y la vertical comparten eje local", board.id)
	}
	sizes := [3]float64{board.widthMm, board.thicknessMm, board.lengthMm}

	start := [3]float64{}
	size := [3]float64{}
	// Vertical span: the notch hangs from the board's furniture-top end
	// (top boundary) or rises from its furniture-bottom end (bottom).
	axisSize := sizes[axis]
	if modifier.NotchHeightMm >= axisSize {
		return LayoutNotch{}, fmt.Errorf(
			"componente %s: la muesca %g mm no cabe en la dimensión vertical %g mm",
			board.id, modifier.NotchHeightMm, axisSize)
	}
	if (kind == "top") == (sign > 0) {
		start[axis] = axisSize - modifier.NotchHeightMm
	}
	size[axis] = modifier.NotchHeightMm

	// Front span: from the furniture-front edge toward the back.
	frontSize := sizes[frontAxis]
	if modifier.NotchDepthMm >= frontSize {
		return LayoutNotch{}, fmt.Errorf(
			"componente %s: la muesca %g mm no cabe en la dimensión de frente %g mm",
			board.id, modifier.NotchDepthMm, frontSize)
	}
	if frontSign > 0 {
		start[frontAxis] = frontSize - modifier.NotchDepthMm
	}
	size[frontAxis] = modifier.NotchDepthMm

	// Through the full remaining (thickness) axis.
	for a := 0; a < 3; a++ {
		if a != axis && a != frontAxis {
			size[a] = sizes[a]
		}
	}

	return LayoutNotch{
		StartMm:   start,
		SizeMm:    size,
		ProfileID: modifier.ProfileID,
		Boundary:  modifier.Boundary,
	}, nil
}

// localNotchBoxAt is the between-edge notch (#1529): the same box as
// localNotchBox, hanging from the furniture height topZ instead of the
// board's end.
func localNotchBoxAt(board *layoutBoard, modifier ResolvedOpeningBodyModifier, topZ float64) (LayoutNotch, error) {
	notch, err := localNotchBox(board, modifier, "top")
	if err != nil {
		return LayoutNotch{}, err
	}
	lt, err := boardLocalTransform(board)
	if err != nil {
		return LayoutNotch{}, err
	}
	axis, sign, err := localAxisForFurnitureAxis(lt.Basis, 2, "vertical")
	if err != nil {
		return LayoutNotch{}, fmt.Errorf("componente %s: %w", board.id, err)
	}
	sizes := [3]float64{board.widthMm, board.thicknessMm, board.lengthMm}
	bottomZ := topZ - modifier.NotchHeightMm
	if bottomZ < board.z || topZ > board.z+sizes[axis] {
		return LayoutNotch{}, fmt.Errorf(
			"componente %s: la muesca entre frentes (%g–%g mm) no cabe en el lateral", board.id, bottomZ, topZ)
	}
	if sign > 0 {
		notch.StartMm[axis] = bottomZ - board.z
	} else {
		notch.StartMm[axis] = board.z + sizes[axis] - topZ
	}
	return notch, nil
}

// boardLocalTransform recomputes the board's published local transform (the
// same math the component projection uses) without publishing a component.
func boardLocalTransform(board *layoutBoard) (LayoutLocalTransform, error) {
	lt, _, _, err := boardLocalPose(board)
	if err != nil {
		return LayoutLocalTransform{}, fmt.Errorf("componente %s: %w", board.id, err)
	}
	return lt, nil
}

// localAxisForFurnitureAxis finds the engine-local axis whose furniture
// image runs along the requested furniture axis (0=X, 1=Y front, 2=Z up)
// and reports whether the local + direction points along (+1) or against
// (−1) it. Boards publish axis-aligned bases, so the check is exact.
func localAxisForFurnitureAxis(basis LayoutBasis, furnitureAxis int, label string) (int, int, error) {
	columns := [3][3]float64{basis.X, basis.Y, basis.Z}
	for localAxis, column := range columns {
		component := column[furnitureAxis]
		if math.Abs(component-1) <= 1e-6 {
			return localAxis, 1, nil
		}
		if math.Abs(component+1) <= 1e-6 {
			return localAxis, -1, nil
		}
	}
	return 0, 0, fmt.Errorf("la base no alinea ningún eje local con el eje de mueble %q", label)
}
