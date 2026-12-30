package domain

import "slices"

// Contrato: lo que cada mueble de una cotización de tienda le cuesta a la
// tienda y lo que cobra, con las versiones usadas (#455). No cambia nunca.

// QuotePriceGap says why a quoted unit has no price.
type QuotePriceGap string

const (
	// QuotePriceNotInCatalog: the unit is not a product of the catalog in use.
	QuotePriceNotInCatalog QuotePriceGap = "not_in_catalog"
	// QuotePriceNoPurchase: the factory gives the store no price for it.
	QuotePriceNoPurchase QuotePriceGap = "no_purchase_price"
	// QuotePriceNeedsFactory: it has something the list does not cover, such as
	// special measures under a fixed price or changes inside.
	QuotePriceNeedsFactory QuotePriceGap = "needs_factory_quote"
	// QuotePriceOtherCurrency: the prices it depends on are in another currency.
	QuotePriceOtherCurrency QuotePriceGap = "other_currency"
	// QuotePriceNoRetail: the store has not said how it sets its prices.
	QuotePriceNoRetail QuotePriceGap = "no_retail_prices"
)

// QuoteUnitPrice is one active unit. A nil price has its reason.
type QuoteUnitPrice struct {
	FurnitureInstanceID string
	Purchase            *float64
	PurchaseMissing     QuotePriceGap
	ListPrice           *float64
	Price               *float64
	PriceMissing        QuotePriceGap
	Fixed               bool
	PromotionName       string
	PromotionPercent    float64
}

// QuotePurchaseDecision is the version of the factory's prices.
type QuotePurchaseDecision struct {
	PolicyID         string
	Version          int64
	Currency         string
	TaxIncluded      bool
	VisibleToSellers bool
}

// QuoteRetailDecision is the version of the store's prices.
type QuoteRetailDecision struct {
	PolicyID    string
	Version     int64
	Currency    string
	TaxPercent  float64
	TaxIncluded bool
}

// QuotePrices is private to the store. Purchase and Retail are nil when that
// side had decided nothing.
type QuotePrices struct {
	RelationshipID string
	Purchase       *QuotePurchaseDecision
	Retail         *QuoteRetailDecision
	Units          []QuoteUnitPrice
}

// PurchaseTotal and RetailTotal add the units. Nil when one has no price: a
// part is never shown as the whole.
func (p QuotePrices) PurchaseTotal() *float64 {
	return totalOf(p.Units, func(unit QuoteUnitPrice) *float64 { return unit.Purchase })
}

func (p QuotePrices) RetailTotal() *float64 {
	return totalOf(p.Units, func(unit QuoteUnitPrice) *float64 { return unit.Price })
}

func totalOf(units []QuoteUnitPrice, price func(QuoteUnitPrice) *float64) *float64 {
	if len(units) == 0 {
		return nil
	}
	total := 0.0
	for _, unit := range units {
		value := price(unit)
		if value == nil {
			return nil
		}
		total = roundCents(total + *value)
	}
	return &total
}

// ProjectRetailSale is what a store would charge now for a project (#455).
type ProjectRetailSale struct {
	// Total is nil when a line has no price: its quote would not use the retail
	// prices either.
	Total *float64
	// Lines is what each line charges with all its units.
	Lines map[string]float64
}

// NewProjectRetailSale adds up one priced unit per line, by the same rule as
// WithRetailPrices: all of the project or nothing, plus its fixed labor.
func NewProjectRetailSale(project Project, currency string, units []QuoteUnitPrice) *ProjectRetailSale {
	price := make(map[string]*float64, len(units))
	for _, unit := range units {
		price[unit.FurnitureInstanceID] = unit.Price
	}
	total, lines := 0.0, make(map[string]float64, len(project.Items))
	for _, line := range project.Items {
		unit := price[line.ID]
		if unit == nil || currency != project.Currency {
			return &ProjectRetailSale{}
		}
		lines[line.ID] = roundCents(*unit * float64(line.Quantity))
		total = roundCents(total + lines[line.ID])
	}
	if len(lines) == 0 {
		return &ProjectRetailSale{}
	}
	total += project.LaborFixedCost
	return &ProjectRetailSale{Total: &total, Lines: lines}
}

// WithoutPurchase is what a person who may not see what the store pays gets.
// No reason of the retail price reveals more than that there is none.
func (p QuotePrices) WithoutPurchase() QuotePrices {
	p.Purchase = nil
	p.Units = slices.Clone(p.Units)
	for i := range p.Units {
		p.Units[i].Purchase, p.Units[i].PurchaseMissing = nil, ""
	}
	return p
}

// PublishesMeasures reports whether the product is offered with these measures.
func (p CatalogPublicationProduct) PublishesMeasures(dims *ItemCustomDims) bool {
	if dims == nil || *dims == (ItemCustomDims{WidthMm: p.WidthMm, HeightMm: p.HeightMm, DepthMm: p.DepthMm}) {
		return true
	}
	return slices.ContainsFunc(p.Presets, func(preset CatalogPublicationMeasures) bool {
		return *dims == ItemCustomDims{WidthMm: preset.WidthMm, HeightMm: preset.HeightMm, DepthMm: preset.DepthMm}
	})
}
