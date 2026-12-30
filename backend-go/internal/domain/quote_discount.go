package domain

import (
	"errors"
	"strings"
	"time"
	"unicode/utf8"
)

var (
	// ErrQuoteDiscountNotAvailable: the quote was not sold at the retail prices
	// of the store, or its relationship with the factory stopped.
	ErrQuoteDiscountNotAvailable = errors.New("this quote takes no discount")
	ErrQuoteDiscountNoChange     = errors.New("the quote already has this discount")
	ErrQuoteDiscountNeedsReason  = errors.New("a discount over the limit needs a reason")
	ErrQuoteDiscountPending      = errors.New("the quote already has a discount waiting")
	ErrQuoteDiscountDecided      = errors.New("the discount was already decided")
	ErrQuoteDiscountStale        = errors.New("the quote changed after the discount was asked")
	ErrQuoteDiscountOverLimit    = errors.New("the discount is over the limit of this person")
	ErrQuoteDiscountOwn          = errors.New("nobody decides their own discount")
	ErrQuoteDiscountNotFound     = errors.New("discount request not found")
	ErrInvalidQuoteDiscount      = errors.New("invalid discount")
)

type QuoteDiscountState string

const (
	QuoteDiscountPending   QuoteDiscountState = "pending"
	QuoteDiscountApproved  QuoteDiscountState = "approved"
	QuoteDiscountRejected  QuoteDiscountState = "rejected"
	QuoteDiscountCancelled QuoteDiscountState = "cancelled"
	// QuoteDiscountExpired is a pending one whose quote has a later revision:
	// nobody can approve it any more.
	QuoteDiscountExpired QuoteDiscountState = "expired"
)

// QuoteDiscountTerms is a discount over what a quote says. It replaces the one
// the quote had, it is never added to it.
type QuoteDiscountTerms struct {
	Percent  float64
	Currency string
	// CurrentTotal is what the quote says now, FullTotal without any discount
	// and Total with this one.
	CurrentTotal float64
	FullTotal    float64
	Total        float64
}

// QuoteDiscountRequest waits for somebody else of the store to decide.
type QuoteDiscountRequest struct {
	ID                    string
	ProjectID             string
	ProjectName           string
	QuoteRevisionID       string
	RevisionNumber        int
	Percent               float64
	Reason                string
	Currency              string
	CurrentTotal          float64
	Total                 float64
	State                 QuoteDiscountState
	RequestedByID         string
	RequestedBy           string
	CreatedAt             time.Time
	DecidedBy             string
	DecidedAt             *time.Time
	DecisionNote          string
	ResultQuoteRevisionID string
}

// ValidQuoteDiscountPercent admits 0, which takes the discount away.
func ValidQuoteDiscountPercent(percent float64) bool {
	return percent >= 0 && percent < 100 && percent == roundCents(percent)
}

// NormalizeQuoteDiscountNote trims a reason or a note and says if it fits.
func NormalizeQuoteDiscountNote(value string) (string, bool) {
	value = strings.TrimSpace(value)
	return value, utf8.ValidString(value) && !strings.ContainsRune(value, 0) && utf8.RuneCountInString(value) <= 500
}

// DiscountedQuote is the snapshot of a quote with another discount over the
// prices it was made with.
func DiscountedQuote(snapshot *QuoteCommercialSnapshot, prices *QuotePrices, percent float64) (*QuoteCommercialSnapshot, *QuoteDiscountTerms, error) {
	if !ValidQuoteDiscountPercent(percent) {
		return nil, nil, ErrInvalidQuoteDiscount
	}
	if snapshot == nil || snapshot.Retail == nil {
		return nil, nil, ErrQuoteDiscountNotAvailable
	}
	if snapshot.Retail.DiscountPercent == percent {
		return nil, nil, ErrQuoteDiscountNoChange
	}
	// Without the mark, prices that no longer cover every unit are seen.
	source := *snapshot
	source.Retail = nil
	sold, err := WithRetailPrices(&source, prices, percent)
	if err != nil {
		return nil, nil, err
	}
	if sold.Retail == nil {
		return nil, nil, ErrQuoteDiscountNotAvailable
	}
	total := roundCents(sold.Breakdown.SalePrice)
	return sold, &QuoteDiscountTerms{Percent: percent, Currency: snapshot.Currency, CurrentTotal: roundCents(snapshot.Breakdown.SalePrice),
		FullTotal: roundCents(total + sold.Retail.DiscountAmount), Total: total}, nil
}
