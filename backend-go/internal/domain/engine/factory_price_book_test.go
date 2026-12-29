package engine

import (
	"encoding/json"
	"errors"
	"reflect"
	"testing"

	"github.com/tiagofur/muebles-backend/internal/domain"
)

var noEdges = []domain.EdgeAssignment{{Side: "L1"}, {Side: "L2"}, {Side: "W1"}, {Side: "W2"}}

func factoryPriceCatalog() domain.Catalog {
	return domain.Catalog{
		Materials: []domain.MaterialBoard{
			{ID: "white", Code: "BLA", Name: "Blanco", WidthMm: 1000, LengthMm: 1000, ThicknessMm: 18, BoardPrice: 100, CostPerM2: 100, Active: true},
			{ID: "oak", Code: "ROB", Name: "Roble", WidthMm: 1000, LengthMm: 1000, ThicknessMm: 18, BoardPrice: 300, CostPerM2: 300, Active: true},
		},
		Hardware:     []domain.Hardware{{ID: "leg", Code: "PAT", Name: "Pata", CostPerUnit: 10, Active: true}},
		OptionGroups: []domain.OptionGroup{{ID: "g", Code: "CUERPO", Name: "Cuerpo", Kind: "board", Required: true, OptionIDs: []string{"white", "oak"}}},
		Categories:   []domain.ModuleCategory{{ID: "c", Name: "Bajos"}},
		Components: []domain.Component{{ID: "shelf", Code: "ENT", Name: "Entrepaño", LengthMm: 1000, WidthMm: 1000, ThicknessMm: 18,
			LengthFormula: "PW + 400", WidthFormula: "1000", OptionRoles: []string{"CUERPO"}, DefaultEdges: noEdges, Active: true}},
		Structures: []domain.Structure{{ID: "body", Code: "CUE", Name: "Cuerpo", Components: []domain.ComponentInstance{{ComponentID: "shelf", Quantity: 1}}, Active: true}},
		Modules: []domain.Module{
			{ID: "a", Code: "A", Name: "Mueble A", StructureID: "body", WidthMm: 600, HeightMm: 720, DepthMm: 560, BaseLaborCost: 50,
				Presets:       []domain.DimensionPreset{{ID: "p", WidthMm: 800, HeightMm: 720, DepthMm: 560}},
				HardwareLines: []domain.HardwareLine{{ID: "h", HardwareID: "leg", Quantity: 4}}},
			{ID: "b", Code: "B", Name: "Mueble B", WidthMm: 600, HeightMm: 720, DepthMm: 560,
				BoardParts: []domain.BoardPart{{ID: "b1", Code: "L", Description: "Lateral", Quantity: 1, LengthMm: 1000, WidthMm: 1000, OptionRole: "CUERPO", Edges: noEdges}}},
			{ID: "private", Code: "X", Name: "Sin publicar"},
		},
	}
}

func money(value float64) *float64 { return &value }

func TestFactoryUnitPrice(t *testing.T) {
	basis := FactoryPriceBasis(factoryPriceCatalog(), []string{"a", "b"})
	if len(basis.Modules) != 2 || basis.Categories != nil {
		t.Fatalf("basis = %+v", basis)
	}
	terms := domain.FactoryPriceTerms{Factor: money(1.5), Lines: []domain.FactoryPriceLine{{ProductID: "b", Price: money(999)}}}
	item := func(module, board string, dims *domain.ItemCustomDims) domain.ProjectItem {
		return domain.ProjectItem{ModuleID: module, Quantity: 7, DimsAuthoritative: true, CustomDims: dims, OptionChoices: map[string]string{"CUERPO": board}}
	}
	base, preset, special := &domain.ItemCustomDims{WidthMm: 600, HeightMm: 720, DepthMm: 560}, &domain.ItemCustomDims{WidthMm: 800, HeightMm: 720, DepthMm: 560}, &domain.ItemCustomDims{WidthMm: 650, HeightMm: 720, DepthMm: 560}
	for name, tc := range map[string]struct {
		item        domain.ProjectItem
		price, cost float64
		err         error
	}{
		// (100 of board + 40 of hardware) × 1.5 + 50 of labor, for one unit.
		"by factor":              {item("a", "white", base), 260, 190, nil},
		"another option":         {item("a", "oak", base), 560, 390, nil},
		"special measure":        {item("a", "white", special), 267.5, 195, nil},
		"fixed":                  {item("b", "oak", nil), 999, 300, nil},
		"fixed, special measure": {item("b", "oak", special), 0, 0, ErrFactoryPriceSpecialMeasures},
	} {
		price, cost, err := FactoryUnitPrice(basis, terms, tc.item)
		if price != tc.price || cost != tc.cost || !errors.Is(err, tc.err) {
			t.Errorf("%s = %v (cost %v) %v", name, price, cost, err)
		}
	}
	terms.Lines = append(terms.Lines, domain.FactoryPriceLine{ProductID: "a", Price: money(10)})
	if price, _, err := FactoryUnitPrice(basis, terms, item("a", "white", preset)); err != nil || price != 10 {
		t.Errorf("fixed, published size = %v %v", price, err)
	}
	terms = domain.FactoryPriceTerms{}
	if _, _, err := FactoryUnitPrice(basis, terms, item("a", "white", base)); !errors.Is(err, ErrFactoryPriceNoRule) {
		t.Errorf("without a rule = %v", err)
	}
}

func TestReviewFactoryPrices(t *testing.T) {
	catalog := factoryPriceCatalog()
	published, issues, err := BuildCatalogPublication(catalog, []string{"a", "b"})
	if err != nil || len(issues) != 0 {
		t.Fatalf("publication: %+v %v", issues, err)
	}
	review := func(catalog domain.Catalog, terms domain.FactoryPriceTerms) ([]domain.FactoryPriceExample, []string) {
		t.Helper()
		examples, issues, err := ReviewFactoryPrices(FactoryPriceBasis(catalog, []string{"a", "b"}), published, terms)
		if err != nil {
			t.Fatal(err)
		}
		codes := []string{}
		for _, issue := range issues {
			codes = append(codes, string(issue.Code)+":"+issue.ProductID+issue.OptionName)
		}
		return examples, codes
	}
	terms := domain.FactoryPriceTerms{Factor: money(1.5), Lines: []domain.FactoryPriceLine{{ProductID: "b", Price: money(80)}}}
	examples, codes := review(catalog, terms)
	if len(codes) != 0 || len(examples) != 2 || examples[0].Price != 260 || examples[0].BelowCost() || examples[1].Price != 80 || !examples[1].BelowCost() {
		t.Fatalf("review = %+v %v", examples, codes)
	}
	// What is frozen gives the same prices after a round trip.
	raw, err := json.Marshal(FactoryPriceBasis(catalog, []string{"a", "b"}))
	if err != nil {
		t.Fatal(err)
	}
	var frozen domain.Catalog
	if err := json.Unmarshal(raw, &frozen); err != nil {
		t.Fatal(err)
	}
	if again, codes := review(frozen, terms); !reflect.DeepEqual(again, examples) || len(codes) != 0 {
		t.Fatalf("frozen = %+v %v", again, codes)
	}

	for name, tc := range map[string]struct {
		change func(*domain.Catalog, *domain.FactoryPriceTerms)
		want   []string
	}{
		"dearer board": {func(c *domain.Catalog, _ *domain.FactoryPriceTerms) {
			c.Materials[0].CostPerM2, c.Materials[0].BoardPrice = 500, 500
		}, []string{}},
		"other recipe": {func(c *domain.Catalog, _ *domain.FactoryPriceTerms) { c.Modules[0].HardwareLines[0].Quantity = 6 }, []string{"product_changed:a"}},
		"deleted":      {func(c *domain.Catalog, _ *domain.FactoryPriceTerms) { c.Modules = c.Modules[1:] }, []string{"product_changed:a"}},
		"option gone":  {func(c *domain.Catalog, _ *domain.FactoryPriceTerms) { c.Materials[1].Active = false }, []string{"option_missing:Roble"}},
		"no rule":      {func(_ *domain.Catalog, t *domain.FactoryPriceTerms) { t.Factor = nil }, []string{"no_rule:a"}},
		"not published": {func(_ *domain.Catalog, t *domain.FactoryPriceTerms) {
			t.Lines = append(t.Lines, domain.FactoryPriceLine{ProductID: "private", Price: money(1)})
		}, []string{"not_in_catalog:private"}},
		"costs not loaded": {func(c *domain.Catalog, _ *domain.FactoryPriceTerms) {
			c.Materials[0].CostPerM2, c.Materials[0].BoardPrice, c.Hardware[0].CostPerUnit, c.Modules[0].BaseLaborCost = 0, 0, 0, 0
		}, []string{"zero_price:a"}},
	} {
		changed, terms := factoryPriceCatalog(), domain.FactoryPriceTerms{Factor: money(1.5), Lines: []domain.FactoryPriceLine{{ProductID: "b", Price: money(80)}}}
		tc.change(&changed, &terms)
		if _, codes := review(changed, terms); !reflect.DeepEqual(codes, tc.want) {
			t.Errorf("%s = %v want %v", name, codes, tc.want)
		}
	}
}
