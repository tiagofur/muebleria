package domain

// #1784 — lower and upper grip are chosen separately (ADR-0009 amendment 3).

import (
	"reflect"
	"strings"
	"testing"
	"time"
)

func TestGripStyleCoversOnlyItsZone(t *testing.T) {
	handle := GripStyleRecipe{Mode: GripModeHandle}
	cases := []struct {
		name    string
		zone    string
		recipes map[string]GripStyleRecipe
		wantErr string
	}{
		{"sin zona", "", map[string]GripStyleRecipe{"superior": handle}, "necesita su zona"},
		{"superior con gola", GripZoneUpper, map[string]GripStyleRecipe{"superior": {Mode: GripModeGola, TopProfileID: "p"}}, "no llevan la gola"},
		{"superior con gola de alacena", GripZoneUpper, map[string]GripStyleRecipe{"superior": {Mode: GripModeGola, BottomProfileID: "p"}}, ""},
		{"superior con gola sin perfil", GripZoneUpper, map[string]GripStyleRecipe{"superior": {Mode: GripModeGola}}, "necesita el perfil del piso"},
		{"inferior con gola de alacena", GripZoneLower, map[string]GripStyleRecipe{"inferior": {Mode: GripModeGola, TopProfileID: "p", BottomProfileID: "q"}, "alto": handle}, "no se usa en"},
		{"superior con muebles bajos", GripZoneUpper, map[string]GripStyleRecipe{"superior": handle, "inferior": handle}, "no lleva agarre de muebles bajos"},
		{"inferior sin los altos", GripZoneLower, map[string]GripStyleRecipe{"inferior": handle}, "falta el agarre de muebles altos"},
		{"inferior válido", GripZoneLower, map[string]GripStyleRecipe{"inferior": handle, "alto": handle}, ""},
		{"superior válido", GripZoneUpper, map[string]GripStyleRecipe{"superior": {Mode: GripModeBottomOverhang, OverhangMm: floatPtr(20)}}, ""},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			err := ValidateGripStyleShape(GripStyle{Name: "x", Zone: tc.zone, Offered: true, ByFurnitureType: tc.recipes})
			if tc.wantErr == "" {
				if err != nil {
					t.Fatalf("valid style rejected: %v", err)
				}
				return
			}
			if err == nil || !strings.Contains(err.Error(), tc.wantErr) {
				t.Fatalf("error = %v, want %q", err, tc.wantErr)
			}
		})
	}
}

// The upper style freezes its floor profile and nothing else (§17).
func TestFreezeWallCabinetGola(t *testing.T) {
	reduction := 20
	profile := OpeningProfile{
		ID: "p", Code: "ALACENA", Name: "Gola de alacena", Active: true, Material: GolaMaterialAluminum,
		CrossSectionShape: "L", Positions: []string{GolaPositionBottom},
		ProfileHeightMm: floatPtr(38), ProfileDepthMm: floatPtr(22),
		BodyModifiers: []OpeningBodyModifier{{Role: "horizontal", Effect: "depth_reduction", DepthReductionMm: &reduction}},
		BOMMembers:    map[string]OpeningBOMMember{},
	}
	NormalizeOpeningProfileWrite(&profile, nil)
	if err := ValidateOpeningProfile(profile); err != nil {
		t.Fatalf("valid profile rejected: %v", err)
	}
	if usage := profile.UsageAt(GolaPositionBottom); !usage.Usable {
		t.Fatalf("no front discount is needed: %+v", usage)
	}
	style := GripStyle{ID: "u", Name: "Gola", Zone: GripZoneUpper, Offered: true,
		ByFurnitureType: map[string]GripStyleRecipe{"superior": {Mode: GripModeGola, BottomProfileID: "p"}}}
	snapshot, err := FreezeGripSnapshot(style, func(string) (*OpeningProfile, error) { return &profile, nil }, time.Now())
	if err != nil {
		t.Fatalf("freeze: %v", err)
	}
	recipe := snapshot.Recipes["superior"]
	if recipe.BottomProfile == nil || recipe.BottomProfile.Code != "ALACENA" || recipe.TopProfile != nil {
		t.Fatalf("recipe = %+v", recipe)
	}

	notch := 30.0
	profile.BodyModifiers = append(profile.BodyModifiers, OpeningBodyModifier{Role: "lateral", NotchHeightMm: &notch, NotchDepthMm: &notch, NotchAt: "top_front"})
	NormalizeOpeningProfileWrite(&profile, nil)
	if err := ValidateOpeningProfile(profile); err == nil || !strings.Contains(err.Error(), "sólo recorta el piso") {
		t.Fatalf("a notch must be refused, got %v", err)
	}
}

func TestComposeGripSnapshotChangesOnlyTheAppliedZone(t *testing.T) {
	freeze := func(style GripStyle) *GripSnapshot {
		t.Helper()
		snapshot, err := FreezeGripSnapshot(style, nil, time.Now())
		if err != nil {
			t.Fatalf("freeze: %v", err)
		}
		return snapshot
	}
	lower := freeze(GripStyle{ID: "l", Name: "Jaladera", Zone: GripZoneLower, Offered: true,
		ByFurnitureType: map[string]GripStyleRecipe{"inferior": {Mode: GripModeHandle}, "alto": {Mode: GripModeHandle}}})
	upper := freeze(GripStyle{ID: "u", Name: "Puerta rebasada", Zone: GripZoneUpper, Offered: true,
		ByFurnitureType: map[string]GripStyleRecipe{"superior": {Mode: GripModeBottomOverhang, OverhangMm: floatPtr(20)}}})

	// A project without a copy: the other zone behaves as no grip.
	onlyUpper := ComposeGripSnapshot(nil, upper, GripZoneUpper)
	if onlyUpper.Recipes["inferior"].Mode != GripModeHandle || onlyUpper.Recipes["alto"].Mode != GripModeHandle || onlyUpper.StyleID != "" {
		t.Fatalf("the unchosen zone must stay without style: %+v", onlyUpper)
	}

	both := ComposeGripSnapshot(ComposeGripSnapshot(nil, lower, GripZoneLower), upper, GripZoneUpper)
	if both.StyleID != "l" || both.UpperStyleID != "u" || both.Recipes["superior"].Mode != GripModeBottomOverhang {
		t.Fatalf("composed copy drifted: %+v", both)
	}

	// Re-applying the lower zone leaves the wall cabinets and the source copy alone.
	before := both.Recipes["superior"]
	again := ComposeGripSnapshot(both, lower, GripZoneLower)
	if again.UpperStyleID != "u" || !reflect.DeepEqual(again.Recipes["superior"], before) {
		t.Fatalf("the upper zone moved: %+v", again)
	}
	again.Recipes["superior"] = GripSnapshotRecipe{Mode: GripModeHandle}
	if both.Recipes["superior"].Mode != GripModeBottomOverhang {
		t.Fatal("composing must not mutate the base copy")
	}
}

// The seeded upper overhang is not a workshop opening decision.
func TestSeededUpperOverhangDoesNotDecideOpeningCapabilities(t *testing.T) {
	styles := []GripStyle{
		{Zone: GripZoneLower, Offered: true, IsDefault: true, ByFurnitureType: map[string]GripStyleRecipe{
			"inferior": {Mode: GripModeHandle}, "alto": {Mode: GripModeHandle},
		}},
		{Zone: GripZoneUpper, Offered: true, IsDefault: true, ByFurnitureType: map[string]GripStyleRecipe{
			"superior": {Mode: GripModeBottomOverhang},
		}},
	}
	if caps := OpeningCapabilitiesFromGripStyles(styles, nil); caps != nil {
		t.Fatalf("expected no opening decision, got %+v", caps.Grips)
	}
}
