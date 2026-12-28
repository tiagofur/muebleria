package storage_test

import (
	"context"
	"math"
	"strings"
	"testing"

	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/storage"
)

// The wall cabinet's gola (opening-front-system.md §17) is bought per
// cabinet: one interior-width profile on the floor, never a run, even when
// two wall cabinets stand side by side.

const wallGolaProfileID = "profile.gola-alacena"

func applyWallGola(t *testing.T, store *storage.PostgresStore, projectID string) {
	t.Helper()
	reduction := 20
	err := fiTx(t, store, fiActorA(), func(ctx context.Context) error {
		return store.CreateOpeningProfile(ctx, &domain.OpeningProfile{
			ID: wallGolaProfileID, Code: "GOLA-ALACENA", Name: "Gola de alacena",
			GripType: "gola", CrossSectionShape: "L", Material: domain.GolaMaterialAluminum,
			Positions:       []string{domain.GolaPositionBottom},
			ProfileHeightMm: floatPtr(38), ProfileDepthMm: floatPtr(22),
			DatasheetStatus: "verified", Active: true,
			BodyModifiers: []domain.OpeningBodyModifier{{Role: "horizontal", Effect: "depth_reduction", DepthReductionMm: &reduction}},
			BOMMembers: map[string]domain.OpeningBOMMember{
				"profile": {HardwareID: openingHWProfile, Rule: "interior_width", Unit: "meter"},
			},
		})
	})
	if err != nil {
		t.Fatalf("wall gola profile: %v", err)
	}
	applyGripStyle(t, store, projectID, &domain.GripStyle{
		Name: "Gola alacenas", Zone: domain.GripZoneUpper, Offered: true,
		ByFurnitureType: map[string]domain.GripStyleRecipe{
			"superior": {Mode: domain.GripModeGola, BottomProfileID: wallGolaProfileID},
		},
	})
}

func TestDesignQuoteBuysTheWallGolaPerCabinet(t *testing.T) {
	fx := setupDesignQuoteFixture(t)
	seedOpeningQuoteContext(t, fx)
	multiOrgExec(t, fx.admin, `UPDATE modules SET furniture_type='superior' WHERE id='`+csModule+`';`)
	applyWallGola(t, fx.store, csProject)
	placeDesignItems(t, fx, 800)
	var result *storage.CreateInitialQuoteRevisionResult
	quote := func() error {
		return fiTx(t, fx.store, fiActorA(), func(ctx context.Context) error {
			var err error
			result, err = createDesignQuote(ctx, fx)
			return err
		})
	}
	// The fixture's cabinet has no floor: it is refused, never quoted wrong.
	if err := quote(); err == nil || !strings.Contains(err.Error(), "un piso que llegue al frente") {
		t.Fatalf("a cabinet without a floor must be refused, got %v", err)
	}
	const floor = "53000000-0000-0000-0000-0000000017d1"
	multiOrgExec(t, fx.admin, `
		INSERT INTO components (id, code, name, placement, length_mm, width_mm, length_formula, width_formula, thickness_mm, option_roles, organization_id)
		VALUES ('`+floor+`', 'CS-PISO', 'Piso CS', 'base', 764, 560, 'W - 2*T', 'D', 18, '{INTERIOR}', '`+rlsOrgA+`');
		INSERT INTO structure_components (structure_id, component_id, quantity, organization_id)
		VALUES ('`+csStructure+`', '`+floor+`', 1, '`+rlsOrgA+`');`)
	if err := quote(); err != nil {
		t.Fatalf("quote: %v", err)
	}
	snapshot := result.Revision.CommercialSnapshot
	if len(snapshot.GripRuns) != 0 || len(snapshot.OpeningBOM) == 0 {
		t.Fatalf("opening=%+v runs=%+v", snapshot.OpeningBOM, snapshot.GripRuns)
	}
	for _, unit := range snapshot.OpeningBOM {
		if len(unit.Lines) != 1 || unit.Lines[0].Boundary != "bottom" || unit.Lines[0].HardwareID != openingHWProfile ||
			unit.Lines[0].CutLengthMm <= 0 {
			t.Fatalf("lines = %+v", unit.Lines)
		}
	}
}

func TestProductionReleaseBuysTheWallGolaPerCabinet(t *testing.T) {
	fx := releaseFixtureWithOpeningHardware(t)
	multiOrgExec(t, fx.admin, `UPDATE modules SET furniture_type='superior' WHERE id='`+fiModuleA+`';`)
	applyWallGola(t, fx.store, fx.projectID)
	quantities := releaseHerrajes(t, fx, publishAdjacentGolaRevision(t, fx, nil))
	if math.Abs(quantities[openingHWProfile]-2*0.564) > 1e-9 || quantities[openingHWSupport] != 0 {
		t.Fatalf("two cabinets buy 2 × 0.564 m and nothing else, got %+v", quantities)
	}
}
