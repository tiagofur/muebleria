package domain

import (
	"errors"
	"strings"
	"testing"
)

func TestDiscountedQuote(t *testing.T) {
	const line = "11111111-1111-1111-1111-111111111111"
	for _, percent := range []float64{-1, 100, 10.001} {
		if _, _, err := DiscountedQuote(&QuoteCommercialSnapshot{Retail: &QuoteCommercialRetail{PolicyVersion: 1}}, nil, percent); !errors.Is(err, ErrInvalidQuoteDiscount) {
			t.Errorf("%v %% = %v", percent, err)
		}
	}
	if _, _, err := DiscountedQuote(&QuoteCommercialSnapshot{}, nil, 5); !errors.Is(err, ErrQuoteDiscountNotAvailable) {
		t.Errorf("calculated price = %v", err)
	}
	sold := &QuoteCommercialSnapshot{Currency: "MXN", Lines: []QuoteCommercialLine{{QuoteLineID: line}},
		Units:  []QuoteCommercialUnit{{FurnitureInstanceID: "a", QuoteLineID: line, LifecycleStatus: "active"}},
		Retail: &QuoteCommercialRetail{PolicyVersion: 1, DiscountPercent: 5}}
	if _, _, err := DiscountedQuote(sold, nil, 5); !errors.Is(err, ErrQuoteDiscountNoChange) {
		t.Errorf("the same discount = %v", err)
	}
	if _, _, err := DiscountedQuote(sold, nil, 6); !errors.Is(err, ErrQuoteDiscountNotAvailable) {
		t.Errorf("without prices = %v", err)
	}
}

func TestNormalizeQuoteDiscountNote(t *testing.T) {
	if got, ok := NormalizeQuoteDiscountNote("  cliente frecuente \n"); !ok || got != "cliente frecuente" {
		t.Errorf("note = %q %v", got, ok)
	}
	for _, wrong := range []string{strings.Repeat("ñ", 501), "a\x00b", "\xff"} {
		if _, ok := NormalizeQuoteDiscountNote(wrong); ok {
			t.Errorf("%.10q was accepted", wrong)
		}
	}
	if _, ok := NormalizeQuoteDiscountNote(strings.Repeat("ñ", 500)); !ok {
		t.Error("500 letters were refused")
	}
}
