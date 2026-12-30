package domain

// StoreCostsBlocker is why a factory cannot take its costs away from a store yet.
type StoreCostsBlocker string

const (
	// StoreCostsLinkStopped: the relationship is not active or does not include the catalog.
	StoreCostsLinkStopped StoreCostsBlocker = "relationship_not_usable"
	// StoreCostsNoPurchase: no price of the factory reaches the store today.
	StoreCostsNoPurchase StoreCostsBlocker = "purchase_prices_missing"
	// StoreCostsNotLinked: the store has not said which furniture is the one of the factory.
	StoreCostsNotLinked StoreCostsBlocker = "furniture_not_linked"
	// StoreCostsStoreNotReady: the store has not decided its prices to the public.
	StoreCostsStoreNotReady StoreCostsBlocker = "store_not_ready"
)

// StoreCostsReview is what a factory sees before it takes its costs away from a
// store it created (#455). It says nothing of what the store charges.
type StoreCostsReview struct {
	// Copied: the catalog of the store came from this factory.
	Copied bool
	// Withheld: the store already has no costs.
	Withheld   bool
	Usable     bool
	Priced     bool
	StoreReady bool
	CostCount  int64
	Furniture  int64
	WithPrice  int64
}

// Unpriced is the copied furniture the store could not quote afterwards.
func (r StoreCostsReview) Unpriced() int64 { return r.Furniture - r.WithPrice }

// Blockers is empty when the costs can be taken away, or when there is nothing
// to take.
func (r StoreCostsReview) Blockers() []StoreCostsBlocker {
	out := []StoreCostsBlocker{}
	if !r.Copied || r.Withheld {
		return out
	}
	if !r.Usable {
		out = append(out, StoreCostsLinkStopped)
	}
	switch {
	case !r.Priced:
		out = append(out, StoreCostsNoPurchase)
	case r.WithPrice == 0:
		out = append(out, StoreCostsNotLinked)
	}
	if !r.StoreReady {
		out = append(out, StoreCostsStoreNotReady)
	}
	return out
}

func (r StoreCostsReview) Removable() bool {
	return r.Copied && !r.Withheld && len(r.Blockers()) == 0
}
