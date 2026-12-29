package domain_test

import (
	"encoding/json"
	"slices"
	"testing"

	"github.com/tiagofur/muebles-backend/internal/domain"
)

func number(value float64) *float64 { return &value }

func publishedProduct() domain.CatalogPublicationProduct {
	return domain.CatalogPublicationProduct{
		ProductID: "p", Code: "BJ-60", Name: "Bajo", CategoryID: "c", FurnitureType: "inferior", BaseMode: "none", WidthMm: 600, HeightMm: 720, DepthMm: 560,
		Presets:    []domain.CatalogPublicationMeasures{{WidthMm: 600, HeightMm: 720, DepthMm: 560}},
		Parameters: []domain.CatalogPublicationParameter{{Name: "width", Type: "number", Min: number(300), Max: number(900), DefaultValue: 600.0}},
		Choices:    []domain.CatalogPublicationChoice{{Role: "CUERPO", Kind: "board", Required: true, OptionIDs: []string{"a", "b"}}},
	}
}

func publicationOf(product domain.CatalogPublicationProduct, options ...domain.CatalogPublicationOption) domain.CatalogPublicationContent {
	return domain.CatalogPublicationContent{Manifest: domain.CatalogPublicationManifest{Options: options}, Items: []domain.CatalogPublicationItem{{Product: product}}}
}

// What was sold with one version must stay valid with the next one, or the
// change is a breaking one.
func TestCompareCatalogPublications(t *testing.T) {
	cases := map[string]struct {
		change   func(*domain.CatalogPublicationProduct)
		area     domain.CatalogPublicationArea
		breaking bool
	}{
		"name":          {func(p *domain.CatalogPublicationProduct) { p.Name = "Otro" }, domain.CatalogAreaName, false},
		"category":      {func(p *domain.CatalogPublicationProduct) { p.CategoryID = "d" }, domain.CatalogAreaCategory, false},
		"image":         {func(p *domain.CatalogPublicationProduct) { p.ImageURL = "x.webp" }, domain.CatalogAreaAppearance, false},
		"type":          {func(p *domain.CatalogPublicationProduct) { p.FurnitureType = "superior" }, domain.CatalogAreaFurnitureType, true},
		"default width": {func(p *domain.CatalogPublicationProduct) { p.WidthMm = 700 }, domain.CatalogAreaMeasures, false},
		"new preset": {func(p *domain.CatalogPublicationProduct) {
			p.Presets = append(p.Presets, domain.CatalogPublicationMeasures{WidthMm: 800})
		}, domain.CatalogAreaMeasures, false},
		"renamed preset":   {func(p *domain.CatalogPublicationProduct) { p.Presets[0].Name = "60" }, domain.CatalogAreaMeasures, false},
		"lost preset":      {func(p *domain.CatalogPublicationProduct) { p.Presets = nil }, domain.CatalogAreaMeasures, true},
		"base":             {func(p *domain.CatalogPublicationProduct) { p.BaseMode = "legs" }, domain.CatalogAreaBase, true},
		"wider parameter":  {func(p *domain.CatalogPublicationProduct) { p.Parameters[0].Max = number(1200) }, domain.CatalogAreaParameters, false},
		"new default":      {func(p *domain.CatalogPublicationProduct) { p.Parameters[0].DefaultValue = 500.0 }, domain.CatalogAreaParameters, false},
		"narrow parameter": {func(p *domain.CatalogPublicationProduct) { p.Parameters[0].Max = number(800) }, domain.CatalogAreaParameters, true},
		"new step":         {func(p *domain.CatalogPublicationProduct) { p.Parameters[0].Step = number(50) }, domain.CatalogAreaParameters, true},
		"lost parameter":   {func(p *domain.CatalogPublicationProduct) { p.Parameters = nil }, domain.CatalogAreaParameters, true},
		"optional addition": {func(p *domain.CatalogPublicationProduct) {
			p.Parameters = append(p.Parameters, domain.CatalogPublicationParameter{Name: "x"})
		}, domain.CatalogAreaParameters, false},
		"required addition": {func(p *domain.CatalogPublicationProduct) {
			p.Parameters = append(p.Parameters, domain.CatalogPublicationParameter{Name: "x", Required: true})
		}, domain.CatalogAreaParameters, true},
		"new option":   {func(p *domain.CatalogPublicationProduct) { p.Choices[0].OptionIDs = []string{"c", "b", "a"} }, domain.CatalogAreaChoices, false},
		"lost option":  {func(p *domain.CatalogPublicationProduct) { p.Choices[0].OptionIDs = []string{"a"} }, domain.CatalogAreaChoices, true},
		"lost choice":  {func(p *domain.CatalogPublicationProduct) { p.Choices = nil }, domain.CatalogAreaChoices, true},
		"now optional": {func(p *domain.CatalogPublicationProduct) { p.Choices[0].Required = false }, domain.CatalogAreaChoices, false},
		"optional choice": {func(p *domain.CatalogPublicationProduct) {
			p.Choices = append(p.Choices, domain.CatalogPublicationChoice{Role: "X"})
		}, domain.CatalogAreaChoices, false},
		"required choice": {func(p *domain.CatalogPublicationProduct) {
			p.Choices = append(p.Choices, domain.CatalogPublicationChoice{Role: "X", Required: true})
		}, domain.CatalogAreaChoices, true},
	}
	for name, tc := range cases {
		next := publishedProduct()
		tc.change(&next)
		changes := domain.CompareCatalogPublications(publicationOf(publishedProduct()), publicationOf(next))
		if len(changes) != 1 || changes[0].Kind != domain.CatalogProductChanged || changes[0].Breaking != tc.breaking ||
			!slices.Equal(changes[0].Areas, []domain.CatalogPublicationArea{tc.area}) {
			t.Errorf("%s = %+v", name, changes)
		}
	}
}

func TestCompareCatalogPublicationsProductsAndOptions(t *testing.T) {
	before := publicationOf(publishedProduct(), domain.CatalogPublicationOption{ID: "a", Name: "Blanco", ThicknessMm: 18}, domain.CatalogPublicationOption{ID: "b", Name: "Roble", ThicknessMm: 18})
	// What the database returns compares equal to what was never saved.
	var stored domain.CatalogPublicationContent
	raw, _ := json.Marshal(before)
	if err := json.Unmarshal(raw, &stored); err != nil {
		t.Fatal(err)
	}
	if changes := domain.CompareCatalogPublications(stored, before); len(changes) != 0 {
		t.Fatalf("the same publication changed: %+v", changes)
	}
	other := publishedProduct()
	other.ProductID = "q"
	after := publicationOf(other, domain.CatalogPublicationOption{ID: "a", Name: "Blanco mate", ThicknessMm: 18}, domain.CatalogPublicationOption{ID: "b", Name: "Roble", ThicknessMm: 15})
	got := []string{}
	for _, change := range domain.CompareCatalogPublications(before, after) {
		got = append(got, string(change.Kind)+":"+change.ID)
		if wantBreaking := change.ID == "p" || change.ID == "b"; change.Breaking != wantBreaking {
			t.Errorf("%+v", change)
		}
	}
	if !slices.Equal(got, []string{"product_added:q", "product_removed:p", "option_changed:a", "option_changed:b"}) {
		t.Fatalf("changes = %v", got)
	}
}

func TestCatalogPublicationPage(t *testing.T) {
	first, second := publishedProduct(), publishedProduct()
	second.ProductID, second.CategoryID = "q", "d"
	second.Choices = []domain.CatalogPublicationChoice{{Role: "X", OptionIDs: []string{"z"}}}
	content := publicationOf(first, domain.CatalogPublicationOption{ID: "a"}, domain.CatalogPublicationOption{ID: "z"})
	content.Items = append(content.Items, domain.CatalogPublicationItem{Product: second})
	content.Manifest.Categories = []domain.CatalogPublicationCategory{{ID: "root"}, {ID: "c"}, {ID: "d", ParentID: "root"}}
	page, more, ok := content.Page("", 1)
	if !ok || !more || len(page.Items) != 1 || len(page.Manifest.Options) != 1 || page.Manifest.Options[0].ID != "a" || len(page.Manifest.Categories) != 1 {
		t.Fatalf("first page = %+v", page)
	}
	page, more, ok = content.Page("p", 1)
	if !ok || more || page.Items[0].Product.ProductID != "q" || page.Manifest.Options[0].ID != "z" || len(page.Manifest.Categories) != 2 {
		t.Fatalf("last page = %+v", page)
	}
	if _, _, ok := content.Page("gone", 1); ok {
		t.Fatal("an unknown cursor returned a page")
	}
}
