package domain

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"
)

// #1967: every step moves the same hundredths, so reserving everything is
// enough to release and dispatching leaves no residue.
func TestMaterialPlanning_SharedRoundingCases(t *testing.T) {
	raw, err := os.ReadFile(filepath.Join("..", "..", "..", "contracts", "materialPlanning.json"))
	if err != nil {
		t.Fatal(err)
	}
	var fixture struct {
		RoundingCases []struct {
			Name       string  `json:"name"`
			Required   float64 `json:"required"`
			Own        float64 `json:"own"`
			Stock      float64 `json:"stock"`
			Reserved   float64 `json:"reserved"`
			Short      float64 `json:"short"`
			HandedOver float64 `json:"handedOver"`
			Ready      bool    `json:"ready"`
		} `json:"roundingCases"`
	}
	if err := json.Unmarshal(raw, &fixture); err != nil || len(fixture.RoundingCases) == 0 {
		t.Fatalf("rounding cases: %d, %v", len(fixture.RoundingCases), err)
	}
	at := time.Date(2026, 12, 30, 0, 0, 0, 0, time.UTC)
	for _, tc := range fixture.RoundingCases {
		t.Run(tc.Name, func(t *testing.T) {
			line := MaterialRequirementLine{Kind: "cintillas", MaterialID: "edge-1", Quantity: tc.Required}
			planning := planningTestPlanning()
			planning.Requirements = planningTestSnapshot(line)
			if tc.Own > 0 {
				planning.Reservations = []MaterialReservation{{ID: "own", Kind: "cintillas", MaterialID: "edge-1", Quantity: tc.Own, Status: MaterialReservationActive, ReservedAt: at}}
			}
			stock := []MaterialStock{{Kind: "cintillas", MaterialID: "edge-1", Quantity: tc.Stock}}
			next, reserved, short := PlanReservations(planning, stock, []*MaterialPlanning{planning}, nil, "", at)
			sum := func(lines []ReserveLine) (total float64) {
				for _, l := range lines {
					total += l.Quantity
				}
				return roundQty(total)
			}
			if sum(reserved) != tc.Reserved || sum(short) != tc.Short {
				t.Fatalf("reserved %v short %v, want %v/%v", reserved, short, tc.Reserved, tc.Short)
			}
			if checks, ready := EvaluateMaterialsReleaseReadiness(next, stock, []*MaterialPlanning{next}); ready != tc.Ready {
				t.Fatalf("ready = %v, want %v: %+v", ready, tc.Ready, checks)
			}
			coverage := ComputeProjectCoverage(next.ProjectID, stock, []*MaterialPlanning{next}, nil)
			if len(coverage) != 1 || coverage[0].Covered != tc.Ready || coverage[0].Required != tc.HandedOver {
				t.Fatalf("coverage = %+v", coverage)
			}
			if got := next.Requirements.Lines[0].Quantity; got != tc.Required {
				t.Fatalf("frozen requirement rewritten: %v", got)
			}
			if !tc.Ready {
				return
			}
			// The canonical dispatch hands over the same quantity.
			next.Requirements.SourceProductionReleaseID = "rel-1"
			handed, err := ResolvePickingLines(&MaterialPlanningSnapshot{
				CanonicalReleaseExists: true, Planning: next, CanonicalRequirements: []MaterialRequirementLine{line},
				ProductionRelease: &ResolvedProductionRelease{ManufacturingFingerprint: "fp-abc123"},
			}, PickingDispatchCommand{ProjectID: next.ProjectID, ProductionReleaseID: "rel-1", Material: "cintillas"})
			if err != nil || len(handed) != 1 || handed[0].Quantity != tc.HandedOver {
				t.Fatalf("dispatch = %+v, %v", handed, err)
			}
			done := ConsumePlannedMaterials(next, []ReserveLine{{Kind: "cintillas", MaterialID: "edge-1", Quantity: handed[0].Quantity}}, at)
			for _, r := range done.Reservations {
				if r.Status != MaterialReservationConsumed {
					t.Fatalf("reservation residue after dispatch: %+v", r)
				}
			}
		})
	}
}
