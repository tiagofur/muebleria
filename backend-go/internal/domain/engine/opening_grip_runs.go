package engine

// Gola runs across furniture (#1584, ADR-0009 Amendment 2, §15 of
// docs/architecture/opening-front-system.md). Adjacent furniture that mount
// the SAME frozen top profile form one run: the profile passes over their
// shared sides, so the run buys whole bars, its supports and two end caps
// once — instead of every furniture quoting its own top profile.
//
// Pure and deterministic. The tolerances are server constants pinned by the
// Go+TS parity fixture contracts/fixtures/gripRuns.contract.json; changing
// one is a contract change (owner-accepted values, 2026-11-29).

import (
	"fmt"
	"math"
	"sort"
	"strings"
)

const (
	// GripRunGapMinMm / GripRunGapMaxMm bound the gap between A's right face
	// and B's left face along the run (−1 covers modelling overlap).
	GripRunGapMinMm = -1.0
	GripRunGapMaxMm = 3.0
	// GripRunFrontToleranceMm: the front planes along the front normal.
	GripRunFrontToleranceMm = 2.0
	// GripRunTopToleranceMm: the world Z of the top boundary.
	GripRunTopToleranceMm = 2.0
	// GripRunRotationToleranceDeg: upright and parallel.
	GripRunRotationToleranceDeg = 0.5

	// GripRunBreakLeft / GripRunBreakRight are the design item's
	// gripRunBreaks values (§15.4).
	GripRunBreakLeft  = "left"
	GripRunBreakRight = "right"

	// GripRunBoundaryTop is the only boundary that runs (owner, 2026-11-29).
	GripRunBoundaryTop = "top"

	// GripRunIssueBarLengthMissing: the profile does not declare its bar
	// length — the run quotes the exact length in meters (non-blocking).
	GripRunIssueBarLengthMissing = "GRIP_RUN_BAR_LENGTH_MISSING"

	// #1584 slice 2 (§15.5) — corner pieces between two chains.
	// GripCornerToleranceMm: the top-front corner points in plan.
	GripCornerToleranceMm = 3.0
	// GripCornerAngleToleranceDeg: the run directions at 90°.
	GripCornerAngleToleranceDeg = 0.5
	// GripCornerInternal / GripCornerExternal are the corner kinds: internal
	// when the fronts face each other (a concave kitchen corner).
	GripCornerInternal = "internal"
	GripCornerExternal = "external"
	// GripRunIssueCornerPieceMissing: a corner whose profile does not declare
	// the corner role — no piece is quoted (non-blocking).
	GripRunIssueCornerPieceMissing = "GRIP_CORNER_PIECE_MISSING"

	gripRunEpsilon = 1e-6
)

// GripRunCandidate is one design item that mounts a top gola, in the
// furniture frame of §13 (X width, Y depth with the front at +Y, Z up,
// origin at the minimum corner). ProfileKey is the frozen top profile's
// identity (id, version and parts); an empty key never joins a run.
type GripRunCandidate struct {
	FurnitureInstanceID  string     `json:"furnitureInstanceId"`
	RoomID               string     `json:"roomId,omitempty"`
	TranslationMm        [3]float64 `json:"translationMm"`
	RotationDeg          [3]float64 `json:"rotationDeg"`
	WidthMm              float64    `json:"widthMm"`
	DepthMm              float64    `json:"depthMm"`
	HeightMm             float64    `json:"heightMm"`
	SidePanelThicknessMm float64    `json:"sidePanelThicknessMm"`
	ProfileKey           string     `json:"profileKey"`
	Breaks               []string   `json:"breaks,omitempty"`
}

// GripRun is a maximal chain of two or more neighbours, ordered along the
// run direction. A furniture with no neighbour is a single and is never
// reported here: it keeps its per-furniture lines byte-identical.
type GripRun struct {
	RunID     string   `json:"runId"`
	Boundary  string   `json:"boundary"`
	MemberIDs []string `json:"memberIds"`
	LengthMm  int      `json:"lengthMm"`
	// FirstEndCorner / LastEndCorner (§15.5): the corner kind met at the
	// run's first / last end ("" = exposed end). The corner piece is bought
	// by the run whose LAST end meets it.
	FirstEndCorner string `json:"firstEndCorner,omitempty"`
	LastEndCorner  string `json:"lastEndCorner,omitempty"`
	ProfileKey     string `json:"-"`
}

// GripRunID is the deterministic run identity: the boundary and the sorted
// member furniture-instance ids — never names or positions.
func GripRunID(boundary string, memberIDs []string) string {
	sorted := append([]string(nil), memberIDs...)
	sort.Strings(sorted)
	return "gola-run:" + boundary + ":" + strings.Join(sorted, "+")
}

// DetectGripRuns returns the runs of the candidates, sorted by run id.
// Each candidate belongs to at most one run.
func DetectGripRuns(candidates []GripRunCandidate) []GripRun {
	n := len(candidates)
	if n < 2 {
		return nil
	}
	bestNext := make([]int, n)
	bestPrev := make([]int, n)
	nextGap := make([]float64, n)
	prevGap := make([]float64, n)
	for i := range bestNext {
		bestNext[i], bestPrev[i] = -1, -1
	}
	better := func(current int, currentGap float64, candidate int, gap float64) bool {
		if current < 0 {
			return true
		}
		if math.Abs(gap-currentGap) > gripRunEpsilon {
			return math.Abs(gap) < math.Abs(currentGap)
		}
		return candidates[candidate].FurnitureInstanceID < candidates[current].FurnitureInstanceID
	}
	for a := 0; a < n; a++ {
		for b := 0; b < n; b++ {
			if a == b {
				continue
			}
			gap, ok := gripRunNeighbours(candidates[a], candidates[b])
			if !ok {
				continue
			}
			if better(bestNext[a], nextGap[a], b, gap) {
				bestNext[a], nextGap[a] = b, gap
			}
			if better(bestPrev[b], prevGap[b], a, gap) {
				bestPrev[b], prevGap[b] = a, gap
			}
		}
	}
	// Only mutual best neighbours chain: an ambiguous layout never joins a
	// furniture to two runs.
	next := make([]int, n)
	hasPrev := make([]bool, n)
	for a := 0; a < n; a++ {
		next[a] = -1
		if b := bestNext[a]; b >= 0 && bestPrev[b] == a {
			next[a] = b
			hasPrev[b] = true
		}
	}
	runs := []GripRun{}
	for start := 0; start < n; start++ {
		if hasPrev[start] || next[start] < 0 {
			continue
		}
		chain := []int{start}
		for cur := next[start]; cur >= 0 && len(chain) <= n; cur = next[cur] {
			chain = append(chain, cur)
		}
		first, last := candidates[chain[0]], candidates[chain[len(chain)-1]]
		u := gripRunDirection(first)
		span := dot2(last.TranslationMm, u) + last.WidthMm - dot2(first.TranslationMm, u)
		length := span - first.SidePanelThicknessMm - last.SidePanelThicknessMm
		ids := make([]string, len(chain))
		for i, idx := range chain {
			ids[i] = candidates[idx].FurnitureInstanceID
		}
		runs = append(runs, GripRun{
			RunID:      GripRunID(GripRunBoundaryTop, ids),
			Boundary:   GripRunBoundaryTop,
			MemberIDs:  ids,
			LengthMm:   int(math.Round(length)),
			ProfileKey: first.ProfileKey,
		})
	}
	sort.Slice(runs, func(i, j int) bool { return runs[i].RunID < runs[j].RunID })
	return runs
}

// gripRunNeighbours reports whether B follows A in a run (§15.2) and the gap
// between A's right face and B's left face along A's run direction.
func gripRunNeighbours(a, b GripRunCandidate) (float64, bool) {
	if a.ProfileKey == "" || a.ProfileKey != b.ProfileKey || a.RoomID != b.RoomID {
		return 0, false
	}
	if a.WidthMm <= 0 || b.WidthMm <= 0 || a.DepthMm <= 0 || b.DepthMm <= 0 || a.HeightMm <= 0 || b.HeightMm <= 0 {
		return 0, false
	}
	for _, c := range []GripRunCandidate{a, b} {
		if math.Abs(normalizeDeg(c.RotationDeg[0])) > GripRunRotationToleranceDeg+gripRunEpsilon ||
			math.Abs(normalizeDeg(c.RotationDeg[1])) > GripRunRotationToleranceDeg+gripRunEpsilon {
			return 0, false
		}
	}
	if math.Abs(normalizeDeg(a.RotationDeg[2]-b.RotationDeg[2])) > GripRunRotationToleranceDeg+gripRunEpsilon {
		return 0, false
	}
	if hasGripRunBreak(a, GripRunBreakRight) || hasGripRunBreak(b, GripRunBreakLeft) {
		return 0, false
	}
	u := gripRunDirection(a)
	normal := [2]float64{-u[1], u[0]}
	gap := dot2(b.TranslationMm, u) - (dot2(a.TranslationMm, u) + a.WidthMm)
	if gap < GripRunGapMinMm-gripRunEpsilon || gap > GripRunGapMaxMm+gripRunEpsilon {
		return 0, false
	}
	frontA := dot2(a.TranslationMm, normal) + a.DepthMm
	frontB := dot2(b.TranslationMm, normal) + b.DepthMm
	if math.Abs(frontA-frontB) > GripRunFrontToleranceMm+gripRunEpsilon {
		return 0, false
	}
	topA := a.TranslationMm[2] + a.HeightMm
	topB := b.TranslationMm[2] + b.HeightMm
	if math.Abs(topA-topB) > GripRunTopToleranceMm+gripRunEpsilon {
		return 0, false
	}
	return gap, true
}

func hasGripRunBreak(c GripRunCandidate, side string) bool {
	for _, b := range c.Breaks {
		if b == side {
			return true
		}
	}
	return false
}

// gripRunDirection is u = R·x̂ in plan for an upright furniture.
func gripRunDirection(c GripRunCandidate) [2]float64 {
	rad := c.RotationDeg[2] * math.Pi / 180
	return [2]float64{math.Cos(rad), math.Sin(rad)}
}

func dot2(t [3]float64, v [2]float64) float64 {
	return t[0]*v[0] + t[1]*v[1]
}

// normalizeDeg maps an angle onto (−180, 180].
func normalizeDeg(deg float64) float64 {
	r := math.Mod(deg, 360)
	if r > 180 {
		r -= 360
	} else if r <= -180 {
		r += 360
	}
	return r
}

// GripRunBOM is the resolved purchase of one run (§15.3).
type GripRunBOM struct {
	Lines []OpeningResolvedBOMLine `json:"lines"`
	// Bars is the whole bars bought; 0 when the bar length is undeclared.
	Bars        int `json:"bars"`
	BarLengthMm int `json:"barLengthMm,omitempty"`
	Supports    int `json:"supports"`
	EndCaps     int `json:"endCaps"`
	// CornerPieces is the corner piece bought at the run's last end (0 or 1).
	CornerPieces int      `json:"cornerPieces,omitempty"`
	Issues       []string `json:"issues,omitempty"`
}

// GripRunLineID names a run line: never the per-furniture "top|<key>".
func GripRunLineID(memberKey string) string {
	return "run|" + GripRunBoundaryTop + "|" + memberKey
}

// GripRunEnds is what a run's two ends meet (§15.5): a corner kind, or ""
// for an exposed end.
type GripRunEnds struct {
	FirstCorner string
	LastCorner  string
	// Single: a one-member run (a single that meets a corner). It keeps the
	// per-furniture meter quantity — a single is never rounded to bars
	// (§15.6); only its corner end and corner piece change.
	Single bool
}

// ResolveGripRunBOM resolves a run's lines from the frozen top profile with
// the same member rules as the per-furniture BOM, over the run length. An
// end that meets a corner takes no end cap; the corner at the LAST end adds
// one corner piece of its kind (slice 2). The profile line buys whole bars
// when the profile declares its bar length.
func ResolveGripRunBOM(lengthMm int, profile *ProjectGripBOMProfile, ends GripRunEnds) (GripRunBOM, *OpeningResolutionError) {
	result := GripRunBOM{Lines: []OpeningResolvedBOMLine{}}
	if lengthMm <= 0 {
		return result, openingFail(OpeningErrBOMInvalid, "la corrida de gola debe tener un largo mayor a 0")
	}
	if profile == nil || len(profile.BOMMembers) == 0 {
		return result, nil
	}
	if profile.Version <= 0 {
		return result, openingFail(OpeningErrBOMInvalid,
			fmt.Sprintf("el perfil %s no tiene revisión referenciable", profile.ProfileID))
	}
	unknownKeys := []string{}
	for key, member := range profile.BOMMembers {
		if openingBOMMemberKeyKnown(key) || member.ComponentID != "" {
			continue
		}
		unknownKeys = append(unknownKeys, key)
	}
	sort.Strings(unknownKeys)
	if len(unknownKeys) > 0 {
		return result, openingFail(OpeningErrBOMInvalid,
			fmt.Sprintf("el perfil %s declara claves de BOM desconocidas %v", profile.ProfileID, unknownKeys))
	}
	exposedEnds := 0
	for _, corner := range []string{ends.FirstCorner, ends.LastCorner} {
		switch corner {
		case "":
			exposedEnds++
		case GripCornerInternal, GripCornerExternal:
		default:
			return result, openingFail(OpeningErrBOMInvalid, fmt.Sprintf("esquina de gola desconocida %q", corner))
		}
	}
	data := OpeningProfileBOMData{ProfileID: profile.ProfileID, Version: profile.Version, BOMMembers: profile.BOMMembers}
	for _, key := range openingBOMMemberKeys {
		member, declared := profile.BOMMembers[key]
		if !declared {
			continue
		}
		line, resErr := resolveOpeningBOMLine(data, key, member, GripRunBoundaryTop, lengthMm, exposedEnds)
		if resErr != nil {
			return GripRunBOM{Lines: []OpeningResolvedBOMLine{}}, resErr
		}
		line.LineID = GripRunLineID(key)
		switch key {
		case OpeningBOMMemberProfile:
			if ends.Single {
				break
			}
			if member.BarLengthMm != nil && *member.BarLengthMm > 0 {
				bar := *member.BarLengthMm
				result.Bars = int(math.Ceil(float64(lengthMm) / float64(bar)))
				result.BarLengthMm = bar
				line.Quantity = float64(result.Bars*bar) / 1000
			} else {
				result.Issues = append(result.Issues, GripRunIssueBarLengthMissing)
			}
		case OpeningBOMMemberSupports:
			result.Supports = int(line.Quantity)
		case OpeningBOMMemberEndCaps:
			result.EndCaps = int(line.Quantity)
		}
		result.Lines = append(result.Lines, line)
	}
	if ends.LastCorner != "" {
		key := OpeningBOMMemberCornerInternal
		if ends.LastCorner == GripCornerExternal {
			key = OpeningBOMMemberCornerExternal
		}
		member, declared := profile.BOMMembers[key]
		if !declared {
			result.Issues = append(result.Issues, GripRunIssueCornerPieceMissing)
			return result, nil
		}
		line, resErr := resolveOpeningCornerLine(data, key, member)
		if resErr != nil {
			return GripRunBOM{Lines: []OpeningResolvedBOMLine{}}, resErr
		}
		result.CornerPieces = int(line.Quantity)
		result.Lines = append(result.Lines, line)
	}
	return result, nil
}

// resolveOpeningCornerLine is the corner piece of a run (§15.5): one piece
// of the profile's cornerInternal / cornerExternal role, rule per_corner.
func resolveOpeningCornerLine(profile OpeningProfileBOMData, key string, member OpeningContractBOMMember) (OpeningResolvedBOMLine, *OpeningResolutionError) {
	if member.HardwareID == "" {
		return OpeningResolvedBOMLine{}, openingFail(OpeningErrBOMInvalid,
			fmt.Sprintf("el miembro %s del perfil %s no declara SKU", key, profile.ProfileID))
	}
	if member.Rule != OpeningBOMRulePerCorner {
		return OpeningResolvedBOMLine{}, openingFail(OpeningErrBOMInvalid,
			fmt.Sprintf("la esquina del perfil %s declara la regla desconocida %q", profile.ProfileID, member.Rule))
	}
	if member.Unit != "" && member.Unit != OpeningBOMUnitPiece {
		return OpeningResolvedBOMLine{}, openingFail(OpeningErrBOMInvalid,
			fmt.Sprintf("la esquina del perfil %s no puede presentarse en %q", profile.ProfileID, member.Unit))
	}
	return OpeningResolvedBOMLine{
		LineID:         GripRunLineID(key),
		MemberKey:      key,
		HardwareID:     member.HardwareID,
		ProfileID:      profile.ProfileID,
		ProfileVersion: profile.Version,
		Boundary:       GripRunBoundaryTop,
		Rule:           member.Rule,
		Quantity:       1,
		Unit:           OpeningBOMUnitPiece,
	}, nil
}

// GripCorner is one corner between two chains (§15.5): the LAST end of the
// chain whose last member is LastMemberID meets the FIRST end of the chain
// whose first member is FirstMemberID.
type GripCorner struct {
	CornerID      string `json:"cornerId"`
	Kind          string `json:"kind"`
	LastMemberID  string `json:"lastMemberId"`
	FirstMemberID string `json:"firstMemberId"`
}

// GripCornerID is the deterministic corner identity: the boundary and the
// two members whose ends meet, in corner order — never names or positions.
func GripCornerID(boundary, lastMemberID, firstMemberID string) string {
	return "gola-corner:" + boundary + ":" + lastMemberID + ">" + firstMemberID
}

// gripChain is a run or a single seen from its two ends.
type gripChain struct {
	first, last GripRunCandidate
	runIndex    int // -1 = single
	u, n        [2]float64
	firstPt     [2]float64
	lastPt      [2]float64
	topMm       float64
}

// DetectGripCorners finds the corners between the candidates' chains (the
// runs and the singles) and returns the runs with their corner ends. A
// single that meets a corner is promoted to a one-member run: it has a
// neighbour now, and the end it meets takes no cap. Runs come back sorted
// by run id; corners by corner id. Each chain end meets at most one corner
// (mutual best, like the run neighbours).
func DetectGripCorners(candidates []GripRunCandidate, runs []GripRun) ([]GripRun, []GripCorner) {
	byID := make(map[string]GripRunCandidate, len(candidates))
	for _, c := range candidates {
		byID[c.FurnitureInstanceID] = c
	}
	out := make([]GripRun, len(runs))
	copy(out, runs)
	inRun := map[string]bool{}
	chains := []gripChain{}
	for i, run := range out {
		for _, id := range run.MemberIDs {
			inRun[id] = true
		}
		first, okF := byID[run.MemberIDs[0]]
		last, okL := byID[run.MemberIDs[len(run.MemberIDs)-1]]
		if !okF || !okL {
			continue
		}
		chains = append(chains, newGripChain(first, last, i))
	}
	for _, c := range candidates {
		if !inRun[c.FurnitureInstanceID] && gripCornerCandidate(c) {
			chains = append(chains, newGripChain(c, c, -1))
		}
	}
	n := len(chains)
	if n < 2 {
		return out, nil
	}
	bestFirst := make([]int, n) // for a chain's LAST end: the chain whose first end it meets
	bestLast := make([]int, n)  // for a chain's FIRST end: the chain whose last end it meets
	firstDist := make([]float64, n)
	lastDist := make([]float64, n)
	for i := range bestFirst {
		bestFirst[i], bestLast[i] = -1, -1
	}
	better := func(current int, currentDist float64, candidate int, dist float64) bool {
		if current < 0 {
			return true
		}
		if math.Abs(dist-currentDist) > gripRunEpsilon {
			return dist < currentDist
		}
		return chains[candidate].first.FurnitureInstanceID < chains[current].first.FurnitureInstanceID
	}
	for a := 0; a < n; a++ {
		for b := 0; b < n; b++ {
			if a == b {
				continue
			}
			dist, ok := gripCornerMeets(chains[a], chains[b])
			if !ok {
				continue
			}
			if better(bestFirst[a], firstDist[a], b, dist) {
				bestFirst[a], firstDist[a] = b, dist
			}
			if better(bestLast[b], lastDist[b], a, dist) {
				bestLast[b], lastDist[b] = a, dist
			}
		}
	}
	corners := []GripCorner{}
	promoted := map[int]int{} // chain index → index in out
	runIndex := func(chain int) int {
		if chains[chain].runIndex >= 0 {
			return chains[chain].runIndex
		}
		if idx, ok := promoted[chain]; ok {
			return idx
		}
		c := chains[chain].first
		ids := []string{c.FurnitureInstanceID}
		out = append(out, GripRun{
			RunID:      GripRunID(GripRunBoundaryTop, ids),
			Boundary:   GripRunBoundaryTop,
			MemberIDs:  ids,
			LengthMm:   int(math.Round(c.WidthMm - 2*c.SidePanelThicknessMm)),
			ProfileKey: c.ProfileKey,
		})
		promoted[chain] = len(out) - 1
		return len(out) - 1
	}
	for a := 0; a < n; a++ {
		b := bestFirst[a]
		if b < 0 || bestLast[b] != a {
			continue
		}
		kind := GripCornerExternal
		if chains[a].n[0]*chains[b].u[0]+chains[a].n[1]*chains[b].u[1] > 0 {
			kind = GripCornerInternal
		}
		ra, rb := runIndex(a), runIndex(b)
		out[ra].LastEndCorner = kind
		out[rb].FirstEndCorner = kind
		lastID, firstID := chains[a].last.FurnitureInstanceID, chains[b].first.FurnitureInstanceID
		corners = append(corners, GripCorner{
			CornerID:      GripCornerID(GripRunBoundaryTop, lastID, firstID),
			Kind:          kind,
			LastMemberID:  lastID,
			FirstMemberID: firstID,
		})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].RunID < out[j].RunID })
	sort.Slice(corners, func(i, j int) bool { return corners[i].CornerID < corners[j].CornerID })
	return out, corners
}

// gripCornerCandidate: a single can meet a corner only when it could join a
// run at all (a profile key, a box and a positive run length).
func gripCornerCandidate(c GripRunCandidate) bool {
	return c.ProfileKey != "" && c.WidthMm > 0 && c.DepthMm > 0 && c.HeightMm > 0 &&
		c.WidthMm-2*c.SidePanelThicknessMm > 0 && gripRunUpright(c)
}

func gripRunUpright(c GripRunCandidate) bool {
	return math.Abs(normalizeDeg(c.RotationDeg[0])) <= GripRunRotationToleranceDeg+gripRunEpsilon &&
		math.Abs(normalizeDeg(c.RotationDeg[1])) <= GripRunRotationToleranceDeg+gripRunEpsilon
}

func newGripChain(first, last GripRunCandidate, runIndex int) gripChain {
	u := gripRunDirection(first)
	n := [2]float64{-u[1], u[0]}
	return gripChain{
		first: first, last: last, runIndex: runIndex, u: u, n: n,
		// The top-front corner point of each end, in plan: (0, D) and (W, D)
		// in the end member's frame.
		firstPt: [2]float64{first.TranslationMm[0] + n[0]*first.DepthMm, first.TranslationMm[1] + n[1]*first.DepthMm},
		lastPt: [2]float64{
			last.TranslationMm[0] + u[0]*last.WidthMm + n[0]*last.DepthMm,
			last.TranslationMm[1] + u[1]*last.WidthMm + n[1]*last.DepthMm,
		},
		topMm: first.TranslationMm[2] + first.HeightMm,
	}
}

// gripCornerMeets reports whether A's last end meets B's first end at a
// corner (§15.5) and the plan distance between their corner points.
func gripCornerMeets(a, b gripChain) (float64, bool) {
	if a.last.ProfileKey == "" || a.last.ProfileKey != b.first.ProfileKey || a.last.RoomID != b.first.RoomID {
		return 0, false
	}
	if hasGripRunBreak(a.last, GripRunBreakRight) || hasGripRunBreak(b.first, GripRunBreakLeft) {
		return 0, false
	}
	if math.Abs(a.topMm-b.topMm) > GripRunTopToleranceMm+gripRunEpsilon {
		return 0, false
	}
	turn := math.Abs(normalizeDeg(b.first.RotationDeg[2] - a.last.RotationDeg[2]))
	if math.Abs(turn-90) > GripCornerAngleToleranceDeg+gripRunEpsilon {
		return 0, false
	}
	dist := math.Hypot(a.lastPt[0]-b.firstPt[0], a.lastPt[1]-b.firstPt[1])
	if dist > GripCornerToleranceMm+gripRunEpsilon {
		return 0, false
	}
	return dist, true
}
