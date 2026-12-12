package domain

import (
	"errors"
	"testing"
)

func TestWithCustomOverhang_1585(t *testing.T) {
	twenty := 20.0
	base := &GripSnapshot{
		StyleID: "s1", StyleName: "Rebase",
		Recipes: map[string]GripSnapshotRecipe{
			"superior": {Mode: GripModeBottomOverhang, OverhangMm: &twenty},
			"inferior": {Mode: GripModeHandle},
		},
	}
	got, err := WithCustomOverhang(base, "superior", 25)
	if err != nil {
		t.Fatalf("custom overhang: %v", err)
	}
	if r := got.Recipes["superior"]; *r.OverhangMm != 25 || !r.OverhangCustom || r.Mode != GripModeBottomOverhang {
		t.Fatalf("recipe = %+v", r)
	}
	if err := ValidateGripSnapshotShape(got); err != nil {
		t.Fatalf("the own value must be a valid snapshot: %v", err)
	}
	if r := base.Recipes["superior"]; *r.OverhangMm != 20 || r.OverhangCustom {
		t.Fatalf("the base snapshot was mutated: %+v", r)
	}

	for _, bad := range []float64{0, -1, 22.5} {
		assertGripCode(t, err2(WithCustomOverhang(base, "superior", bad)), "GRIP_OVERHANG_INVALID")
	}
	assertGripCode(t, err2(WithCustomOverhang(base, "inferior", 25)), "GRIP_OVERHANG_MODE_MISMATCH")
	assertGripCode(t, err2(WithCustomOverhang(base, "alto", 25)), "GRIP_TYPE_UNCOVERED")
	assertGripCode(t, err2(WithCustomOverhang(nil, "superior", 25)), "GRIP_STYLE_NONE")

	// The provenance flag only exists on a rebase.
	bad := &GripSnapshot{Recipes: map[string]GripSnapshotRecipe{"inferior": {Mode: GripModeHandle, OverhangCustom: true}}}
	assertGripCode(t, ValidateGripSnapshotShape(bad), "GRIP_RECIPE_CONFLICT")
}

func err2(_ *GripSnapshot, err error) error { return err }

func assertGripCode(t *testing.T, err error, code string) {
	t.Helper()
	var invalid *GripSnapshotValidationError
	if !errors.As(err, &invalid) || invalid.Code != code {
		t.Fatalf("want %s, got %v", code, err)
	}
}
