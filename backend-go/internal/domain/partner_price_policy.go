package domain

import (
	"math"
	"strings"
	"time"
	"unicode/utf8"
)

// Contrato: precios de compra que una fábrica da a cada tienda (#455).

// PartnerPriceTerms is what the factory decides for one store. Without a price
// book the factory stops giving prices to it.
type PartnerPriceTerms struct {
	PriceBookID     string
	DiscountPercent float64
	// MinimumMarkupPercent keeps every price at least this much over the cost.
	// Factory only.
	MinimumMarkupPercent *float64
	PaymentTerms         string
	TaxIncluded          bool
	// VisibleToSellers also shows the prices to the sellers of the store. Its
	// administration and sales management always see them.
	VisibleToSellers bool
	// EffectiveFrom nil means from now.
	EffectiveFrom *time.Time
}

type PartnerPriceState string

const (
	PartnerPriceScheduled PartnerPriceState = "scheduled"
	PartnerPriceInForce   PartnerPriceState = "in_force"
	PartnerPriceReplaced  PartnerPriceState = "replaced"
)

// PartnerPricePolicy is one version of the terms of a store. Factory only.
type PartnerPricePolicy struct {
	PartnerPriceTerms
	ID           string
	Relationship OrganizationRelationship
	// Version numbers the changes of this store: 1, 2, 3…
	Version          int64
	PriceBookName    string
	PriceBookVersion int64
	State            PartnerPriceState
	ProductCount     int
	CreatedAt        time.Time
}

// PartnerPrice is what a product costs a store.
type PartnerPrice struct {
	ProductID string  `json:"product_id"`
	Price     float64 `json:"price"`
}

// StorePrice is the same with what the store knows of the product.
type StorePrice struct {
	PartnerPrice
	Code string `json:"code"`
	Name string `json:"name"`
}

// StorePriceList is what a store pays now to one factory. It has no cost, no
// factor, no discount and no minimum.
type StorePriceList struct {
	Relationship     OrganizationRelationship
	PolicyID         string
	Version          int64
	EffectiveFrom    time.Time
	ValidTo          *time.Time
	Currency         string
	TaxIncluded      bool
	PaymentTerms     string
	VisibleToSellers bool
	Prices           []StorePrice
}

const (
	partnerPaymentTermsMax  = 500
	partnerMinimumMarkupMax = 1000
)

// Normalized trims the texts and rounds the percentages to two decimals. It
// reports false when the terms cannot be kept.
func (t PartnerPriceTerms) Normalized() (PartnerPriceTerms, bool) {
	t.PaymentTerms = strings.TrimSpace(t.PaymentTerms)
	t.DiscountPercent = math.Round(t.DiscountPercent*100) / 100
	valid := utf8.RuneCountInString(t.PaymentTerms) <= partnerPaymentTermsMax && t.DiscountPercent >= 0 && t.DiscountPercent < 100
	if t.MinimumMarkupPercent != nil {
		minimum := math.Round(*t.MinimumMarkupPercent*100) / 100
		valid = valid && minimum >= 0 && minimum <= partnerMinimumMarkupMax
		t.MinimumMarkupPercent = &minimum
	}
	if t.PriceBookID == "" {
		valid = valid && t.DiscountPercent == 0 && t.MinimumMarkupPercent == nil && t.PaymentTerms == "" && !t.TaxIncluded && !t.VisibleToSellers
	}
	return t, valid
}

// Apply gives the price of a store from the price of the list. It reports
// whether the minimum of the factory raised it.
func (t PartnerPriceTerms) Apply(listPrice, cost float64) (float64, bool) {
	price := math.Max(math.Round(listPrice*(100-t.DiscountPercent))/100, 0.01)
	if t.MinimumMarkupPercent != nil {
		// Rounded up: the minimum is never broken by a cent. The small step
		// back drops the noise of the multiplication.
		if minimum := math.Ceil(cost*(100+*t.MinimumMarkupPercent)-1e-6) / 100; price < minimum {
			return minimum, true
		}
	}
	return price, false
}
