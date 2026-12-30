package domain

import (
	"testing"
	"time"
)

// #455: the retail prices cover the whole quote or nothing.
func TestWithRetailPrices(t *testing.T) {
	const lineA, lineB = "10000000-0000-4000-8000-000000000001", "10000000-0000-4000-8000-000000000002"
	const one, two, gone = "20000000-0000-4000-8000-000000000001", "20000000-0000-4000-8000-000000000002", "20000000-0000-4000-8000-000000000003"
	unit := func(id, line, status string) QuoteCommercialUnit {
		return QuoteCommercialUnit{FurnitureInstanceID: id, QuoteLineID: line, ModuleCode: "BJ", ModuleName: "Bajo", LifecycleStatus: status, Options: []QuoteCommercialOption{}}
	}
	id := QuoteCommercialIdentity{ID: "x", Name: "Obra"}
	calculated, err := BuildQuoteCommercialSnapshot(time.Date(2026, 12, 29, 0, 0, 0, 0, time.UTC), "MXN", id, id, QuoteBreakdown{MaterialsCost: 100, DirectCost: 100, MarginFactor: 2, LaborFixedCost: 50, SalePrice: 250},
		[]QuoteCommercialLine{{QuoteLineID: lineA, Quantity: 2, FurnitureInstanceIDs: []string{one, two}, Amounts: QuoteCommercialLineAmounts{MaterialsCost: 100, DirectCost: 100, SalePrice: 200}},
			{QuoteLineID: lineB, Quantity: 0, FurnitureInstanceIDs: []string{gone}}},
		[]QuoteCommercialUnit{unit(one, lineA, "active"), unit(two, lineA, "active"), unit(gone, lineB, "removed")}, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	amount := func(value float64) *float64 { return &value }
	prices := func(currency string, first, second *float64) *QuotePrices {
		return &QuotePrices{Retail: &QuoteRetailDecision{Version: 4, Currency: currency, TaxPercent: 16, TaxIncluded: true},
			Units: []QuoteUnitPrice{{FurnitureInstanceID: one, Price: first}, {FurnitureInstanceID: two, Price: second}}}
	}
	sold, err := WithRetailPrices(calculated, prices("MXN", amount(300.1), amount(400.2)), 0)
	if err != nil || sold.Breakdown.SalePrice != 750.3 || sold.Lines[0].Amounts.SalePrice != 700.3 || sold.Lines[1].Amounts.SalePrice != 0 ||
		sold.Breakdown.DirectCost != 100 || *sold.Retail != (QuoteCommercialRetail{PolicyVersion: 4, TaxPercent: 16, TaxIncluded: true}) {
		t.Fatalf("sold = %+v %v", sold, err)
	}
	if calculated.Retail != nil || calculated.Breakdown.SalePrice != 250 || calculated.Lines[0].Amounts.SalePrice != 200 {
		t.Fatalf("the calculated snapshot changed: %+v", calculated)
	}
	short := prices("MXN", amount(300), amount(400))
	short.Units = short.Units[:1]
	for name, given := range map[string]*QuotePrices{"none": nil, "undecided": {}, "a unit without price": prices("MXN", amount(300), nil),
		"another currency": prices("USD", amount(300), amount(400)), "a unit missing": short} {
		if got, err := WithRetailPrices(calculated, given, 0); err != nil || got != calculated {
			t.Errorf("%s = %+v %v", name, got, err)
		}
	}
	sold.Retail.TaxPercent = 101
	if ValidateQuoteCommercialSnapshot(sold) == nil {
		t.Error("an impossible tax is valid")
	}
}
