package storage_test

import (
	"context"
	"math"
	"testing"

	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/storage"
)

// #1584 slice 1 — gola runs across furniture reach the design-first quote
// (PostgreSQL efímero, RLS de la organización A). Two 800 mm cabinets side by
// side with the SAME frozen top profile form one run: length 1600 − 2×18 =
// 1564 mm, one bar of 4100 mm (4.1 m bought), supports ceil(1564/400)+1 = 5
// and two end caps — bought ONCE through the anchor (the first along the
// run). The same cabinets 10 mm apart stay two singles, byte-identical to
// the per-furniture quote.

func placeDesignItems(t *testing.T, fx *designQuoteFixture, secondX float64) {
	t.Helper()
	err := fiTx(t, fx.store, fiActorA(), func(ctx context.Context) error {
		if _, err := UpdateWorkingCopyCurrent(ctx, fx.store, storage.UpdateDesignWorkingCopyCommand{
			DesignID: fx.designID, SourceType: domain.DesignRevisionSourceSketchup, ActorUserID: rlsUserA,
			Items: []storage.UpdateDesignWorkingCopyItemCommand{
				{FurnitureInstanceID: fx.instances[0], FurnitureDefinitionID: csModule, Parameters: map[string]any{"widthMm": 800.0, "heightMm": 720.0, "depthMm": 560.0}, MaterialChoices: map[string]string{"INTERIOR": csMaterial},
					Transform: domain.Transform3D{TranslationMm: [3]float64{0, 0, 0}}, RoomID: "cocina"},
				{FurnitureInstanceID: fx.instances[1], FurnitureDefinitionID: csModule, Parameters: map[string]any{"widthMm": 800.0, "heightMm": 720.0, "depthMm": 560.0}, MaterialChoices: map[string]string{"INTERIOR": csMaterial2},
					Transform: domain.Transform3D{TranslationMm: [3]float64{secondX, 0, 0}}, RoomID: "cocina"},
			},
		}); err != nil {
			return err
		}
		return refreshDesignQuoteTokens(ctx, fx)
	})
	if err != nil {
		t.Fatalf("place items: %v", err)
	}
}

func declareBarLength(t *testing.T, store *storage.PostgresStore, profileID string, barLengthMm int) {
	t.Helper()
	err := fiTx(t, store, fiActorA(), func(ctx context.Context) error {
		live, err := store.GetOpeningProfileByID(ctx, profileID)
		if err != nil {
			return err
		}
		member := live.BOMMembers["profile"]
		member.BarLengthMm = &barLengthMm
		live.BOMMembers["profile"] = member
		return store.UpdateOpeningProfile(ctx, profileID, live.Version, live)
	})
	if err != nil {
		t.Fatalf("declare bar length: %v", err)
	}
}

func quoteWithGolaPlacement(t *testing.T, secondX float64) *domain.QuoteCommercialSnapshot {
	t.Helper()
	fx := setupDesignQuoteFixture(t)
	seedOpeningQuoteContext(t, fx)
	seedVerifiedGolaProfile(t, fx.store, openingProfileID)
	declareBarLength(t, fx.store, openingProfileID, 4100)
	applyGripStyle(t, fx.store, csProject, golaStyleForAllTypes("Gola L corrida", openingProfileID))
	placeDesignItems(t, fx, secondX)
	var result *storage.CreateInitialQuoteRevisionResult
	err := fiTx(t, fx.store, fiActorA(), func(ctx context.Context) error {
		var err error
		result, err = createDesignQuote(ctx, fx)
		return err
	})
	if err != nil {
		t.Fatalf("design-first Q1: %v", err)
	}
	snapshot := result.Revision.CommercialSnapshot
	// The frozen snapshot round-trips through the API's validation.
	if err := domain.ValidateQuoteCommercialSnapshot(snapshot); err != nil {
		t.Fatalf("snapshot invalid: %v", err)
	}
	return snapshot
}

func TestDesignQuoteFreezesGolaRunAcrossAdjacentFurniture(t *testing.T) {
	snapshot := quoteWithGolaPlacement(t, 800)
	if len(snapshot.GripRuns) != 1 {
		t.Fatalf("grip runs = %+v, want one run", snapshot.GripRuns)
	}
	run := snapshot.GripRuns[0]
	if run.LengthMm != 1564 || run.Bars != 1 || run.BarLengthMm != 4100 || run.Supports != 5 || run.EndCaps != 2 ||
		len(run.MemberFurnitureInstanceIDs) != 2 || run.ProfileCode != "GOLA-L-8006" || len(run.Issues) != 0 {
		t.Fatalf("run drifted: %+v", run)
	}
	// Only the anchor carries opening lines: the run's three; the other
	// member's own top lines are left out (never counted twice).
	if len(snapshot.OpeningBOM) != 1 || snapshot.OpeningBOM[0].QuoteLineID != run.AnchorQuoteLineID {
		t.Fatalf("opening section = %+v, want only the anchor %s", snapshot.OpeningBOM, run.AnchorQuoteLineID)
	}
	byID := map[string]domain.QuoteCommercialOpeningBOMLine{}
	for _, line := range snapshot.OpeningBOM[0].Lines {
		byID[line.LineID] = line
	}
	if len(byID) != 3 || math.Abs(byID["run|top|profile"].Quantity-4.1) > 1e-9 || byID["run|top|profile"].CutLengthMm != 1564 ||
		byID["run|top|supports"].Quantity != 5 || byID["run|top|endCaps"].Quantity != 2 {
		t.Fatalf("anchor lines drifted: %+v", byID)
	}
	// One hardware channel: 4.1×100 + 5×10 + 2×5 = 470 for the whole run,
	// instead of 2 × (0.764×100 + 3×10 + 2×5) = 232.8 as two singles.
	if math.Abs(snapshot.Breakdown.HardwareTotal-470) > 1e-6 {
		t.Fatalf("hardware total = %v, want 470", snapshot.Breakdown.HardwareTotal)
	}
}

func TestDesignQuoteKeepsSeparatedFurnitureAsSingles(t *testing.T) {
	snapshot := quoteWithGolaPlacement(t, 810)
	if len(snapshot.GripRuns) != 0 {
		t.Fatalf("10 mm apart must not run: %+v", snapshot.GripRuns)
	}
	if len(snapshot.OpeningBOM) != 2 {
		t.Fatalf("opening section = %+v, want two singles", snapshot.OpeningBOM)
	}
	for _, entry := range snapshot.OpeningBOM {
		for _, line := range entry.Lines {
			// A single is byte-identical to today: meters, not bars.
			if line.LineID == "top|profile" && (math.Abs(line.Quantity-0.764) > 1e-9 || line.CutLengthMm != 764) {
				t.Fatalf("single profile drifted: %+v", line)
			}
		}
	}
	if math.Abs(snapshot.Breakdown.HardwareTotal-2*(0.764*100+3*10+2*5)) > 1e-6 {
		t.Fatalf("hardware total = %v, want 232.8", snapshot.Breakdown.HardwareTotal)
	}
}
