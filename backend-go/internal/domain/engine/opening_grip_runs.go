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
	RunID      string   `json:"runId"`
	Boundary   string   `json:"boundary"`
	MemberIDs  []string `json:"memberIds"`
	LengthMm   int      `json:"lengthMm"`
	ProfileKey string   `json:"-"`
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
	Bars        int      `json:"bars"`
	BarLengthMm int      `json:"barLengthMm,omitempty"`
	Supports    int      `json:"supports"`
	EndCaps     int      `json:"endCaps"`
	Issues      []string `json:"issues,omitempty"`
}

// GripRunLineID names a run line: never the per-furniture "top|<key>".
func GripRunLineID(memberKey string) string {
	return "run|" + GripRunBoundaryTop + "|" + memberKey
}

// ResolveGripRunBOM resolves a run's lines from the frozen top profile with
// the same member rules as the per-furniture BOM, over the run length and
// with both ends exposed (no corner pieces in this slice). The profile line
// buys whole bars when the profile declares its bar length.
func ResolveGripRunBOM(lengthMm int, profile *ProjectGripBOMProfile) (GripRunBOM, *OpeningResolutionError) {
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
	const exposedEnds = 2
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
	return result, nil
}
