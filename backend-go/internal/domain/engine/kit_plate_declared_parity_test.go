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

type kitDoorCase struct {
	ID     string                 `json:"id"`
	Label  string                 `json:"label"`
	Pieces []domain.HardwarePiece `json:"pieces"`
	Board  struct {
		X       float64 `json:"x"`
		WidthMm float64 `json:"widthMm"`
	} `json:"board"`
	PlacementLocalXMm     float64 `json:"placementLocalXMm"`
	XFormula              string  `json:"xFormula"`
	ExpectedWorldX        float64 `json:"expectedWorldX"`
	ExpectedWidthDeltaMm  float64 `json:"expectedWidthDeltaMm"`
	ExpectedDepthDeltaMm  float64 `json:"expectedDepthDeltaMm"`
	ExpectedHeightDeltaMm float64 `json:"expectedHeightDeltaMm"`
}

type kitPlateDeclaredFixture struct {
	DeclaredGeometry struct {
		FurnitureWidthMm float64 `json:"furnitureWidthMm"`
		SideThicknessMm  float64 `json:"sideThicknessMm"`
	} `json:"declaredGeometry"`
	DeclaredCases []kitDoorCase `json:"declaredCases"`
	PiecesCases   []kitDoorCase `json:"piecesCases"`
	MovingCases   []kitDoorCase `json:"movingCases"`
}

func actorRow(t *testing.T, rows []LayoutHardware, actor string) LayoutHardware {
	t.Helper()
	for _, row := range rows {
		if row.ActorMembership == actor {
			return row
		}
	}
	t.Fatalf("no %s row in %+v", actor, rows)
	return LayoutHardware{}
}

func loadKitPlateDeclaredFixture(t *testing.T) kitPlateDeclaredFixture {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join("..", "..", "..", "..", "contracts", "fixtures", "kitPlateFaceParity.contract.json"))
	if err != nil {
		t.Fatalf("read fixture: %v", err)
	}
	var fx kitPlateDeclaredFixture
	if err := json.Unmarshal(raw, &fx); err != nil {
		t.Fatalf("decode fixture: %v", err)
	}
	if len(fx.DeclaredCases) == 0 || len(fx.PiecesCases) == 0 || len(fx.MovingCases) == 0 {
		t.Fatal("fixture is missing cases")
	}
	return fx
}

// resolveKitDoorCase resolves the kit with the declaration on one child and
// without it (baseline), returning both rows of that child.
func resolveKitDoorCase(t *testing.T, fx kitPlateDeclaredFixture, c kitDoorCase, childID, actor string) (got, base LayoutHardware) {
	t.Helper()
	board := kitPlateBoard(c.Board.X)
	board.widthMm = c.Board.WidthMm
	hp := kitPlatePlacement()
	hp.RelativePosition.XMm = c.PlacementLocalXMm
	hp.RelativePosition.XFormula = c.XFormula
	declared := kitPlateCatalog()
	for i := range declared.Hardware {
		if declared.Hardware[i].ID == childID {
			declared.Hardware[i].DesignParts = []domain.HardwareDesignPart{{ActorMembership: actor, Label: c.Label}}
			declared.Hardware[i].Pieces = c.Pieces
		}
	}
	g := fx.DeclaredGeometry
	got = actorRow(t, resolveHardwareOrKitToWorld(board, hp, declared, g.SideThicknessMm, g.FurnitureWidthMm, "hp-declared"), actor)
	base = actorRow(t, resolveHardwareOrKitToWorld(board, hp, kitPlateCatalog(), g.SideThicknessMm, g.FurnitureWidthMm, "hp-base"), actor)
	return got, base
}

func assertKitDoorDelta(t *testing.T, got, base LayoutHardware, axis int, want float64) {
	t.Helper()
	if d := got.Transform.TranslationMm[axis] - base.Transform.TranslationMm[axis]; math.Abs(d-want) > 0.01 {
		t.Fatalf("box delta axis %d: want %.3f, got %.3f", axis, want, d)
	}
	if d := got.LocalTransform.TranslationMm[axis] - base.LocalTransform.TranslationMm[axis]; math.Abs(d-want) > 0.01 {
		t.Fatalf("mount delta axis %d: want %.3f, got %.3f", axis, want, d)
	}
}

// Fixed pieces: the declared label (#1719) and the per-side pieces (#1702).
func TestKitPlateDeclaredParityFixture(t *testing.T) {
	fx := loadKitPlateDeclaredFixture(t)
	for _, c := range append(append([]kitDoorCase{}, fx.DeclaredCases...), fx.PiecesCases...) {
		t.Run(c.ID, func(t *testing.T) {
			got, base := resolveKitDoorCase(t, fx, c, "copa-1", "body")
			if x := got.LocalTransform.TranslationMm[0]; math.Abs(x-c.ExpectedWorldX) > 0.01 {
				t.Fatalf("world x: want %.3f, got %.3f", c.ExpectedWorldX, x)
			}
			assertKitDoorDelta(t, got, base, 1, c.ExpectedDepthDeltaMm)
			assertKitDoorDelta(t, got, base, 2, c.ExpectedHeightDeltaMm)
		})
	}
}

// #1702: the part that moves with the door shifts from its mount point and
// keeps the authored placement (OffsetMm) and identity untouched.
func TestKitDoorMovingPartParityFixture(t *testing.T) {
	fx := loadKitPlateDeclaredFixture(t)
	for _, c := range fx.MovingCases {
		t.Run(c.ID, func(t *testing.T) {
			got, base := resolveKitDoorCase(t, fx, c, "brazo-1", "actor:door")
			assertKitDoorDelta(t, got, base, 0, c.ExpectedWidthDeltaMm)
			assertKitDoorDelta(t, got, base, 1, c.ExpectedDepthDeltaMm)
			assertKitDoorDelta(t, got, base, 2, c.ExpectedHeightDeltaMm)
			if got.OffsetMm[0] != base.OffsetMm[0] || got.OffsetMm[1] != base.OffsetMm[1] || got.HardwareID != base.HardwareID {
				t.Fatalf("authored placement changed: %+v vs %+v", got, base)
			}
		})
	}
}

// #1702: each hand draws the model of its own side, even when the part has no
// global model or shape; a side without model falls back to the global one.
func TestKitDoorPieceBindsHingeSideAsset(t *testing.T) {
	catalog := kitPlateCatalog()
	for i := range catalog.Hardware {
		if catalog.Hardware[i].ID == "copa-1" {
			catalog.Hardware[i].PreviewShape = nil
			catalog.Hardware[i].Pieces = []domain.HardwarePiece{
				{Anchor: "left", Asset: &domain.HardwareVisualAssetBinding{AssetID: "skp-left"}},
				{Anchor: "right", Asset: &domain.HardwareVisualAssetBinding{AssetID: "skp-right"}},
			}
		}
	}
	left := kitPlatePlacement()
	left.RelativePosition.XFormula = "PW-20.5"
	if got := actorRow(t, resolveHardwareOrKitToWorld(kitPlateBoard(402), kitPlatePlacement(), catalog, 15, 800, "r"), "body"); got.AssetID != "skp-right" {
		t.Fatalf("right door asset = %q", got.AssetID)
	}
	if got := actorRow(t, resolveHardwareOrKitToWorld(kitPlateBoard(2), left, catalog, 15, 800, "l"), "body"); got.AssetID != "skp-left" {
		t.Fatalf("left door asset = %q", got.AssetID)
	}
	for i := range catalog.Hardware {
		if catalog.Hardware[i].ID == "copa-1" {
			catalog.Hardware[i].VisualAsset = &domain.HardwareVisualAssetBinding{AssetID: "skp-global"}
			catalog.Hardware[i].Pieces[1].Asset = nil
		}
	}
	if got := actorRow(t, resolveHardwareOrKitToWorld(kitPlateBoard(402), kitPlatePlacement(), catalog, 15, 800, "g"), "body"); got.AssetID != "skp-global" {
		t.Fatalf("fallback asset = %q", got.AssetID)
	}
}

// A drawer front shares the FRENTE role but has no hinge side: pieces and
// moving-part offsets do not apply there.
func TestKitDrawerFrontIgnoresHingeSideDeclaration(t *testing.T) {
	resolve := func(label string, pieces []domain.HardwarePiece) LayoutHardware {
		catalog := kitPlateCatalog()
		for i := range catalog.Hardware {
			if catalog.Hardware[i].ID == "brazo-1" {
				catalog.Hardware[i].DesignParts = []domain.HardwareDesignPart{{ActorMembership: "actor:drawer", Label: label}}
				catalog.Hardware[i].Pieces = pieces
			}
		}
		board := kitPlateBoard(402)
		board.placement = string(domain.PlacementFrenteCajon)
		board.optionRole = "FRENTE"
		return actorRow(t, resolveHardwareOrKitToWorld(board, kitPlatePlacement(), catalog, 15, 800, "d"), "actor:drawer")
	}
	offset := &domain.HardwarePieceOffset{X: 5, Y: 136}
	got, base := resolve("pos:min:9:9:9", []domain.HardwarePiece{{Anchor: "right", OffsetMm: offset}}), resolve("", nil)
	for axis := 0; axis < 3; axis++ {
		assertKitDoorDelta(t, got, base, axis, 0)
	}
}
