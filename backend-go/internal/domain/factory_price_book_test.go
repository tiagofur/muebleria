package domain

import (
	"testing"
	"time"
)

func TestFactoryPriceTermsNormalized(t *testing.T) {
	number := func(value float64) *float64 { return &value }
	good := func() FactoryPriceTerms {
		return FactoryPriceTerms{Name: " Distribuidores ", Currency: "MXN", Factor: number(1.23456), Lines: []FactoryPriceLine{
			{ProductID: "ABC", Price: number(1500.126)}, {ProductID: "def", Factor: number(2)}}}
	}
	out, ok := good().Normalized()
	if !ok || out.Name != "Distribuidores" || *out.Factor != 1.2346 || out.Lines[0].ProductID != "abc" || *out.Lines[0].Price != 1500.13 {
		t.Fatalf("normalized = %+v %v", out, ok)
	}
	if rule, ok := out.Rule("def"); !ok || *rule.Factor != 2 {
		t.Fatalf("own rule = %+v", rule)
	}
	if rule, ok := out.Rule("other"); !ok || *rule.Factor != 1.2346 {
		t.Fatalf("general rule = %+v", rule)
	}
	now := time.Now()
	for name, change := range map[string]func(*FactoryPriceTerms){
		"no name":             func(t *FactoryPriceTerms) { t.Name = " " },
		"no currency":         func(t *FactoryPriceTerms) { t.Currency = "pesos" },
		"factor zero":         func(t *FactoryPriceTerms) { t.Factor = number(0.00001) },
		"factor too high":     func(t *FactoryPriceTerms) { t.Factor = number(101) },
		"negative price":      func(t *FactoryPriceTerms) { t.Lines[0].Price = number(-1) },
		"factor and price":    func(t *FactoryPriceTerms) { t.Lines[0].Factor = number(1) },
		"neither":             func(t *FactoryPriceTerms) { t.Lines[0].Price = nil },
		"the same product":    func(t *FactoryPriceTerms) { t.Lines[1].ProductID = "abc" },
		"ends before it does": func(t *FactoryPriceTerms) { t.EffectiveFrom, t.EffectiveTo = &now, &now },
	} {
		terms := good()
		change(&terms)
		if _, ok := terms.Normalized(); ok {
			t.Errorf("%s was accepted", name)
		}
	}
	terms := good()
	terms.Factor = nil
	if _, ok := terms.Rule("other"); ok {
		t.Error("a product without a rule has a price")
	}
}
