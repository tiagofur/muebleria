package storage

import (
	"testing"

	"github.com/tiagofur/muebles-backend/internal/domain"
)

// #1676 PS-13 — only approved or fabrication-frozen field measures reach the
// plan; preliminary and field ones are not reconciled yet.

func TestPlanSceneSourceKeepsOnlyApprovedOrFrozenWallLengths(t *testing.T) {
	measures := func(mm float64) *domain.SpaceMeasures {
		return &domain.SpaceMeasures{WidthMm: 3000, HeightMm: 2400, WallLengths: []domain.SurveyWallLength{
			{WallSource: "sketchup", PlanSpaceID: "space-cocina", PlanWallID: "wall-a", LengthMm: mm},
		}}
	}
	project := &domain.Project{SiteSurvey: &domain.SiteSurvey{Spaces: []domain.SurveySpace{
		{ID: "s1", Name: "Cocina", Intent: domain.MeasureIntentField, Measures: measures(1000)},
		{ID: "s2", Name: "Lavado", Intent: domain.MeasureIntentApproved, Measures: measures(2000)},
		{ID: "s3", Name: "Patio", Intent: domain.MeasureIntentFabrication, Measures: measures(3000)},
		{ID: "s4", Name: "Baño", Intent: domain.MeasureIntentPreliminary, Measures: measures(4000)},
	}}}
	got := planSceneSurveyWallLengths(project)
	if len(got) != 2 || got[0].LengthMm != 2000 || got[0].Intent != domain.MeasureIntentApproved ||
		got[1].LengthMm != 3000 || got[1].Intent != domain.MeasureIntentFabrication {
		t.Fatalf("reconcilable lengths = %+v", got)
	}
}
