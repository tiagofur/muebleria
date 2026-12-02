package domain

import (
	"encoding/json"
	"strings"
	"testing"
	"time"
)

// #1675 PS-12 — a utility element positioned on a plan wall (Proyectar or
// SketchUp): validated on upsert and in the shape check; surveys stored
// before the placement existed keep every field (no data loss).

func utilitySurvey() *SiteSurvey {
	return &SiteSurvey{ID: "svy-1", ProjectID: "p1", Revision: 1, Spaces: []SurveySpace{}}
}

func validPlacement() *SurveyUtilityPlacement {
	return &SurveyUtilityPlacement{UtilityKind: "water_cold", WallSource: "proyectar", PlanSpaceID: "space-cocina",
		PlanWallID: "wall-a", OffsetMm: 1200, MountHeightMm: 450}
}

func TestUpsertSurveySpaceKeepsAValidUtilityPlacement(t *testing.T) {
	next, err := UpsertSurveySpace(utilitySurvey(), SurveySpaceInput{Name: "Cocina", Elements: []SurveyElementInput{
		{Kind: SurveyElementUtility, Label: "Agua fría tarja", Placement: validPlacement()},
	}})
	if err != nil {
		t.Fatal(err)
	}
	got := next.Spaces[0].Elements[0].Placement
	if got == nil || *got != *validPlacement() {
		t.Fatalf("placement = %+v", got)
	}
	if err := ValidateSiteSurveyShape(next); err != nil {
		t.Fatalf("a placed utility must pass the shape check: %v", err)
	}
}

func TestUpsertSurveySpaceRejectsBadUtilityPlacements(t *testing.T) {
	for name, tc := range map[string]struct {
		kind      SurveyElementKind
		placement func(p *SurveyUtilityPlacement)
		want      string
	}{
		"placement on an opening": {SurveyElementOpening, func(*SurveyUtilityPlacement) {}, "sólo un servicio"},
		"unknown utility kind":    {SurveyElementUtility, func(p *SurveyUtilityPlacement) { p.UtilityKind = "agua" }, "tipo de servicio"},
		"unknown wall source":     {SurveyElementUtility, func(p *SurveyUtilityPlacement) { p.WallSource = "revit" }, "origen de muro"},
		"missing wall":            {SurveyElementUtility, func(p *SurveyUtilityPlacement) { p.PlanWallID = " " }, "ambiente y su muro"},
		"negative offset":         {SurveyElementUtility, func(p *SurveyUtilityPlacement) { p.OffsetMm = -1 }, "negativas"},
	} {
		placement := validPlacement()
		tc.placement(placement)
		_, err := UpsertSurveySpace(utilitySurvey(), SurveySpaceInput{Name: "Cocina", Elements: []SurveyElementInput{
			{Kind: tc.kind, Label: "x", Placement: placement},
		}})
		if err == nil || !strings.HasPrefix(err.Error(), "BAD_REQUEST:") || !strings.Contains(err.Error(), tc.want) {
			t.Fatalf("%s: err = %v, want BAD_REQUEST containing %q", name, err, tc.want)
		}
	}
}

func TestSurveyStoredBeforePlacementsRoundTripsWithoutLoss(t *testing.T) {
	legacy := `{"id":"svy-1","project_id":"p1","revision":1,"spaces":[{"id":"spc-1","name":"Cocina","intent":"field","elements":[` +
		`{"id":"elm-1","kind":"utility","label":"Toma de agua","height_mm":450,"distance_mm":1200,"notes":"a 1,2 m del rincón"},` +
		`{"id":"elm-2","kind":"opening","label":"Ventana","width_mm":1200,"height_mm":1100}]}]}`
	var survey SiteSurvey
	if err := json.Unmarshal([]byte(legacy), &survey); err != nil {
		t.Fatal(err)
	}
	if err := ValidateSiteSurveyShape(&survey); err != nil {
		t.Fatalf("legacy surveys stay valid: %v", err)
	}
	el := survey.Spaces[0].Elements[0]
	if el.Placement != nil || *el.HeightMm != 450 || *el.DistanceMm != 1200 || el.Notes != "a 1,2 m del rincón" {
		t.Fatalf("legacy utility lost data: %+v", el)
	}
	raw, err := json.Marshal(survey)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(raw), "placement") {
		t.Fatalf("an unplaced utility serializes without a placement: %s", raw)
	}
	for _, kept := range []string{`"distance_mm":1200`, `"height_mm":450`, `"width_mm":1200`, `"notes":"a 1,2 m del rincón"`} {
		if !strings.Contains(string(raw), kept) {
			t.Fatalf("round trip lost %s: %s", kept, raw)
		}
	}
}

// #1676 PS-13 — field lengths of SketchUp walls travel with the space's
// measures (re-measuring returns the space to field) and are validated.
func TestCaptureSpaceMeasuresKeepsAndValidatesWallLengths(t *testing.T) {
	base, err := UpsertSurveySpace(utilitySurvey(), SurveySpaceInput{Name: "Cocina"})
	if err != nil {
		t.Fatal(err)
	}
	spaceID := base.Spaces[0].ID
	valid := SurveyWallLength{WallSource: "sketchup", PlanSpaceID: "space-cocina", PlanWallID: "wall-a", LengthMm: 2985}
	next, _, err := CaptureSpaceMeasures(base, spaceID, SpaceMeasures{WidthMm: 3000, HeightMm: 2400, WallLengths: []SurveyWallLength{valid}}, "u1", time.Now())
	if err != nil {
		t.Fatal(err)
	}
	if got := next.Spaces[0].Measures.WallLengths; len(got) != 1 || got[0] != valid || next.Spaces[0].Intent != MeasureIntentField {
		t.Fatalf("space = %+v", next.Spaces[0])
	}
	if err := ValidateSiteSurveyShape(next); err != nil {
		t.Fatal(err)
	}
	for name, bad := range map[string][]SurveyWallLength{
		"proyectar wall":  {{WallSource: "proyectar", PlanSpaceID: "s", PlanWallID: "w", LengthMm: 1}},
		"no wall":         {{WallSource: "sketchup", PlanSpaceID: "s", PlanWallID: " ", LengthMm: 1}},
		"zero length":     {{WallSource: "sketchup", PlanSpaceID: "s", PlanWallID: "w", LengthMm: 0}},
		"same wall twice": {valid, valid},
	} {
		if _, _, err := CaptureSpaceMeasures(base, spaceID, SpaceMeasures{WidthMm: 3000, HeightMm: 2400, WallLengths: bad}, "u1", time.Now()); err == nil ||
			!strings.HasPrefix(err.Error(), "BAD_REQUEST:") {
			t.Errorf("%s: err = %v", name, err)
		}
	}
	// Stored before PS-13: no wall_lengths key, nothing lost.
	var m SpaceMeasures
	if err := json.Unmarshal([]byte(`{"width_mm":3000,"height_mm":2400}`), &m); err != nil || m.WallLengths != nil {
		t.Fatalf("legacy measures = %+v, %v", m, err)
	}
}
