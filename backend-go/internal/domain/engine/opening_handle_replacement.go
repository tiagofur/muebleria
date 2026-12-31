package engine

import (
	"fmt"
	"reflect"
	"sort"
	"strings"

	"github.com/tiagofur/muebles-backend/internal/domain"
)

// pricedGripOpening turns the gola a line is priced with into the same inputs
// the release resolves with (#1968), so both count the same pieces.
func pricedGripOpening(recipe *domain.GripSnapshotRecipe) (ReleaseUnitOpening, error) {
	if recipe == nil {
		return ReleaseUnitOpening{}, nil
	}
	fronts, err := ProjectGripFronts(recipe)
	if err != nil {
		return ReleaseUnitOpening{}, fmt.Errorf("el agarre no se puede resolver: %s", err.Message)
	}
	modifiers, err := ResolveProjectGripModifiers(recipe)
	if err != nil {
		return ReleaseUnitOpening{}, fmt.Errorf("los efectos declarados del agarre no pueden resolverse (%s)", err.Code)
	}
	return ReleaseUnitOpening{Fronts: fronts, Modifiers: modifiers, Members: ProjectGripRecipeMembers(recipe)}, nil
}

// isHandleRole is the role the layout prunes from a gripped front.
func isHandleRole(role string) bool {
	return strings.EqualFold(role, "JALADERA") || strings.EqualFold(role, "JALADERAS")
}

// golaReplacesHandles reports whether the furniture opens by gola: its fronts
// carry no handle, so none is bought (#1968).
func golaReplacesHandles(fronts []OpeningResolvedFront) bool {
	if len(fronts) == 0 || fronts[0].EdgeGrips == nil {
		return false
	}
	grips := fronts[0].EdgeGrips
	return grips.TopDiscountMm != nil || grips.BetweenDiscountMm != nil || grips.BottomGola
}

func withoutHandleLines(lines []domain.HardwareLine) []domain.HardwareLine {
	kept := make([]domain.HardwareLine, 0, len(lines))
	for _, line := range lines {
		if !isHandleRole(line.OptionRole) {
			kept = append(kept, line)
		}
	}
	return kept
}

func withoutHandlePlacements(instances []domain.ComponentInstance) []domain.ComponentInstance {
	out := append([]domain.ComponentInstance(nil), instances...)
	for i := range out {
		if out[i].Overrides == nil || len(out[i].Overrides.HardwarePlacements) == 0 {
			continue
		}
		overrides := *out[i].Overrides
		overrides.HardwarePlacements = nil
		for _, placement := range out[i].Overrides.HardwarePlacements {
			if !isHandleRole(placement.OptionRole) {
				overrides.HardwarePlacements = append(overrides.HardwarePlacements, placement)
			}
		}
		out[i].Overrides = &overrides
	}
	return out
}

// GripAddsBoards reports whether the gola is made of cut boards (the Italian
// strips): they are bought with the furniture and are not hardware lines.
func GripAddsBoards(recipe *domain.GripSnapshotRecipe) bool {
	if recipe == nil {
		return false
	}
	members := ProjectGripRecipeMembers(recipe)
	return members != nil && len(members.ComponentMembers)+len(members.BetweenComponentMembers) > 0
}

// SameGripPieces reports whether two golas cut and buy the same furniture:
// the same fronts, body changes and strips, whatever style they came from.
func SameGripPieces(a, b *domain.GripSnapshotRecipe) (bool, error) {
	if a == nil || b == nil {
		return a == b, nil
	}
	left, err := pricedGripOpening(a)
	if err != nil {
		return false, err
	}
	right, err := pricedGripOpening(b)
	if err != nil {
		return false, err
	}
	for _, opening := range []*ReleaseUnitOpening{&left, &right} {
		if opening.Members == nil {
			continue
		}
		members := *opening.Members
		members.ComponentMembers = sortedStrips(members.ComponentMembers)
		members.BetweenComponentMembers = sortedStrips(members.BetweenComponentMembers)
		opening.Members = &members
	}
	return reflect.DeepEqual(left, right), nil
}

func sortedStrips(strips []OpeningComponentMember) []OpeningComponentMember {
	sorted := append([]OpeningComponentMember(nil), strips...)
	sort.Slice(sorted, func(i, j int) bool { return sorted[i].Key < sorted[j].Key })
	return sorted
}
