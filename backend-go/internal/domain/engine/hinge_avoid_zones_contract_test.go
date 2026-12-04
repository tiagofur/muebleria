package engine

import (
	"encoding/json"
	"math"
	"os"
	"path/filepath"
	"testing"
)

// #1714: the shared fixture pins the avoidance arithmetic for Go and TS
// (packages/domain/src/hingeAvoidZones.test.ts reads the same file).
type hingeAvoidZonesFixture struct {
	DefaultClearanceMm float64 `json:"defaultClearanceMm"`
	Cases              []struct {
		Name              string       `json:"name"`
		Ys                []float64    `json:"ys"`
		Obstacles         [][2]float64 `json:"obstacles"`
		ClearanceMm       float64      `json:"clearanceMm"`
		ExpectedYs        []float64    `json:"expectedYs"`
		ExpectedConflicts []float64    `json:"expectedConflicts"`
	} `json:"cases"`
	PolicyCases []struct {
		Name                string          `json:"name"`
		Overrides           json.RawMessage `json:"overrides"`
		ExpectedClearanceMm *float64        `json:"expectedClearanceMm"`
		ExpectedError       bool            `json:"expectedError"`
	} `json:"policyCases"`
}

func loadHingeAvoidZonesFixture(t *testing.T) hingeAvoidZonesFixture {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join("..", "..", "..", "..", "contracts", "hingeAvoidZones.contract.json"))
	if err != nil {
		t.Fatalf("read fixture: %v", err)
	}
	var fixture hingeAvoidZonesFixture
	if err := json.Unmarshal(raw, &fixture); err != nil {
		t.Fatalf("decode fixture: %v", err)
	}
	if len(fixture.Cases) == 0 || len(fixture.PolicyCases) == 0 {
		t.Fatal("fixture without cases")
	}
	return fixture
}

func TestHingeAvoidZonesContract_1714(t *testing.T) {
	fixture := loadHingeAvoidZonesFixture(t)
	for _, tc := range fixture.Cases {
		t.Run(tc.Name, func(t *testing.T) {
			ys, conflicts := avoidHingeZoneYs(tc.Ys, tc.Obstacles, tc.ClearanceMm)
			if len(ys) != len(tc.ExpectedYs) {
				t.Fatalf("count changed: got %v want %v", ys, tc.ExpectedYs)
			}
			for i := range ys {
				if math.Abs(ys[i]-tc.ExpectedYs[i]) > 1e-6 {
					t.Fatalf("ys = %v, want %v", ys, tc.ExpectedYs)
				}
			}
			if len(conflicts) != len(tc.ExpectedConflicts) {
				t.Fatalf("conflicts = %v, want %v", conflicts, tc.ExpectedConflicts)
			}
			for i := range conflicts {
				if math.Abs(conflicts[i].yMm-tc.ExpectedConflicts[i]) > 1e-6 {
					t.Fatalf("conflicts = %v, want %v", conflicts, tc.ExpectedConflicts)
				}
			}
		})
	}
}

func TestHingeAvoidClearancePolicyContract_1714(t *testing.T) {
	fixture := loadHingeAvoidZonesFixture(t)
	var nilPolicy *FactoryConstructionPolicy
	if got := nilPolicy.HingeAvoidClearanceMm(); got != fixture.DefaultClearanceMm {
		t.Fatalf("default clearance = %v, want %v", got, fixture.DefaultClearanceMm)
	}
	for _, tc := range fixture.PolicyCases {
		t.Run(tc.Name, func(t *testing.T) {
			policy, err := ParseFactoryConstructionPolicy(tc.Overrides)
			if tc.ExpectedError {
				if err == nil {
					t.Fatal("expected a parse error")
				}
				return
			}
			if err != nil {
				t.Fatalf("parse: %v", err)
			}
			if got := policy.HingeAvoidClearanceMm(); got != *tc.ExpectedClearanceMm {
				t.Fatalf("clearance = %v, want %v", got, *tc.ExpectedClearanceMm)
			}
		})
	}
}
