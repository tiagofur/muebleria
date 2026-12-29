package storage

import (
	"testing"

	"github.com/tiagofur/muebles-backend/internal/domain"
)

// #455: what the design adds or changes inside is named with the ids of the
// store: the list of the factory has no price for it, and it never guesses.
func TestPurchasePriceOfAnAlteredUnit(t *testing.T) {
	price := 400.0
	terms := &purchaseTerms{productIDs: []string{"bj-60"}, book: domain.FactoryPriceTerms{Lines: []domain.FactoryPriceLine{{ProductID: "bj-60", Price: &price}}},
		basis: domain.Catalog{Modules: []domain.Module{{ID: "bj-60", Code: "BJ-60", Name: "Bajo", WidthMm: 600, HeightMm: 720, DepthMm: 560}}}}
	unit := domain.QuoteCatalogUnit{ProductID: "bj-60"}
	removed := &domain.DesignInnerEdits{Hardware: map[string]domain.DesignInnerHardwareChange{"rail": {}}}
	for name, tc := range map[string]struct {
		terms *purchaseTerms
		item  CreateQuoteRevisionItemCommand
		want  domain.QuotePriceGap
	}{
		"plain":             {terms, CreateQuoteRevisionItemCommand{}, ""},
		"changed inside":    {terms, CreateQuoteRevisionItemCommand{InnerEdits: removed}, domain.QuotePriceNeedsFactory},
		"with more":         {terms, CreateQuoteRevisionItemCommand{ExtraHardware: true}, domain.QuotePriceNeedsFactory},
		"without any price": {nil, CreateQuoteRevisionItemCommand{}, domain.QuotePriceNoPurchase},
	} {
		if got, gap := tc.terms.price(unit, tc.item); gap != tc.want || (got != nil) != (tc.want == "") {
			t.Errorf("%s = %v %q want %q", name, got, gap, tc.want)
		}
	}
}
