package domain

import (
	"math"
	"strings"
	"testing"
	"time"
)

func TestStoreRetailPrice(t *testing.T) {
	now := time.Date(2026, 12, 29, 12, 0, 0, 0, time.UTC)
	hour := time.Hour
	money := func(value float64) *float64 { return &value }
	paid := StoreRetailInput{ProductID: "p", Purchase: money(100), PurchaseCurrency: "MXN"}
	change := func(edit func(*StoreRetailInput)) StoreRetailInput { in := paid; edit(&in); return in }
	promotion := func(name string, percent float64, from, to time.Duration, products ...string) StorePromotion {
		return StorePromotion{Name: name, DiscountPercent: percent, StartsAt: now.Add(from), EndsAt: now.Add(to), ProductIDs: products}
	}
	for name, tc := range map[string]struct {
		terms       StoreRetailTerms
		in          StoreRetailInput
		list, price float64
		gain        any
		promotion   string
		gap         StoreRetailGap
	}{
		"markup":                  {StoreRetailTerms{MarkupPercent: 40}, paid, 140, 140, 40.0, "", ""},
		"its own markup":          {StoreRetailTerms{MarkupPercent: 40, Products: []StoreRetailMarkup{{"p", 10}}}, paid, 110, 110, 10.0, "", ""},
		"rounds up":               {StoreRetailTerms{MarkupPercent: 41, Rounding: 50}, paid, 150, 150, 50.0, "", ""},
		"already round":           {StoreRetailTerms{MarkupPercent: 10, Rounding: 10}, paid, 110, 110, 10.0, "", ""},
		"with tax":                {StoreRetailTerms{MarkupPercent: 50, TaxPercent: 16, TaxIncluded: true}, paid, 174, 174, 50.0, "", ""},
		"tax apart":               {StoreRetailTerms{MarkupPercent: 50, TaxPercent: 16}, paid, 150, 150, 50.0, "", ""},
		"bought with tax":         {StoreRetailTerms{MarkupPercent: 50, TaxPercent: 16}, change(func(in *StoreRetailInput) { in.Purchase, in.PurchaseTaxIncluded = money(116), true }), 150, 150, 50.0, "", ""},
		"promotion":               {StoreRetailTerms{MarkupPercent: 40, Promotions: []StorePromotion{promotion("a", 10, -hour, hour)}}, paid, 140, 126, 26.0, "a", ""},
		"the best promotion":      {StoreRetailTerms{MarkupPercent: 40, Promotions: []StorePromotion{promotion("a", 10, -hour, hour), promotion("b", 50, -hour, hour, "p"), promotion("c", 5, -hour, hour)}}, paid, 140, 70, -30.0, "b", ""},
		"promotion of others":     {StoreRetailTerms{MarkupPercent: 40, Promotions: []StorePromotion{promotion("a", 10, -hour, hour, "q")}}, paid, 140, 140, 40.0, "", ""},
		"starts now":              {StoreRetailTerms{MarkupPercent: 40, Promotions: []StorePromotion{promotion("a", 10, 0, hour)}}, paid, 140, 126, 26.0, "a", ""},
		"ends now":                {StoreRetailTerms{MarkupPercent: 40, Promotions: []StorePromotion{promotion("a", 10, -hour, 0)}}, paid, 140, 140, 40.0, "", ""},
		"fixed":                   {StoreRetailTerms{MarkupPercent: 40, Rounding: 100}, change(func(in *StoreRetailInput) { in.Fixed, in.FixedCurrency = money(99.5), "MXN" }), 99.5, 99.5, -0.5, "", ""},
		"fixed without purchase":  {StoreRetailTerms{}, StoreRetailInput{ProductID: "p", Fixed: money(80), FixedCurrency: "MXN"}, 80, 80, nil, "", ""},
		"fixed in other currency": {StoreRetailTerms{}, change(func(in *StoreRetailInput) { in.Fixed, in.FixedCurrency = money(80), "USD" }), 0, 0, nil, "", StoreRetailOtherCurrency},
		"bought in other":         {StoreRetailTerms{}, change(func(in *StoreRetailInput) { in.PurchaseCurrency = "USD" }), 0, 0, nil, "", StoreRetailOtherCurrency},
		"nothing known":           {StoreRetailTerms{}, StoreRetailInput{ProductID: "p"}, 0, 0, nil, "", StoreRetailNoPurchasePrice},
	} {
		tc.terms.Currency = "MXN"
		terms, ok := tc.terms.Normalized()
		if !ok {
			t.Errorf("%s: refused", name)
			continue
		}
		got := terms.Price(tc.in, now)
		var gain any
		if got.Gain != nil {
			gain = *got.Gain
		}
		used := ""
		if got.Promotion != nil {
			used = got.Promotion.Name
		}
		if got.ListPrice != tc.list || got.Price != tc.price || gain != tc.gain || used != tc.promotion || got.Gap != tc.gap {
			t.Errorf("%s = %+v gain %v promotion %q", name, got, gain, used)
		}
	}
}

func TestStoreRetailTermsNormalized(t *testing.T) {
	now := time.Now()
	good := func() StoreRetailTerms {
		return StoreRetailTerms{Currency: "MXN", MarkupPercent: 40.004, SellerDiscountPercent: 5, ManagerDiscountPercent: 5,
			Products: []StoreRetailMarkup{{"p", 1}}, Promotions: []StorePromotion{{Name: " Verano ", DiscountPercent: 10, StartsAt: now, EndsAt: now.Add(time.Hour)}}}
	}
	if out, ok := good().Normalized(); !ok || out.MarkupPercent != 40 || out.Rounding != 0.01 || out.Promotions[0].Name != "Verano" || out.Promotions[0].ProductIDs == nil {
		t.Fatalf("normalized = %+v %v", out, ok)
	}
	if out, _ := (StoreRetailTerms{Currency: "MXN"}).Normalized(); out.Products == nil || out.Promotions == nil {
		t.Fatal("empty lists must be lists")
	}
	for name, edit := range map[string]func(*StoreRetailTerms){
		"currency":           func(v *StoreRetailTerms) { v.Currency = "pesos" },
		"negative markup":    func(v *StoreRetailTerms) { v.MarkupPercent = -1 },
		"huge markup":        func(v *StoreRetailTerms) { v.MarkupPercent = 1001 },
		"not a number":       func(v *StoreRetailTerms) { v.MarkupPercent = math.NaN() },
		"rounding":           func(v *StoreRetailTerms) { v.Rounding = 3 },
		"tax":                func(v *StoreRetailTerms) { v.TaxPercent = 101 },
		"seller over":        func(v *StoreRetailTerms) { v.SellerDiscountPercent = 6 },
		"whole discount":     func(v *StoreRetailTerms) { v.ManagerDiscountPercent = 100 },
		"product twice":      func(v *StoreRetailTerms) { v.Products = append(v.Products, v.Products[0]) },
		"product markup":     func(v *StoreRetailTerms) { v.Products[0].MarkupPercent = -1 },
		"no name":            func(v *StoreRetailTerms) { v.Promotions[0].Name = " " },
		"long name":          func(v *StoreRetailTerms) { v.Promotions[0].Name = strings.Repeat("ñ", 101) },
		"free":               func(v *StoreRetailTerms) { v.Promotions[0].DiscountPercent = 100 },
		"empty promotion":    func(v *StoreRetailTerms) { v.Promotions[0].DiscountPercent = 0 },
		"backward promotion": func(v *StoreRetailTerms) { v.Promotions[0].EndsAt = now },
		"many promotions":    func(v *StoreRetailTerms) { v.Promotions = make([]StorePromotion, 51) },
	} {
		terms := good()
		edit(&terms)
		if _, ok := terms.Normalized(); ok {
			t.Errorf("%s was accepted", name)
		}
	}
}

func TestStoreRetailDiscountLimit(t *testing.T) {
	terms := StoreRetailTerms{SellerDiscountPercent: 5, ManagerDiscountPercent: 15}
	for want, roles := range map[float64][]UserRole{0: {RoleAlmacen}, 5: {RoleVendedor}, 15: {RoleVendedor, RoleGerenteVentas}, 100: {RoleVendedor, RoleAdmin}} {
		if got := terms.DiscountLimit(roles); got != want {
			t.Errorf("%v = %v want %v", roles, got, want)
		}
	}
}
