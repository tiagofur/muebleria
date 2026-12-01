package engine_test

import (
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"testing"

	"github.com/tiagofur/muebles-backend/internal/domain/engine"
)

// #1584 slice 1: paridad TS↔Go de las corridas de gola. Autoridad única:
// contracts/fixtures/gripRuns.contract.json. El espejo TS vive en
// packages/domain/src/gripRuns.test.ts.

type gripRunsFixture struct {
	Tolerances struct {
		GapMinMm    float64 `json:"gapMinMm"`
		GapMaxMm    float64 `json:"gapMaxMm"`
		FrontMm     float64 `json:"frontMm"`
		TopMm       float64 `json:"topMm"`
		RotationDeg float64 `json:"rotationDeg"`
		CornerMm    float64 `json:"cornerMm"`
		CornerAngle float64 `json:"cornerAngleDeg"`
		Allowance   float64 `json:"cornerPieceAllowanceMm"`
	} `json:"tolerances"`
	Detection []struct {
		Name       string                    `json:"name"`
		Candidates []engine.GripRunCandidate `json:"candidates"`
		Runs       []engine.GripRun          `json:"runs"`
	} `json:"detection"`
	Corners []struct {
		Name       string                    `json:"name"`
		Candidates []engine.GripRunCandidate `json:"candidates"`
		Runs       []engine.GripRun          `json:"runs"`
		Corners    []engine.GripCorner       `json:"corners"`
	} `json:"corners"`
	Profile struct {
		ProfileID  string                                     `json:"profileId"`
		Version    int64                                      `json:"version"`
		BOMMembers map[string]engine.OpeningContractBOMMember `json:"bomMembers"`
	} `json:"profile"`
	BOM []struct {
		Name        string `json:"name"`
		LengthMm    int    `json:"lengthMm"`
		BarLengthMm *int   `json:"barLengthMm"`
		Ends        struct {
			FirstCorner string `json:"firstCorner"`
			LastCorner  string `json:"lastCorner"`
			Single      bool   `json:"single"`
			PieceEnd    string `json:"cornerPieceEnd"`
		} `json:"ends"`
		Expect struct {
			Bars        int      `json:"bars"`
			BarLengthMm int      `json:"barLengthMm"`
			Supports    int      `json:"supports"`
			EndCaps     int      `json:"endCaps"`
			Corners     int      `json:"cornerPieces"`
			Issues      []string `json:"issues"`
			Lines       []struct {
				LineID      string  `json:"lineId"`
				MemberKey   string  `json:"memberKey"`
				HardwareID  string  `json:"hardwareId"`
				Quantity    float64 `json:"quantity"`
				Unit        string  `json:"unit"`
				CutLengthMm int     `json:"cutLengthMm"`
			} `json:"lines"`
		} `json:"expect"`
	} `json:"bom"`
}

func loadGripRunsFixture(t *testing.T) gripRunsFixture {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join("..", "..", "..", "..", "contracts", "fixtures", "gripRuns.contract.json"))
	if err != nil {
		t.Fatalf("read fixture: %v", err)
	}
	var fixture gripRunsFixture
	if err := json.Unmarshal(raw, &fixture); err != nil {
		t.Fatalf("decode fixture: %v", err)
	}
	return fixture
}

func TestGripRunsParityTolerances(t *testing.T) {
	f := loadGripRunsFixture(t)
	got := [8]float64{engine.GripRunGapMinMm, engine.GripRunGapMaxMm, engine.GripRunFrontToleranceMm, engine.GripRunTopToleranceMm, engine.GripRunRotationToleranceDeg,
		engine.GripCornerToleranceMm, engine.GripCornerAngleToleranceDeg, engine.GripCornerPieceAllowanceMm}
	want := [8]float64{f.Tolerances.GapMinMm, f.Tolerances.GapMaxMm, f.Tolerances.FrontMm, f.Tolerances.TopMm, f.Tolerances.RotationDeg,
		f.Tolerances.CornerMm, f.Tolerances.CornerAngle, f.Tolerances.Allowance}
	if got != want {
		t.Fatalf("tolerancias del servidor %v ≠ contrato %v", got, want)
	}
}

func TestGripRunsParityDetection(t *testing.T) {
	for _, tc := range loadGripRunsFixture(t).Detection {
		t.Run(tc.Name, func(t *testing.T) {
			got := engine.DetectGripRuns(tc.Candidates)
			for i := range got {
				got[i].ProfileKey = ""
			}
			want := tc.Runs
			for i := range want {
				want[i].Boundary = engine.GripRunBoundaryTop
			}
			if len(got) == 0 && len(want) == 0 {
				return
			}
			if !reflect.DeepEqual(got, want) {
				t.Fatalf("corridas = %+v, quiero %+v", got, want)
			}
		})
	}
}

func TestGripRunsParityCorners(t *testing.T) {
	for _, tc := range loadGripRunsFixture(t).Corners {
		t.Run(tc.Name, func(t *testing.T) {
			runs, corners := engine.DetectGripCorners(tc.Candidates, engine.DetectGripRuns(tc.Candidates))
			for i := range runs {
				runs[i].ProfileKey = ""
			}
			want := tc.Runs
			for i := range want {
				want[i].Boundary = engine.GripRunBoundaryTop
			}
			if len(runs) != len(want) || (len(runs) > 0 && !reflect.DeepEqual(runs, want)) {
				t.Fatalf("corridas = %+v, quiero %+v", runs, want)
			}
			if len(corners) != len(tc.Corners) || (len(corners) > 0 && !reflect.DeepEqual(corners, tc.Corners)) {
				t.Fatalf("esquinas = %+v, quiero %+v", corners, tc.Corners)
			}
		})
	}
}

func TestGripRunsParityBOM(t *testing.T) {
	f := loadGripRunsFixture(t)
	for _, tc := range f.BOM {
		t.Run(tc.Name, func(t *testing.T) {
			members := map[string]engine.OpeningContractBOMMember{}
			for key, member := range f.Profile.BOMMembers {
				if key == engine.OpeningBOMMemberProfile {
					member.BarLengthMm = tc.BarLengthMm
				}
				members[key] = member
			}
			got, resErr := engine.ResolveGripRunBOM(tc.LengthMm, &engine.ProjectGripBOMProfile{
				ProfileID: f.Profile.ProfileID, Version: f.Profile.Version, BOMMembers: members,
			}, engine.GripRunEnds{FirstCorner: tc.Ends.FirstCorner, LastCorner: tc.Ends.LastCorner, Single: tc.Ends.Single, CornerPieceEnd: tc.Ends.PieceEnd})
			if resErr != nil {
				t.Fatalf("resolve: %v", resErr.Message)
			}
			e := tc.Expect
			if got.Bars != e.Bars || got.BarLengthMm != e.BarLengthMm || got.Supports != e.Supports || got.EndCaps != e.EndCaps || got.CornerPieces != e.Corners ||
				!reflect.DeepEqual(append([]string{}, got.Issues...), append([]string{}, e.Issues...)) {
				t.Fatalf("resumen = %+v, quiero %+v", got, e)
			}
			if len(got.Lines) != len(e.Lines) {
				t.Fatalf("líneas = %d, quiero %d", len(got.Lines), len(e.Lines))
			}
			for i, line := range got.Lines {
				w := e.Lines[i]
				if line.LineID != w.LineID || line.MemberKey != w.MemberKey || line.HardwareID != w.HardwareID ||
					line.Quantity != w.Quantity || line.Unit != w.Unit || line.CutLengthMm != w.CutLengthMm ||
					line.ProfileID != f.Profile.ProfileID || line.ProfileVersion != f.Profile.Version || line.Boundary != "top" {
					t.Fatalf("línea %d = %+v, quiero %+v", i, line, w)
				}
			}
		})
	}
}
