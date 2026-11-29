package engine

import (
	"encoding/json"
	"math"
	"os"
	"path/filepath"
	"testing"

	"github.com/tiagofur/muebles-backend/internal/domain"
)

// #1719: paridad TS↔Go de la pieza fija de kit en puerta que declara su ancla
// (pos:<ref>:<x>:<y>:<z>, #1702/#1715). Datos neutros en
// contracts/fixtures/kitPlateFaceParity.contract.json (declaredCases); el
// espejo TS vive en packages/ui/src/preview3d/kitPlateFaceParity.test.ts.

type kitPlateDeclaredFixture struct {
	DeclaredGeometry struct {
		FurnitureWidthMm float64 `json:"furnitureWidthMm"`
		SideThicknessMm  float64 `json:"sideThicknessMm"`
	} `json:"declaredGeometry"`
	DeclaredCases []struct {
		ID    string `json:"id"`
		Label string `json:"label"`
		Board struct {
			X       float64 `json:"x"`
			WidthMm float64 `json:"widthMm"`
		} `json:"board"`
		PlacementLocalXMm     float64 `json:"placementLocalXMm"`
		XFormula              string  `json:"xFormula"`
		ExpectedWorldX        float64 `json:"expectedWorldX"`
		ExpectedDepthDeltaMm  float64 `json:"expectedDepthDeltaMm"`
		ExpectedHeightDeltaMm float64 `json:"expectedHeightDeltaMm"`
	} `json:"declaredCases"`
}

func bodyRow(t *testing.T, rows []LayoutHardware) LayoutHardware {
	t.Helper()
	for _, row := range rows {
		if row.ActorMembership == "body" {
			return row
		}
	}
	t.Fatalf("no body row in %+v", rows)
	return LayoutHardware{}
}

func TestKitPlateDeclaredParityFixture(t *testing.T) {
	raw, err := os.ReadFile(filepath.Join("..", "..", "..", "..", "contracts", "fixtures", "kitPlateFaceParity.contract.json"))
	if err != nil {
		t.Fatalf("read fixture: %v", err)
	}
	var fx kitPlateDeclaredFixture
	if err := json.Unmarshal(raw, &fx); err != nil {
		t.Fatalf("decode fixture: %v", err)
	}
	if len(fx.DeclaredCases) == 0 {
		t.Fatal("fixture has no declaredCases")
	}
	g := fx.DeclaredGeometry
	for _, c := range fx.DeclaredCases {
		t.Run(c.ID, func(t *testing.T) {
			board := kitPlateBoard(c.Board.X)
			board.widthMm = c.Board.WidthMm
			hp := kitPlatePlacement()
			hp.RelativePosition.XMm = c.PlacementLocalXMm
			hp.RelativePosition.XFormula = c.XFormula
			labeled := kitPlateCatalog()
			for i := range labeled.Hardware {
				if labeled.Hardware[i].ID == "copa-1" {
					labeled.Hardware[i].DesignParts = []domain.HardwareDesignPart{{ActorMembership: "body", Label: c.Label}}
				}
			}
			got := bodyRow(t, resolveHardwareOrKitToWorld(board, hp, labeled, g.SideThicknessMm, g.FurnitureWidthMm, "hp-declared"))
			base := bodyRow(t, resolveHardwareOrKitToWorld(board, hp, kitPlateCatalog(), g.SideThicknessMm, g.FurnitureWidthMm, "hp-base"))
			if x := got.LocalTransform.TranslationMm[0]; math.Abs(x-c.ExpectedWorldX) > 0.01 {
				t.Fatalf("world x: want %.3f, got %.3f", c.ExpectedWorldX, x)
			}
			if d := got.Transform.TranslationMm[1] - base.Transform.TranslationMm[1]; math.Abs(d-c.ExpectedDepthDeltaMm) > 0.01 {
				t.Fatalf("depth delta: want %.3f, got %.3f", c.ExpectedDepthDeltaMm, d)
			}
			if d := got.Transform.TranslationMm[2] - base.Transform.TranslationMm[2]; math.Abs(d-c.ExpectedHeightDeltaMm) > 0.01 {
				t.Fatalf("height delta: want %.3f, got %.3f", c.ExpectedHeightDeltaMm, d)
			}
		})
	}
}
