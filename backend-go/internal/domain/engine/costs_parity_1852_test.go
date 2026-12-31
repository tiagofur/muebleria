package engine

import (
	"encoding/json"
	"math"
	"os"
	"path/filepath"
	"reflect"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/tiagofur/muebles-backend/internal/domain"
)

// #1852 — costos y medidas idénticos en la web y en el servidor. Autoridad
// única: contracts/costsParity1852.contract.json. El espejo TS vive en
// packages/domain/src/costsParity1852.contract.test.ts.

type costsParityCase struct {
	Name             string `json:"name"`
	WithoutStructure bool   `json:"withoutStructure"`
	Agregado         struct {
		WidthMm          int     `json:"widthMm"`
		HeightMm         int     `json:"heightMm"`
		DepthMm          int     `json:"depthMm"`
		VariantNominalMm float64 `json:"variantNominalMm"`
	} `json:"agregado"`
	Instance struct {
		Quantity        int    `json:"quantity"`
		WidthFormula    string `json:"widthFormula"`
		HeightFormula   string `json:"heightFormula"`
		DepthFormula    string `json:"depthFormula"`
		LayoutDirection string `json:"layoutDirection"`
	} `json:"instance"`
	Part struct {
		LengthFormula    string  `json:"lengthFormula"`
		WidthFormula     string  `json:"widthFormula"`
		LengthRuleFactor float64 `json:"lengthRuleFactor"`
	} `json:"part"`
	ExpectedParts []struct {
		LengthMm float64 `json:"lengthMm"`
		WidthMm  float64 `json:"widthMm"`
	} `json:"expectedParts"`
	ExpectedNotices []string `json:"expectedNotices"`
}

type costsParityFixture struct {
	Formulas []struct {
		Formula  string         `json:"formula"`
		Dims     map[string]int `json:"dims"`
		Expected int            `json:"expected"`
		Error    bool           `json:"error"`
	} `json:"formulas"`
	Module struct {
		WidthMm            int `json:"widthMm"`
		HeightMm           int `json:"heightMm"`
		DepthMm            int `json:"depthMm"`
		CarcassThicknessMm int `json:"carcassThicknessMm"`
		FrontThicknessMm   int `json:"frontThicknessMm"`
	} `json:"module"`
	Cases          []costsParityCase `json:"cases"`
	HingeException struct {
		DoorHeightMm             int     `json:"doorHeightMm"`
		ExceptionHinges          int     `json:"exceptionHinges"`
		ExpectedHinges           float64 `json:"expectedHinges"`
		ExpectedWithoutException float64 `json:"expectedWithoutException"`
	} `json:"hingeException"`
	FrozenQuote struct {
		MarginFactor  float64 `json:"marginFactor"`
		ItemQuantity  int     `json:"itemQuantity"`
		ProfileDemand []struct {
			HardwareID string  `json:"hardwareId"`
			Quantity   float64 `json:"quantity"`
		} `json:"profileDemand"`
		HardwareCostPerUnit       float64 `json:"hardwareCostPerUnit"`
		ExpectedDemandInSalePrice float64 `json:"expectedDemandInSalePrice"`
	} `json:"frozenQuote"`
}

func loadCostsParity(t *testing.T) costsParityFixture {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join("..", "..", "..", "..", "contracts", "costsParity1852.contract.json"))
	if err != nil {
		t.Fatalf("read fixture: %v", err)
	}
	var f costsParityFixture
	if err := json.Unmarshal(raw, &f); err != nil {
		t.Fatalf("decode fixture: %v", err)
	}
	return f
}

var costsParityChoices = map[string]string{"CUERPO": "mat-cuerpo", "FRENTE": "mat-frente", "BISAGRA": "hw-bisagra"}

func costsParityBuild(f costsParityFixture, c *costsParityCase) (domain.Module, domain.Catalog) {
	edges := []domain.EdgeAssignment{{Side: "L1"}, {Side: "L2"}, {Side: "W1"}, {Side: "W2"}}
	board := func(id string, placement domain.ComponentPlacement, role, length, width string) domain.Component {
		return domain.Component{
			ID: id, Code: id, Name: id, Placement: placement, GeometryKind: "rectangular_board",
			LengthMm: 500, WidthMm: 500, ThicknessMm: 18, LengthFormula: length, WidthFormula: width,
			OptionRoles: []string{role}, DefaultEdges: edges, Active: true,
		}
	}
	material := func(id string, thickness int) domain.MaterialBoard {
		return domain.MaterialBoard{ID: id, Code: id, Name: id, WidthMm: 1830, LengthMm: 2440, ThicknessMm: thickness, BoardPrice: 100, CostPerM2: 100, Active: true}
	}
	length, width := "PH", "PW"
	if c != nil {
		length, width = c.Part.LengthFormula, c.Part.WidthFormula
	}
	module := domain.Module{
		ID: "mod", Code: "MOD", Name: "Mueble", StructureID: "st", BaseMode: baseModeNone,
		WidthMm: f.Module.WidthMm, HeightMm: f.Module.HeightMm, DepthMm: f.Module.DepthMm,
	}
	catalog := domain.Catalog{
		Structures: []domain.Structure{{ID: "st", Code: "ST", Name: "Cuerpo", Active: true, Components: []domain.ComponentInstance{{ComponentID: "lateral", Quantity: 1}}}},
		Components: []domain.Component{
			board("lateral", domain.PlacementLateralIzquierdo, "CUERPO", "PH", "PD"),
			board("pieza", domain.PlacementInterno, "FRENTE", length, width),
			board("puerta", domain.PlacementPuerta, "FRENTE", strconv.Itoa(f.HingeException.DoorHeightMm), "400"),
		},
		Materials: []domain.MaterialBoard{material("mat-cuerpo", f.Module.CarcassThicknessMm), material("mat-frente", f.Module.FrontThicknessMm)},
		Hardware: []domain.Hardware{
			{ID: "hw-bisagra", Code: "BIS", Name: "Bisagra", Unit: "piece", CostPerUnit: 1, Active: true},
			{ID: "hw-prof", Code: "PRF", Name: "Minifix", Unit: "piece", CostPerUnit: f.FrozenQuote.HardwareCostPerUnit, Active: true},
		},
	}
	if c != nil {
		inst := domain.ComponentInstance{ComponentID: "pieza", Quantity: 1}
		if factor := c.Part.LengthRuleFactor; factor > 0 {
			inst.Overrides = &domain.ComponentInstanceOverrides{LengthRule: &domain.AssemblyDimensionRule{
				Source: "selected_variant", VariantSetID: "set-1", Multiplier: &factor,
			}}
		}
		agr := domain.Agregado{
			ID: "agr", Code: "AGR-1", Name: "Agregado", Active: true,
			WidthMm: c.Agregado.WidthMm, HeightMm: c.Agregado.HeightMm, DepthMm: c.Agregado.DepthMm,
			Components: []domain.ComponentInstance{inst},
		}
		if c.Agregado.VariantNominalMm > 0 {
			agr.VariantSets = []domain.AgregadoVariantSet{{ID: "set-1", Dimension: "depth", Variants: []domain.ProductVariant{{HardwareID: "hw-x", NominalDimensionMm: c.Agregado.VariantNominalMm}}}}
		}
		catalog.Agregados = []domain.Agregado{agr}
		module.Agregados = []domain.ModuleAgregadoInstance{{
			ID: "inst-1", AgregadoID: "agr", Quantity: c.Instance.Quantity, LayoutDirection: c.Instance.LayoutDirection,
			Dimensions: &domain.AgregadoDimensions{WidthFormula: c.Instance.WidthFormula, HeightFormula: c.Instance.HeightFormula, DepthFormula: c.Instance.DepthFormula},
		}}
	}
	if c != nil && c.WithoutStructure {
		module.StructureID = ""
	}
	catalog.Modules = []domain.Module{module}
	return module, catalog
}

func TestCostsParity1852_Formulas(t *testing.T) {
	for _, c := range loadCostsParity(t).Formulas {
		dims := formulaDims{W: c.Dims["W"], H: c.Dims["H"], D: c.Dims["D"], PW: c.Dims["PW"], PH: c.Dims["PH"], PD: c.Dims["PD"], T: c.Dims["T"]}
		got, err := evaluatePartFormula(c.Formula, dims)
		if c.Error {
			if err == nil {
				t.Errorf("%s = %d, want error", c.Formula, got)
			}
			continue
		}
		if err != nil || got != c.Expected {
			t.Errorf("%s = %d (%v), want %d", c.Formula, got, err, c.Expected)
		}
	}
}

func TestCostsParity1852_ComposedParts(t *testing.T) {
	f := loadCostsParity(t)
	for i := range f.Cases {
		c := f.Cases[i]
		t.Run(c.Name, func(t *testing.T) {
			module, catalog := costsParityBuild(f, &c)
			bom, err := ResolveBomWithContext(module, costsParityChoices, catalog, nil, "", nil, nil)
			if err != nil {
				t.Fatalf("resolve: %v", err)
			}
			got := [][2]float64{}
			for _, part := range bom.BoardParts {
				if strings.Contains(part.ID, "pieza-copy-") {
					got = append(got, [2]float64{part.LengthMm, part.WidthMm})
				}
			}
			want := [][2]float64{}
			for _, p := range c.ExpectedParts {
				want = append(want, [2]float64{p.LengthMm, p.WidthMm})
			}
			if !reflect.DeepEqual(got, want) {
				t.Errorf("parts = %v, want %v", got, want)
			}
			if len(bom.Notices)+len(c.ExpectedNotices) > 0 && !reflect.DeepEqual(bom.Notices, c.ExpectedNotices) {
				t.Errorf("notices = %q, want %q", bom.Notices, c.ExpectedNotices)
			}

			if c.WithoutStructure {
				return // su layout publica ensambles y rechazos (#1493/#1564), no tableros
			}
			// Lo dibujado es lo que se corta.
			layout, err := resolveLayoutBoards(module, catalog, LayoutDims{WidthMm: module.WidthMm, HeightMm: module.HeightMm, DepthMm: module.DepthMm}, costsParityChoices, resolveOptions{})
			if err != nil {
				t.Fatalf("layout: %v", err)
			}
			drawn := [][2]float64{}
			for _, b := range layout {
				if strings.Contains(b.id, "pieza-copy-") {
					drawn = append(drawn, [2]float64{b.lengthMm, b.widthMm})
				}
			}
			if !reflect.DeepEqual(drawn, want) {
				t.Errorf("layout = %v, want %v", drawn, want)
			}
		})
	}
}

// #1857: la puerta de un agregado que declara los 18 mm de su tablero va en el
// mismo plano que la misma puerta puesta directo en el mueble (TS: y = PD).
func TestAgregadoDoorSitsOnTheFurnitureFront_1857(t *testing.T) {
	f := loadCostsParity(t)
	module, catalog := costsParityBuild(f, nil)
	module.Components = []domain.ComponentInstance{{ComponentID: "puerta", Quantity: 1}}
	module.Agregados = []domain.ModuleAgregadoInstance{{ID: "i", AgregadoID: "agr", Quantity: 1}}
	catalog.Agregados = []domain.Agregado{{
		ID: "agr", Code: "AGR", Name: "Puerta", Active: true, WidthMm: 600, HeightMm: 900, DepthMm: 18,
		Components: []domain.ComponentInstance{{ComponentID: "puerta", Quantity: 1}},
	}}
	boards, err := resolveLayoutBoards(module, catalog, LayoutDims{WidthMm: module.WidthMm, HeightMm: module.HeightMm, DepthMm: module.DepthMm}, costsParityChoices, resolveOptions{})
	if err != nil {
		t.Fatalf("layout: %v", err)
	}
	planes := []float64{}
	for _, b := range boards {
		if strings.Contains(b.id, "puerta") {
			planes = append(planes, b.y)
		}
	}
	if len(planes) != 2 || planes[0] != planes[1] || planes[0] != float64(module.DepthMm) {
		t.Fatalf("door planes = %v, want both at %d", planes, module.DepthMm)
	}
}

func TestAgregadosWithoutStructureNeedTheFurnitureSize_1857(t *testing.T) {
	f := loadCostsParity(t)
	c := f.Cases[0]
	c.WithoutStructure = true
	module, catalog := costsParityBuild(f, &c)
	module.WidthMm, module.HeightMm, module.DepthMm = 0, 0, 0
	if _, err := ResolveBomWithContext(module, costsParityChoices, catalog, nil, "", nil, nil); err == nil || !strings.Contains(err.Error(), "medidas externas") {
		t.Fatalf("err = %v, want the missing size by name", err)
	}
}

func TestCostsParity1852_HingeException(t *testing.T) {
	f := loadCostsParity(t)
	module, catalog := costsParityBuild(f, nil)
	module.Components = []domain.ComponentInstance{{ComponentID: "puerta", Quantity: 1}}
	hinges := func() float64 {
		bom, err := ResolveBomWithContext(module, costsParityChoices, catalog, nil, "", nil, nil)
		if err != nil {
			t.Fatalf("resolve: %v", err)
		}
		for _, line := range bom.HardwareLines {
			if line.HardwareID == "hw-bisagra" {
				return line.Quantity
			}
		}
		return 0
	}
	if got := hinges(); got != f.HingeException.ExpectedWithoutException {
		t.Errorf("without exception = %g, want %g", got, f.HingeException.ExpectedWithoutException)
	}
	catalog.ConstructionPolicy = &domain.FactoryConstructionPolicy{ComponentOverrides: map[string]*domain.ComponentConstructionOverride{
		"puerta": {HingeDemand: &domain.HingeDemandPolicy{Bands: []domain.HingeDemandBand{{UpToHeightMm: 2400, Hinges: f.HingeException.ExceptionHinges}}}},
	}}
	if got := hinges(); got != f.HingeException.ExpectedHinges {
		t.Errorf("with exception = %g, want %g", got, f.HingeException.ExpectedHinges)
	}
}

func TestCostsParity1852_NoInventedDims(t *testing.T) {
	f := loadCostsParity(t)
	module, catalog := costsParityBuild(f, nil)
	module.StructureID, module.WidthMm, module.HeightMm, module.DepthMm = "", 0, 0, 0
	module.BaseMode = baseModePlinthBoard
	choices := map[string]string{"ZOCLO": "mat-cuerpo", "BISAGRA": "hw-bisagra"}
	if _, err := ResolveBomWithContext(module, choices, catalog, nil, "", nil, nil); err == nil || !strings.Contains(err.Error(), "medidas externas") {
		t.Fatalf("a plinth without a declared width must fail by name, got %v", err)
	}
	module.BaseMode = baseModeNone
	module.HardwareLines = []domain.HardwareLine{{ID: "l", Quantity: 2, OptionRole: "BISAGRA"}}
	bom, err := ResolveBomWithContext(module, choices, catalog, nil, "", nil, nil)
	if err != nil || len(bom.HardwareLines) != 1 {
		t.Fatalf("nothing depends on the measure: want 1 line, got %v (%v)", bom.HardwareLines, err)
	}
}

func TestCostsParity1852_FrozenPriceEqualsPreview(t *testing.T) {
	f := loadCostsParity(t)
	_, catalog := costsParityBuild(f, nil)
	project := domain.Project{
		ID: "p", Status: domain.StatusDraft, MarginFactor: f.FrozenQuote.MarginFactor,
		Items: []domain.ProjectItem{{ID: "i", ModuleID: "mod", Quantity: f.FrozenQuote.ItemQuantity, OptionChoices: costsParityChoices}},
	}
	demand := [][]HardwareProfileDemandLine{{}}
	for _, line := range f.FrozenQuote.ProfileDemand {
		demand[0] = append(demand[0], HardwareProfileDemandLine{HardwareID: line.HardwareID, Quantity: line.Quantity})
	}
	preview, err := CalcProjectBreakdownWithProfileDemand(project, catalog, demand)
	if err != nil {
		t.Fatalf("preview: %v", err)
	}
	at := time.Date(2026, 12, 24, 0, 0, 0, 0, time.UTC)
	closed, err := TransitionProjectStatus(project, domain.StatusQuoted, catalog, demand, at)
	if err != nil {
		t.Fatalf("close: %v", err)
	}
	if !reflect.DeepEqual(closed.PriceSnapshot.Breakdown, preview) {
		t.Errorf("frozen = %+v, want the preview %+v", closed.PriceSnapshot.Breakdown, preview)
	}
	if got := closed.PriceSnapshot.HardwareCostPerUnit["hw-prof"]; got != f.FrozenQuote.HardwareCostPerUnit {
		t.Errorf("frozen unit price = %g, want %g", got, f.FrozenQuote.HardwareCostPerUnit)
	}
	without, err := CaptureQuoteSnapshot(project, catalog, nil, at)
	if err != nil {
		t.Fatalf("capture: %v", err)
	}
	if diff := preview.SalePrice - without.Breakdown.SalePrice; math.Abs(diff-f.FrozenQuote.ExpectedDemandInSalePrice) > 1e-9 {
		t.Errorf("demand in sale price = %g, want %g", diff, f.FrozenQuote.ExpectedDemandInSalePrice)
	}
}

func TestPlacementDemandOrderIsStable_1852(t *testing.T) {
	module := domain.Module{ID: "m", Code: "M", Name: "M"}
	catalog := domain.Catalog{}
	var placements []domain.HardwarePlacement
	for _, id := range []string{"h", "c", "a", "g", "b", "e", "d", "f"} {
		catalog.Hardware = append(catalog.Hardware, domain.Hardware{ID: id, Code: id, Name: id, Active: true})
		placements = append(placements, domain.HardwarePlacement{HardwareID: id})
	}
	module.Components = []domain.ComponentInstance{{ComponentID: "c1", Quantity: 1, Overrides: &domain.ComponentInstanceOverrides{HardwarePlacements: placements}}}
	for range 20 {
		_, lines, err := collectPlacementHardwareDemand(module, catalog, nil, false)
		if err != nil {
			t.Fatal(err)
		}
		got := ""
		for _, l := range lines {
			got += l.HardwareID
		}
		if got != "abcdefgh" {
			t.Fatalf("order = %s, want abcdefgh", got)
		}
	}
}
