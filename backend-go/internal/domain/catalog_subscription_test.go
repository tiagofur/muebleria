package domain

import (
	"math"
	"strings"
	"testing"
)

func TestStoreCatalogOverlayNormalized(t *testing.T) {
	price := func(value float64) *float64 { return &value }
	order := func(value int) *int { return &value }
	out, ok := StoreCatalogOverlay{DisplayName: "  Roma ", RetailPrice: price(10.006), RetailCurrency: "MXN", SortOrder: order(0)}.Normalized()
	if !ok || out.DisplayName != "Roma" || *out.RetailPrice != 10.01 {
		t.Fatalf("normalized = %+v %v", out, ok)
	}
	if _, ok := (StoreCatalogOverlay{}).Normalized(); !ok {
		t.Fatal("going back to the factory's data was refused")
	}
	for name, overlay := range map[string]StoreCatalogOverlay{
		"a long name":              {DisplayName: strings.Repeat("ñ", 201)},
		"a negative order":         {SortOrder: order(-1)},
		"a price without currency": {RetailPrice: price(1)},
		"a currency without price": {RetailCurrency: "MXN"},
		"a negative price":         {RetailPrice: price(-1), RetailCurrency: "MXN"},
		"an unknown currency":      {RetailPrice: price(1), RetailCurrency: "pesos"},
		"not a number":             {RetailPrice: price(math.NaN()), RetailCurrency: "MXN"},
	} {
		if _, ok := overlay.Normalized(); ok {
			t.Errorf("%s was accepted", name)
		}
	}
}

func TestArrangeStoreCatalog(t *testing.T) {
	content := CatalogPublicationContent{}
	for _, id := range []string{"a", "b", "c", "d"} {
		content.Items = append(content.Items, CatalogPublicationItem{Product: CatalogPublicationProduct{ProductID: id}})
	}
	first := 1
	overlays := map[string]StoreCatalogOverlay{"c": {SortOrder: &first}, "b": {Hidden: true}, "gone": {Hidden: true}}
	ids := func(includeHidden bool) (out string) {
		for _, item := range ArrangeStoreCatalog(content, overlays, includeHidden).Items {
			out += item.Product.ProductID
		}
		return out
	}
	if ids(false) != "cad" || ids(true) != "cabd" || content.Items[0].Product.ProductID != "a" {
		t.Fatalf("arranged = %s, %s", ids(false), ids(true))
	}
}
