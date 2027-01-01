package domain

import (
	"cmp"
	"slices"
	"time"
)

// SalesNetworkPeriodDays is how far back the summary of the network counts the
// orders a factory received (#459).
const SalesNetworkPeriodDays = 90

type SalesNetworkPartnerStatus string

const (
	SalesNetworkInvited   SalesNetworkPartnerStatus = "invited"
	SalesNetworkActive    SalesNetworkPartnerStatus = "active"
	SalesNetworkSuspended SalesNetworkPartnerStatus = "suspended"
	// SalesNetworkExpired: active, past its end. It lets nobody do anything.
	SalesNetworkExpired SalesNetworkPartnerStatus = "expired"
	// SalesNetworkEnded: no open relationship, and orders that still count.
	SalesNetworkEnded SalesNetworkPartnerStatus = "terminated"
)

// SalesNetworkAmount adds only what has the same currency and the same taxes.
type SalesNetworkAmount struct {
	Currency    string
	TaxIncluded bool
	Total       float64
	Orders      int64
}

// SalesNetworkFigures are the orders between a factory and one store, or all.
type SalesNetworkFigures struct {
	// Now.
	NeedsAnswer, NeedsDate, WaitsStore, Underway, Late int64
	// OldestUnanswered is since when the store waits for the factory.
	OldestUnanswered *time.Time
	// Of the orders received in the period, how they are today: they add up to Received.
	Received, Accepted, Rejected, Cancelled, Pending int64
	// Answers of the factory in the period and the time all of them took.
	Answers       int64
	AnswerSeconds float64
	// Accepted adds up here, except the orders that have no total.
	Amounts      []SalesNetworkAmount
	WithoutTotal int64
	// Installations of what the factory made.
	InstallationsUnassigned, InstallationsUnanswered, InstallationsScheduled int64
	LastActivity                                                             *time.Time
}

// AverageAnswer is nil when the factory answered nothing: it is not zero.
func (f SalesNetworkFigures) AverageAnswer() *time.Duration {
	if f.Answers == 0 {
		return nil
	}
	average := time.Duration(f.AnswerSeconds / float64(f.Answers) * float64(time.Second))
	return &average
}

type SalesNetworkPartner struct {
	StoreID, StoreName string
	Status             SalesNetworkPartnerStatus
	// Ready: the store can quote at least one product of the factory.
	Ready bool
	// CatalogVersion the store uses, 0 when none.
	CatalogVersion, LatestCatalogVersion int64
	SalesNetworkFigures
}

// CatalogBehind: there is a newer version on offer than the one in use.
func (p SalesNetworkPartner) CatalogBehind() bool {
	return p.CatalogVersion > 0 && p.LatestCatalogVersion > p.CatalogVersion
}

// SalesNetworkTotals adds up every store.
func SalesNetworkTotals(partners []SalesNetworkPartner) SalesNetworkFigures {
	var out SalesNetworkFigures
	type unit struct {
		currency string
		tax      bool
	}
	amounts := map[unit]SalesNetworkAmount{}
	for _, p := range partners {
		out.NeedsAnswer += p.NeedsAnswer
		out.NeedsDate += p.NeedsDate
		out.WaitsStore += p.WaitsStore
		out.Underway += p.Underway
		out.Late += p.Late
		out.Received += p.Received
		out.Accepted += p.Accepted
		out.Rejected += p.Rejected
		out.Cancelled += p.Cancelled
		out.Pending += p.Pending
		out.Answers += p.Answers
		out.AnswerSeconds += p.AnswerSeconds
		out.WithoutTotal += p.WithoutTotal
		out.InstallationsUnassigned += p.InstallationsUnassigned
		out.InstallationsUnanswered += p.InstallationsUnanswered
		out.InstallationsScheduled += p.InstallationsScheduled
		if p.OldestUnanswered != nil && (out.OldestUnanswered == nil || p.OldestUnanswered.Before(*out.OldestUnanswered)) {
			out.OldestUnanswered = p.OldestUnanswered
		}
		if p.LastActivity != nil && (out.LastActivity == nil || p.LastActivity.After(*out.LastActivity)) {
			out.LastActivity = p.LastActivity
		}
		for _, a := range p.Amounts {
			key := unit{a.Currency, a.TaxIncluded}
			sum := amounts[key]
			amounts[key] = SalesNetworkAmount{Currency: a.Currency, TaxIncluded: a.TaxIncluded, Total: sum.Total + a.Total, Orders: sum.Orders + a.Orders}
		}
	}
	for _, a := range amounts {
		out.Amounts = append(out.Amounts, a)
	}
	slices.SortFunc(out.Amounts, func(a, b SalesNetworkAmount) int {
		return cmp.Or(cmp.Compare(b.Orders, a.Orders), cmp.Compare(a.Currency, b.Currency), cmp.Compare(b.Total, a.Total))
	})
	return out
}
