package storage

import (
	"testing"

	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/domain/engine"
)

// #1584 — designGripRuns is the one run derivation the quote, the price
// refresh and the production release share. A non-nil frozen list REPLAYS
// the quote (what was sold), even when the current placement would detect
// another run; nil detects from the placement.

func gripReplayState(id string, x float64) designOpeningUnitState {
	return designOpeningUnitState{
		unit: designOpeningUnit{
			FurnitureInstanceID: id,
			Transform:           &domain.Transform3D{TranslationMm: [3]float64{x, 0, 0}},
			RoomID:              "cocina",
		},
		recipe: &domain.GripSnapshotRecipe{TopProfile: &domain.FrozenGripProfile{
			ProfileID: "prof-8006", BOMVersion: 3,
			BOMMembers: map[string]domain.OpeningBOMMember{"profile": {HardwareID: "hw-8006", Rule: "interior_width", Unit: "meter"}},
		}},
		furnitureType: "inferior",
		dims:          &domain.ItemCustomDims{WidthMm: 600, HeightMm: 720, DepthMm: 560},
		sideThickness: 18,
		placement:     engine.OpeningGripPlacement{TopGrip: true},
	}
}

func TestDesignGripRunsReplaysFrozenRuns(t *testing.T) {
	states := []designOpeningUnitState{gripReplayState("a", 0), gripReplayState("b", 600), gripReplayState("c", 1200)}

	detected := designGripRuns(states, nil)
	if len(detected) != 1 || len(detected[0].MemberIDs) != 3 || detected[0].LengthMm != 1764 {
		t.Fatalf("detection = %+v, want one run of three (1764 mm)", detected)
	}

	// The quote froze only a+b (c was placed later): the replay keeps it.
	frozen := []domain.QuoteCommercialGripRun{{
		RunID: "gola-run:top:a+b", Boundary: "top", MemberFurnitureInstanceIDs: []string{"a", "b"}, LengthMm: 1164,
		LastEndCorner: "",
	}}
	replayed := designGripRuns(states, frozen)
	if len(replayed) != 1 || len(replayed[0].MemberIDs) != 2 || replayed[0].LengthMm != 1164 {
		t.Fatalf("replay = %+v, want the frozen a+b run", replayed)
	}

	// A quote without runs (or frozen before #1584) replays none.
	if runs := designGripRuns(states, []domain.QuoteCommercialGripRun{}); len(runs) != 0 {
		t.Fatalf("empty frozen list must replay no run, got %+v", runs)
	}

	// A frozen member that no longer mounts a top gola drops the run.
	states[1].placement.TopGrip = false
	if runs := designGripRuns(states, frozen); len(runs) != 0 {
		t.Fatalf("an incomplete frozen run must not replay, got %+v", runs)
	}

	// A frozen one-member corner run replays with its corner.
	states[1].placement.TopGrip = true
	corner := []domain.QuoteCommercialGripRun{{
		RunID: "gola-run:top:c", Boundary: "top", MemberFurnitureInstanceIDs: []string{"c"}, LengthMm: 564, LastEndCorner: "internal",
	}}
	if runs := designGripRuns(states, corner); len(runs) != 1 || runs[0].LastEndCorner != "internal" {
		t.Fatalf("corner replay = %+v", runs)
	}
}

// #1584 R9: wall cabinets keep their gola between their own sides and tall
// cabinets stay per furniture — only base cabinets run.
func TestDesignGripRunsOnlyBaseCabinetsRun(t *testing.T) {
	for _, ftype := range []string{"superior", "columna"} {
		states := []designOpeningUnitState{gripReplayState("a", 0), gripReplayState("b", 600)}
		for i := range states {
			states[i].furnitureType = ftype
		}
		if runs := designGripRuns(states, nil); len(runs) != 0 {
			t.Fatalf("%s cabinets must not run: %+v", ftype, runs)
		}
	}
}
