package domain

import (
	"strings"
	"testing"
)

func TestPartnerPriceTerms(t *testing.T) {
	number := func(value float64) *float64 { return &value }
	for name, tc := range map[string]struct {
		discount      float64
		minimum       *float64
		list, cost    float64
		price         float64
		raisedToFloor bool
	}{
		"no discount":           {0, nil, 230, 130, 230, false},
		"discount":              {10, nil, 230, 130, 207, false},
		"under the cost":        {50, nil, 230, 130, 115, false},
		"raised to the minimum": {50, number(10), 230, 130, 143, true},
		"the minimum in cents":  {99, number(0), 100, 33.33, 33.33, true},
		"over the minimum":      {10, number(10), 230, 130, 207, false},
		"never free":            {99.99, nil, 0.05, 0, 0.01, false},
	} {
		price, raised := PartnerPriceTerms{DiscountPercent: tc.discount, MinimumMarkupPercent: tc.minimum}.Apply(tc.list, tc.cost)
		if price != tc.price || raised != tc.raisedToFloor {
			t.Errorf("%s = %v %v", name, price, raised)
		}
	}
	if out, ok := (PartnerPriceTerms{PriceBookID: "b", DiscountPercent: 12.345, PaymentTerms: " 30 días "}).Normalized(); !ok || out.DiscountPercent != 12.35 && out.DiscountPercent != 12.34 || out.PaymentTerms != "30 días" {
		t.Fatalf("normalized = %+v", out)
	}
	if _, ok := (PartnerPriceTerms{}).Normalized(); !ok {
		t.Error("a store cannot be left without prices")
	}
	for name, terms := range map[string]PartnerPriceTerms{
		"negative discount":        {PriceBookID: "b", DiscountPercent: -1},
		"everything off":           {PriceBookID: "b", DiscountPercent: 99.999},
		"negative minimum":         {PriceBookID: "b", MinimumMarkupPercent: number(-1)},
		"long terms":               {PriceBookID: "b", PaymentTerms: strings.Repeat("ñ", 501)},
		"a discount over no price": {DiscountPercent: 5},
	} {
		if _, ok := terms.Normalized(); ok {
			t.Errorf("%s was accepted", name)
		}
	}
}
