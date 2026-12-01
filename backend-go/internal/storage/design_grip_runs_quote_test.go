package storage_test

import (
	"context"
	"errors"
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
	placeDesignItemsAt(t, fx, domain.Transform3D{TranslationMm: [3]float64{secondX, 0, 0}})
}

func placeDesignItemsAt(t *testing.T, fx *designQuoteFixture, second domain.Transform3D) {
	t.Helper()
	placeDesignItemsWithBreaks(t, fx, second, nil)
}

// placeDesignItemsWithBreaks writes the two items; firstBreaks is the first
// item's gola run breaks (nil = the writer omits them and the stored value
// is kept).
func placeDesignItemsWithBreaks(t *testing.T, fx *designQuoteFixture, second domain.Transform3D, firstBreaks *[]string) {
	t.Helper()
	err := fiTx(t, fx.store, fiActorA(), func(ctx context.Context) error {
		if _, err := UpdateWorkingCopyCurrent(ctx, fx.store, storage.UpdateDesignWorkingCopyCommand{
			DesignID: fx.designID, SourceType: domain.DesignRevisionSourceSketchup, ActorUserID: rlsUserA,
			Items: []storage.UpdateDesignWorkingCopyItemCommand{
				{FurnitureInstanceID: fx.instances[0], FurnitureDefinitionID: csModule, Parameters: map[string]any{"widthMm": 800.0, "heightMm": 720.0, "depthMm": 560.0}, MaterialChoices: map[string]string{"INTERIOR": csMaterial},
					Transform: domain.Transform3D{TranslationMm: [3]float64{0, 0, 0}}, RoomID: "cocina", GripRunBreaks: firstBreaks},
				{FurnitureInstanceID: fx.instances[1], FurnitureDefinitionID: csModule, Parameters: map[string]any{"widthMm": 800.0, "heightMm": 720.0, "depthMm": 560.0}, MaterialChoices: map[string]string{"INTERIOR": csMaterial2},
					Transform: second, RoomID: "cocina"},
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
	return quoteWithGolaTransform(t, domain.Transform3D{TranslationMm: [3]float64{secondX, 0, 0}}, false)
}

// declareCornerInternal adds the internal corner role to the profile. The
// test reuses the profile hardware (100 per piece) so the corner piece is
// visible in the hardware total.
func declareCornerInternal(t *testing.T, store *storage.PostgresStore, profileID string) {
	t.Helper()
	err := fiTx(t, store, fiActorA(), func(ctx context.Context) error {
		live, err := store.GetOpeningProfileByID(ctx, profileID)
		if err != nil {
			return err
		}
		live.BOMMembers[domain.GolaRoleCornerInternal] = domain.OpeningBOMMember{HardwareID: openingHWProfile, Rule: "per_corner", Unit: "piece"}
		return store.UpdateOpeningProfile(ctx, profileID, live.Version, live)
	})
	if err != nil {
		t.Fatalf("declare corner piece: %v", err)
	}
}

func quoteWithGolaTransform(t *testing.T, second domain.Transform3D, cornerPiece bool) *domain.QuoteCommercialSnapshot {
	t.Helper()
	fx := setupDesignQuoteFixture(t)
	seedOpeningQuoteContext(t, fx)
	seedVerifiedGolaProfile(t, fx.store, openingProfileID)
	declareBarLength(t, fx.store, openingProfileID, 4100)
	if cornerPiece {
		declareCornerInternal(t, fx.store, openingProfileID)
	}
	applyGripStyle(t, fx.store, csProject, golaStyleForAllTypes("Gola L corrida", openingProfileID))
	placeDesignItemsAt(t, fx, second)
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

// #1584 slice 2 — an L-shaped corner. The second cabinet turns 90° and its
// front starts where the first one's front ends (both top-front corner
// points at (800, 560)). Both cabinets are singles at a corner: each keeps
// its meter quantity (a single is never rounded to bars), the two ends that
// meet lose their caps, and the first one buys the internal corner piece.
func TestDesignQuoteAddsCornerPieceAtLShapedCorner(t *testing.T) {
	second := domain.Transform3D{TranslationMm: [3]float64{800 + 560, 560, 0}, RotationDeg: [3]float64{0, 0, 90}}
	snapshot := quoteWithGolaTransform(t, second, true)
	if len(snapshot.GripRuns) != 2 {
		t.Fatalf("grip runs = %+v, want two one-member runs at the corner", snapshot.GripRuns)
	}
	pieces, caps := 0, 0
	kinds := map[string]bool{}
	for _, run := range snapshot.GripRuns {
		if len(run.MemberFurnitureInstanceIDs) != 1 || run.LengthMm != 764 || run.Bars != 0 || run.Supports != 3 || run.EndCaps != 1 {
			t.Fatalf("corner run drifted: %+v", run)
		}
		pieces += run.CornerPieces
		caps += run.EndCaps
		kinds[run.FirstEndCorner+"/"+run.LastEndCorner] = true
	}
	if pieces != 1 || caps != 2 || !kinds["/internal"] || !kinds["internal/"] {
		t.Fatalf("corner purchase drifted: %+v", snapshot.GripRuns)
	}
	lines := 0
	for _, entry := range snapshot.OpeningBOM {
		for _, line := range entry.Lines {
			lines++
			if line.LineID == "top|profile" || line.LineID == "top|endCaps" {
				t.Fatalf("a corner member still quotes its own top line: %+v", line)
			}
			if line.LineID == "run|top|profile" && (math.Abs(line.Quantity-0.764) > 1e-9 || line.CutLengthMm != 764) {
				t.Fatalf("single at a corner must keep meters: %+v", line)
			}
		}
	}
	if lines != 7 {
		t.Fatalf("opening lines = %d, want 3 + 3 + the corner piece", lines)
	}
	// Two singles would be 232.8; the corner removes two caps (−10) and adds
	// one corner piece (+100).
	if math.Abs(snapshot.Breakdown.HardwareTotal-(232.8-10+100)) > 1e-6 {
		t.Fatalf("hardware total = %v, want 322.8", snapshot.Breakdown.HardwareTotal)
	}
}

// #1584 slice 3 — «Cortar la gola». The designer cuts the run on the right of
// the first cabinet: the break persists on the working item, survives a
// writer that omits it (a web save), and the two adjacent cabinets quote as
// two singles, exactly as if they were apart.
func TestDesignQuoteGolaRunBreakSplitsAdjacentFurniture(t *testing.T) {
	fx := setupDesignQuoteFixture(t)
	seedOpeningQuoteContext(t, fx)
	seedVerifiedGolaProfile(t, fx.store, openingProfileID)
	declareBarLength(t, fx.store, openingProfileID, 4100)
	applyGripStyle(t, fx.store, csProject, golaStyleForAllTypes("Gola L corrida", openingProfileID))
	adjacent := domain.Transform3D{TranslationMm: [3]float64{800, 0, 0}}
	breaks := []string{"right", "right"}
	placeDesignItemsWithBreaks(t, fx, adjacent, &breaks)

	readBreaks := func() []string {
		var got []string
		err := fiTx(t, fx.store, fiActorA(), func(ctx context.Context) error {
			wc, err := fx.store.GetDesignWorkingCopy(ctx, fx.designID)
			if err != nil {
				return err
			}
			for _, item := range wc.Items {
				if item.FurnitureInstanceID == fx.instances[0] {
					got = item.GripRunBreaks
				}
			}
			return nil
		})
		if err != nil {
			t.Fatalf("read working copy: %v", err)
		}
		return got
	}
	if got := readBreaks(); len(got) != 1 || got[0] != "right" {
		t.Fatalf("stored breaks = %v, want the canonical [right]", got)
	}
	// A writer that omits the breaks keeps them (nil-keeps).
	placeDesignItemsWithBreaks(t, fx, adjacent, nil)
	if got := readBreaks(); len(got) != 1 || got[0] != "right" {
		t.Fatalf("omitting writer erased the break: %v", got)
	}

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
	if len(snapshot.GripRuns) != 0 || len(snapshot.OpeningBOM) != 2 {
		t.Fatalf("a cut run must quote two singles: runs=%+v opening=%d", snapshot.GripRuns, len(snapshot.OpeningBOM))
	}
	if math.Abs(snapshot.Breakdown.HardwareTotal-232.8) > 1e-6 {
		t.Fatalf("hardware total = %v, want 232.8", snapshot.Breakdown.HardwareTotal)
	}

	// An explicit [] clears it: the run comes back.
	cleared := []string{}
	placeDesignItemsWithBreaks(t, fx, adjacent, &cleared)
	if got := readBreaks(); len(got) != 0 {
		t.Fatalf("explicit [] must clear the breaks: %v", got)
	}
}

func TestDesignWorkingCopyRejectsUnknownGolaRunBreak(t *testing.T) {
	fx := setupDesignQuoteFixture(t)
	bad := []string{"top"}
	err := fiTx(t, fx.store, fiActorA(), func(ctx context.Context) error {
		_, err := UpdateWorkingCopyCurrent(ctx, fx.store, storage.UpdateDesignWorkingCopyCommand{
			DesignID: fx.designID, SourceType: domain.DesignRevisionSourceSketchup, ActorUserID: rlsUserA,
			Items: []storage.UpdateDesignWorkingCopyItemCommand{
				{FurnitureInstanceID: fx.instances[0], FurnitureDefinitionID: csModule, Parameters: map[string]any{"widthMm": 800.0, "heightMm": 720.0, "depthMm": 560.0},
					MaterialChoices: map[string]string{"INTERIOR": csMaterial}, GripRunBreaks: &bad},
			},
		})
		return err
	})
	if !errors.Is(err, domain.ErrInvalidDesignCommand) {
		t.Fatalf("unknown break side must be an invalid design command, got %v", err)
	}
}

// #1584 R10 — a blind corner: an 1050 mm corner cabinet with an 800 mm
// cabinet turned 90° in front of its blind zone (front at x = 1050 − 560 =
// 490). The corner cabinet's gola runs behind the filler to the other front
// plus the profile depth (27.2) minus the 30 mm piece allowance:
// 1014 − 560 + 18 + 27.2 − 30 ≈ 469; the other one reaches into its channel:
// 764 + 18 + 27.2 − 30 ≈ 779. Both are singles at a corner (meters), one cap
// each, and the corner cabinet buys the internal piece.
func TestDesignQuoteBlindCornerCutsTheCornerCabinetGola(t *testing.T) {
	fx := setupDesignQuoteFixture(t)
	seedOpeningQuoteContext(t, fx)
	seedVerifiedGolaProfile(t, fx.store, openingProfileID)
	declareBarLength(t, fx.store, openingProfileID, 4100)
	declareCornerInternal(t, fx.store, openingProfileID)
	applyGripStyle(t, fx.store, csProject, golaStyleForAllTypes("Gola L corrida", openingProfileID))
	err := fiTx(t, fx.store, fiActorA(), func(ctx context.Context) error {
		if _, err := UpdateWorkingCopyCurrent(ctx, fx.store, storage.UpdateDesignWorkingCopyCommand{
			DesignID: fx.designID, SourceType: domain.DesignRevisionSourceSketchup, ActorUserID: rlsUserA,
			Items: []storage.UpdateDesignWorkingCopyItemCommand{
				{FurnitureInstanceID: fx.instances[0], FurnitureDefinitionID: csModule, Parameters: map[string]any{"widthMm": 1050.0, "heightMm": 720.0, "depthMm": 560.0}, MaterialChoices: map[string]string{"INTERIOR": csMaterial},
					Transform: domain.Transform3D{TranslationMm: [3]float64{0, 0, 0}}, RoomID: "cocina"},
				{FurnitureInstanceID: fx.instances[1], FurnitureDefinitionID: csModule, Parameters: map[string]any{"widthMm": 800.0, "heightMm": 720.0, "depthMm": 560.0}, MaterialChoices: map[string]string{"INTERIOR": csMaterial2},
					Transform: domain.Transform3D{TranslationMm: [3]float64{1050, 560, 0}, RotationDeg: [3]float64{0, 0, 90}}, RoomID: "cocina"},
			},
		}); err != nil {
			return err
		}
		return refreshDesignQuoteTokens(ctx, fx)
	})
	if err != nil {
		t.Fatalf("place items: %v", err)
	}
	var result *storage.CreateInitialQuoteRevisionResult
	err = fiTx(t, fx.store, fiActorA(), func(ctx context.Context) error {
		var err error
		result, err = createDesignQuote(ctx, fx)
		return err
	})
	if err != nil {
		t.Fatalf("design-first Q1: %v", err)
	}
	snapshot := result.Revision.CommercialSnapshot
	if err := domain.ValidateQuoteCommercialSnapshot(snapshot); err != nil {
		t.Fatalf("snapshot invalid: %v", err)
	}
	byMember := map[string]domain.QuoteCommercialGripRun{}
	for _, run := range snapshot.GripRuns {
		byMember[run.MemberFurnitureInstanceIDs[0]] = run
	}
	corner, front := byMember[fx.instances[0]], byMember[fx.instances[1]]
	if corner.LengthMm != 469 || corner.LastEndCorner != "internal" || corner.CornerPieceEnd != "last" || corner.CornerPieces != 1 || corner.EndCaps != 1 {
		t.Fatalf("corner cabinet run drifted: %+v", corner)
	}
	if front.LengthMm != 779 || front.FirstEndCorner != "internal" || front.CornerPieces != 0 || front.EndCaps != 1 {
		t.Fatalf("front cabinet run drifted: %+v", front)
	}
	// 100×(0.469+0.779) + 10×(3+3) + 5×(1+1) + 100 (piece) = 294.8
	if math.Abs(snapshot.Breakdown.HardwareTotal-294.8) > 1e-6 {
		t.Fatalf("hardware total = %v, want 294.8", snapshot.Breakdown.HardwareTotal)
	}
}
