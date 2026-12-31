package engine

import (
	"fmt"
	"math"
	"sort"
	"strconv"
	"strings"

	"github.com/tiagofur/muebles-backend/internal/domain"
)

// #1714 — the count-rule hinge pattern (#1579) avoids what sits behind its
// door. The pattern spreads the intermediate hinges evenly between the end
// offsets and knows nothing about the bay: an intermediate hinge could land
// on a shelf or on an interior drawer (box, runners, front-to-door
// brackets) and collide when the door opens. Owner decisions (2026-12-04):
//
//   - automatic only: the zones come from the geometry the layout already
//     resolved behind each door (shelves + the boards of drawer-family
//     agregados); nothing new is authored;
//   - the clearance is a factory decision (DoorHingeAvoidClearanceMm,
//     default 40 mm on each side of the obstacle);
//   - notched shelves are out of scope.
//
// Fixed rules from the issue: the COUNT never changes (la compra no
// cambia); the first and last hinge keep their end offsets; an intermediate
// hinge with no free gap keeps its nominal position and the layout reports
// a visible notice.
//
// TS parity: avoidHingeZoneYs in packages/domain/src/hingeAvoidZones.ts,
// pinned by contracts/hingeAvoidZones.contract.json.

// hingeAvoidConflict is one hinge that still sits on an obstacle after the
// avoidance: an extreme (never moved) or an intermediate with no free gap.
type hingeAvoidConflict struct {
	yMm float64 // the hinge's (kept) door-local Y
}

// avoidHingeZoneYs moves the intermediate hinges of a pattern out of the
// obstacle spans. ys are the pattern's door-local positions (first and last
// are the end offsets); obstacles are door-local [low, high] spans; the
// clearance widens each span on both sides. A hinge strictly inside a
// widened span collides; a hinge on its boundary is free.
//
// Each colliding intermediate moves to the nearest free boundary between
// the extremes that keeps at least 2×clearance (minimum 1 mm) from every
// other hinge; ties pick the lower position. With no such boundary it keeps
// its nominal Y and is reported. The result is ascending and has the same
// length as ys.
func avoidHingeZoneYs(ys []float64, obstacles [][2]float64, clearanceMm float64) ([]float64, []hingeAvoidConflict) {
	out := append([]float64(nil), ys...)
	if len(out) == 0 || len(obstacles) == 0 {
		return out, nil
	}
	sort.Float64s(out)
	zones := mergeHingeAvoidZones(obstacles, math.Max(0, clearanceMm))
	if len(zones) == 0 {
		return out, nil
	}
	inside := func(y float64) bool {
		for _, z := range zones {
			if y > z[0]+hingeAvoidEpsilonMm && y < z[1]-hingeAvoidEpsilonMm {
				return true
			}
		}
		return false
	}
	separation := math.Max(2*math.Max(0, clearanceMm), 1)
	first, last := out[0], out[len(out)-1]

	// Every hinge that stays put — the extremes always, plus the free
	// intermediates — claims its position before any collision moves.
	final := make([]float64, len(out))
	colliding := []int{}
	var conflicts []hingeAvoidConflict
	for i, y := range out {
		final[i] = y
		if !inside(y) {
			continue
		}
		if i == 0 || i == len(out)-1 {
			conflicts = append(conflicts, hingeAvoidConflict{yMm: y})
			continue
		}
		colliding = append(colliding, i)
	}
	settled := func(skip int, c float64) bool {
		for j, y := range final {
			if j == skip {
				continue
			}
			if isColliding(colliding, j) {
				continue
			}
			if math.Abs(y-c) < separation-hingeAvoidEpsilonMm {
				return false
			}
		}
		return true
	}
	for _, i := range colliding {
		y := out[i]
		best, found := 0.0, false
		for _, z := range zones {
			for _, c := range [2]float64{z[0], z[1]} {
				if c < first-hingeAvoidEpsilonMm || c > last+hingeAvoidEpsilonMm || inside(c) {
					continue
				}
				if !settled(i, c) {
					continue
				}
				d := math.Abs(c - y)
				if !found || d < math.Abs(best-y)-hingeAvoidEpsilonMm ||
					(math.Abs(d-math.Abs(best-y)) <= hingeAvoidEpsilonMm && c < best) {
					best, found = c, true
				}
			}
		}
		if !found {
			conflicts = append(conflicts, hingeAvoidConflict{yMm: y})
			// The hinge stays where it is: it now occupies its nominal Y.
			colliding = removeIndex(colliding, i)
			continue
		}
		final[i] = best
		colliding = removeIndex(colliding, i)
	}
	sort.Float64s(final)
	sort.Slice(conflicts, func(a, b int) bool { return conflicts[a].yMm < conflicts[b].yMm })
	return final, conflicts
}

const hingeAvoidEpsilonMm = 1e-6

func isColliding(colliding []int, j int) bool {
	for _, c := range colliding {
		if c == j {
			return true
		}
	}
	return false
}

func removeIndex(list []int, value int) []int {
	out := list[:0:0]
	for _, v := range list {
		if v != value {
			out = append(out, v)
		}
	}
	return out
}

// mergeHingeAvoidZones widens each obstacle by the clearance and merges the
// overlapping (or touching) spans, ascending.
func mergeHingeAvoidZones(obstacles [][2]float64, clearanceMm float64) [][2]float64 {
	spans := make([][2]float64, 0, len(obstacles))
	for _, o := range obstacles {
		low, high := math.Min(o[0], o[1]), math.Max(o[0], o[1])
		spans = append(spans, [2]float64{low - clearanceMm, high + clearanceMm})
	}
	sort.Slice(spans, func(a, b int) bool { return spans[a][0] < spans[b][0] })
	merged := [][2]float64{}
	for _, s := range spans {
		if n := len(merged); n > 0 && s[0] <= merged[n-1][1]+hingeAvoidEpsilonMm {
			merged[n-1][1] = math.Max(merged[n-1][1], s[1])
			continue
		}
		merged = append(merged, s)
	}
	return merged
}

// LayoutHingeNotice (#1714) reports a hinge of a count-rule pattern that
// still sits on a shelf or interior drawer: an end hinge (end offsets always
// win) or an intermediate with no free gap. The position is kept; the
// notice is visible, never silent.
type LayoutHingeNotice struct {
	ComponentID string  `json:"componentId"`
	HingeYMm    float64 `json:"hingeYMm"`
	Message     string  `json:"message"`
}

// hingeAvoidObstacle reports whether a board blocks a hinge behind a door:
// a shelf (an interior horizontal board) or any non-door board of a
// drawer-family agregado (box, bottom, inner front). TS parity:
// hingeAvoidObstaclesForDoor reads the same two signals from the resolved
// parts (placement + pose, and the agregado's DrawerSystem marker).
func hingeAvoidObstacle(board *layoutBoard, sizeZ float64) bool {
	if board.hingePattern || board.placement == string(domain.PlacementPuerta) || board.openingStrip {
		return false
	}
	if board.drawerSystemMember {
		return true
	}
	return board.placement == string(domain.PlacementInterno) && math.Abs(sizeZ-board.thicknessMm) < 0.5
}

// applyHingeAvoidZonesToBoards (#1714) is the last pass of the board
// resolve: every door board carrying a count-rule pattern moves its
// intermediate hinges out of the obstacles behind it. It runs on FINAL
// poses (after the opening pass re-distributed the pattern over the trimmed
// door, #1721, and after authored translations), so every consumer of the
// boards — layout, machining, the BOM stack — reads the same positions.
func applyHingeAvoidZonesToBoards(boards []layoutBoard, clearanceMm float64) {
	type box struct{ min, max [3]float64 }
	boxes := make([]box, len(boards))
	for i := range boards {
		_, renderSize := boardAABBRender(&boards[i])
		// Workshop frame: X width, Y depth, Z height (render Y/Z swapped).
		size := [3]float64{renderSize[0], renderSize[2], renderSize[1]}
		min := [3]float64{boards[i].x, boards[i].y, boards[i].z}
		boxes[i] = box{min: min, max: [3]float64{min[0] + size[0], min[1] + size[1], min[2] + size[2]}}
	}
	for di := range boards {
		door := &boards[di]
		if !door.hingePattern || len(door.hardware) == 0 {
			continue
		}
		// Door-local Y runs along the board length; only a vertical door
		// maps it onto the furniture height.
		m := eulerXyzMatrix(door.rotX, door.rotY, door.rotZ)
		lengthAxisZ := m[5] // furniture Z component of the local length axis
		if math.Abs(math.Abs(lengthAxisZ)-1) > 1e-6 {
			continue
		}
		toLocal := func(z float64) float64 {
			if lengthAxisZ > 0 {
				return z - boxes[di].min[2]
			}
			return boxes[di].max[2] - z
		}
		var obstacles [][2]float64
		// A drawer is ONE obstacle: the vertical union of its assembly's
		// boards (bottom, back, sides, inner front) — the gap between its
		// bottom and its back is still the box.
		drawerSpan := map[string]*box{}
		var drawerOrder []string
		var spans []box
		for oi := range boards {
			if oi == di {
				continue
			}
			o := boxes[oi]
			if !hingeAvoidObstacle(&boards[oi], o.max[2]-o.min[2]) {
				continue
			}
			key := boards[oi].assemblyInstanceID
			if boards[oi].drawerSystemMember && key != "" {
				if span, ok := drawerSpan[key]; ok {
					for k := 0; k < 3; k++ {
						span.min[k] = math.Min(span.min[k], o.min[k])
						span.max[k] = math.Max(span.max[k], o.max[k])
					}
					continue
				}
				copied := o
				drawerSpan[key] = &copied
				drawerOrder = append(drawerOrder, key)
				continue
			}
			spans = append(spans, o)
		}
		for _, key := range drawerOrder {
			spans = append(spans, *drawerSpan[key])
		}
		for _, o := range spans {
			overlapX := math.Min(o.max[0], boxes[di].max[0]) - math.Max(o.min[0], boxes[di].min[0])
			if overlapX <= 0.5 {
				continue
			}
			low, high := toLocal(o.min[2]), toLocal(o.max[2])
			if high < low {
				low, high = high, low
			}
			if high <= 0 || low >= door.lengthMm {
				continue
			}
			obstacles = append(obstacles, [2]float64{low, high})
		}
		if len(obstacles) == 0 {
			continue
		}
		var ys []float64
		for _, hp := range door.hardware {
			if hp.CountRule == nil {
				continue
			}
			if !containsFloat(ys, hp.RelativePosition.YMm) {
				ys = append(ys, hp.RelativePosition.YMm)
			}
		}
		sort.Float64s(ys)
		final, conflicts := avoidHingeZoneYs(ys, obstacles, clearanceMm)
		moved := map[float64]float64{}
		for i, y := range ys {
			moved[y] = final[i]
		}
		for hi := range door.hardware {
			hp := &door.hardware[hi]
			if hp.CountRule == nil {
				continue
			}
			if y, ok := moved[hp.RelativePosition.YMm]; ok {
				hp.RelativePosition.YMm = y
			}
		}
		for _, c := range conflicts {
			// The message always measures from the door's BOTTOM edge in the
			// furniture, whichever way its length axis runs.
			fromBottom := c.yMm
			if lengthAxisZ < 0 {
				fromBottom = door.lengthMm - c.yMm
			}
			door.hingeNotices = append(door.hingeNotices, LayoutHingeNotice{
				ComponentID: door.id,
				HingeYMm:    c.yMm,
				Message:     hingeNoticeMessage(fromBottom, door.name),
			})
		}
	}
}

const hingeNoticeIssueCode = "HINGE_ON_OBSTACLE"

// hingeNoticeContractIssues (#1714) carries the layout's hinge notices to
// the authoring contract as non-blocking warnings — the SketchUp preflight
// review lists warning issues on a clear resolve, so the notice is visible
// in the host too, never only in the web preview.
func hingeNoticeContractIssues(notices []LayoutHingeNotice) []domain.ContractIssue {
	issues := []domain.ContractIssue{}
	for _, n := range notices {
		issues = append(issues, domain.ContractIssue{
			Code:        hingeNoticeIssueCode,
			Message:     n.Message,
			Severity:    domain.IssueSeverityWarning,
			EntityID:    n.ComponentID,
			Path:        "furniture.layout.hardware",
			Remediation: "Mové el entrepaño o el cajón interno, o ajustá la holgura de bisagras en Configuración › Construcción y uniones de fábrica.",
			Details:     map[string]any{"hingeYMm": n.HingeYMm},
		})
	}
	return issues
}

func containsFloat(list []float64, v float64) bool {
	for _, x := range list {
		if x == v {
			return true
		}
	}
	return false
}

// hingeNoticeMessage is the Spanish copy of a hinge notice. TS parity:
// hingeNoticeMessage in packages/domain/src/hingeAvoidZones.ts (same text,
// same rounding: half away from zero to one decimal).
func hingeNoticeMessage(fromBottomMm float64, doorName string) string {
	return fmt.Sprintf(
		"La bisagra a %s mm del borde inferior de la puerta «%s» cae sobre un entrepaño o cajón interno y no tiene hueco libre: se conserva su posición nominal.",
		formatHingeMm(fromBottomMm), strings.TrimSpace(doorName))
}

func formatHingeMm(v float64) string {
	rounded := math.Round(v*10) / 10
	return strconv.FormatFloat(rounded, 'f', -1, 64)
}
