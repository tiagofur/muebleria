package domain

import (
	"math"
	"slices"
	"strings"
	"time"
	"unicode/utf8"
)

// Contrato: precios al público de una tienda sobre los muebles de su fábrica
// (#455). La fábrica no los ve.

// StoreRetailMarkup is the markup of one product in place of the general one.
type StoreRetailMarkup struct {
	ProductID     string  `json:"product_id"`
	MarkupPercent float64 `json:"markup_percent"`
}

// StorePromotion lowers prices between two moments. Without products it
// applies to all of them.
type StorePromotion struct {
	Name            string    `json:"name"`
	DiscountPercent float64   `json:"discount_percent"`
	StartsAt        time.Time `json:"starts_at"`
	EndsAt          time.Time `json:"ends_at"`
	ProductIDs      []string  `json:"product_ids"`
}

func (p StorePromotion) applies(productID string, at time.Time) bool {
	return !at.Before(p.StartsAt) && at.Before(p.EndsAt) && (len(p.ProductIDs) == 0 || slices.Contains(p.ProductIDs, productID))
}

// StoreRetailTerms is how a store gets its prices from what it pays.
type StoreRetailTerms struct {
	Currency      string
	MarkupPercent float64
	Products      []StoreRetailMarkup
	Promotions    []StorePromotion
	// Rounding: a calculated price goes up to a multiple of it.
	Rounding float64
	// TaxPercent and TaxIncluded say how the store shows its prices.
	TaxPercent  float64
	TaxIncluded bool
	// The discount each position may give by itself. Administration has no limit.
	SellerDiscountPercent  float64
	ManagerDiscountPercent float64
	// EffectiveFrom nil means from now.
	EffectiveFrom *time.Time
}

// StoreRetailPolicy is one version of those terms.
type StoreRetailPolicy struct {
	StoreRetailTerms
	ID        string
	FactoryID string
	Version   int64
	State     PartnerPriceState
	CreatedAt time.Time
}

// StoreRetailGap says why a product has no price to the public.
type StoreRetailGap string

const (
	// StoreRetailNoPurchasePrice: the factory gives no price and the store fixed none.
	StoreRetailNoPurchasePrice StoreRetailGap = "no_purchase_price"
	// StoreRetailOtherCurrency: the price it depends on is in another currency.
	StoreRetailOtherCurrency StoreRetailGap = "other_currency"
)

// StoreRetailInput is what is known of a product before setting its price.
type StoreRetailInput struct {
	ProductID string
	// Purchase is what the store pays, nil without a price of the factory.
	Purchase            *float64
	PurchaseCurrency    string
	PurchaseTaxIncluded bool
	// Fixed is the price the store wrote for this product, as it shows it.
	Fixed         *float64
	FixedCurrency string
}

// StoreRetailPrice is the price of a product to the public. Gain is private to
// who manages the store.
type StoreRetailPrice struct {
	Gap       StoreRetailGap
	Fixed     bool
	ListPrice float64
	// Price is ListPrice with the promotion of the moment.
	Price     float64
	Promotion *StorePromotion
	// Gain is Price less what the store pays, both without tax. Nil when the
	// purchase price is unknown or in another currency.
	Gain *float64
}

const (
	storeRetailMarkupMax     = 1000
	storeRetailProductsMax   = 2000
	storeRetailPromotionsMax = 50
	storeRetailNameMax       = 100
)

var storeRetailRoundings = []float64{0.01, 1, 5, 10, 50, 100}

func roundCents(value float64) float64 { return math.Round(value*100) / 100 }

// Normalized trims the names and rounds the percentages to two decimals. It
// reports false when the terms cannot be kept.
func (t StoreRetailTerms) Normalized() (StoreRetailTerms, bool) {
	t.MarkupPercent, t.TaxPercent = roundCents(t.MarkupPercent), roundCents(t.TaxPercent)
	t.SellerDiscountPercent, t.ManagerDiscountPercent = roundCents(t.SellerDiscountPercent), roundCents(t.ManagerDiscountPercent)
	if t.Rounding == 0 {
		t.Rounding = 0.01
	}
	markup := func(value float64) bool { return value >= 0 && value <= storeRetailMarkupMax }
	valid := depositCurrencyPattern.MatchString(t.Currency) && markup(t.MarkupPercent) && slices.Contains(storeRetailRoundings, t.Rounding) &&
		t.TaxPercent >= 0 && t.TaxPercent <= 100 &&
		t.SellerDiscountPercent >= 0 && t.SellerDiscountPercent <= t.ManagerDiscountPercent && t.ManagerDiscountPercent < 100 &&
		len(t.Products) <= storeRetailProductsMax && len(t.Promotions) <= storeRetailPromotionsMax

	products, seen := make([]StoreRetailMarkup, 0, len(t.Products)), map[string]bool{}
	for _, own := range t.Products {
		own.MarkupPercent = roundCents(own.MarkupPercent)
		valid = valid && markup(own.MarkupPercent) && !seen[own.ProductID]
		seen[own.ProductID] = true
		products = append(products, own)
	}
	promotions := make([]StorePromotion, 0, len(t.Promotions))
	for _, promotion := range t.Promotions {
		promotion.Name = strings.TrimSpace(promotion.Name)
		promotion.DiscountPercent = roundCents(promotion.DiscountPercent)
		if promotion.ProductIDs == nil {
			promotion.ProductIDs = []string{}
		}
		length := utf8.RuneCountInString(promotion.Name)
		valid = valid && length >= 1 && length <= storeRetailNameMax && promotion.DiscountPercent > 0 && promotion.DiscountPercent < 100 &&
			promotion.EndsAt.After(promotion.StartsAt) && len(promotion.ProductIDs) <= storeRetailProductsMax
		promotions = append(promotions, promotion)
	}
	t.Products, t.Promotions = products, promotions
	return t, valid
}

// Price sets the price of a product at one moment. The price the store fixed
// wins over the calculated one and keeps its cents.
func (t StoreRetailTerms) Price(in StoreRetailInput, at time.Time) StoreRetailPrice {
	tax := 1 + t.TaxPercent/100
	var purchase *float64
	if in.Purchase != nil && in.PurchaseCurrency == t.Currency {
		net := *in.Purchase
		if in.PurchaseTaxIncluded {
			net /= tax
		}
		purchase = &net
	}
	out := StoreRetailPrice{}
	switch {
	case in.Fixed != nil && in.FixedCurrency == t.Currency:
		out.Fixed, out.ListPrice = true, *in.Fixed
	case in.Fixed != nil || (in.Purchase != nil && purchase == nil):
		// A price written in another currency is not silently replaced.
		out.Gap = StoreRetailOtherCurrency
		return out
	case purchase == nil:
		out.Gap = StoreRetailNoPurchasePrice
		return out
	default:
		markup := t.MarkupPercent
		if at := slices.IndexFunc(t.Products, func(own StoreRetailMarkup) bool { return own.ProductID == in.ProductID }); at >= 0 {
			markup = t.Products[at].MarkupPercent
		}
		price := *purchase * (1 + markup/100)
		if t.TaxIncluded {
			price *= tax
		}
		// The small step back drops the noise of the multiplication.
		out.ListPrice = roundCents(math.Ceil(price/t.Rounding-1e-6) * t.Rounding)
	}
	out.Price = out.ListPrice
	for i, promotion := range t.Promotions {
		// Promotions do not add up: the best one for the customer applies.
		if promotion.applies(in.ProductID, at) && (out.Promotion == nil || promotion.DiscountPercent > out.Promotion.DiscountPercent) {
			out.Promotion = &t.Promotions[i]
			out.Price = roundCents(out.ListPrice * (100 - promotion.DiscountPercent) / 100)
		}
	}
	if purchase != nil {
		gain := out.Price
		if t.TaxIncluded {
			gain /= tax
		}
		gain = roundCents(gain - *purchase)
		out.Gain = &gain
	}
	return out
}

// DiscountLimit is the discount a person with these roles may give without
// asking anybody.
func (t StoreRetailTerms) DiscountLimit(roles []UserRole) float64 {
	limit := 0.0
	for _, role := range roles {
		switch role {
		case RoleAdmin:
			return 100
		case RoleGerenteVentas:
			limit = max(limit, t.ManagerDiscountPercent)
		case RoleVendedor:
			limit = max(limit, t.SellerDiscountPercent)
		}
	}
	return limit
}
