package domain

import (
	"testing"
	"time"
)

func TestSalesNetworkTotalsNeverMixNorInvent(t *testing.T) {
	early, late := time.Unix(1000, 0), time.Unix(2000, 0)
	got := SalesNetworkTotals([]SalesNetworkPartner{
		{SalesNetworkFigures: SalesNetworkFigures{Received: 3, Accepted: 2, Pending: 1, Answers: 1, AnswerSeconds: 3600, OldestUnanswered: &late, LastActivity: &early,
			Amounts: []SalesNetworkAmount{{"MXN", false, 100, 1}, {"USD", false, 7, 1}}}},
		{SalesNetworkFigures: SalesNetworkFigures{Received: 1, Accepted: 1, Answers: 3, AnswerSeconds: 3600, OldestUnanswered: &early, LastActivity: &late,
			Amounts: []SalesNetworkAmount{{"MXN", false, 50, 1}, {"MXN", true, 20, 1}}}},
	})
	if got.Received != 4 || got.Accepted != 3 || got.Pending != 1 || *got.OldestUnanswered != early || *got.LastActivity != late {
		t.Errorf("totals: %+v", got)
	}
	// Every answer weighs the same, not every store.
	if average := got.AverageAnswer(); average == nil || *average != 30*time.Minute {
		t.Errorf("average = %v", average)
	}
	if len(got.Amounts) != 3 || got.Amounts[0] != (SalesNetworkAmount{"MXN", false, 150, 2}) {
		t.Errorf("amounts: %+v", got.Amounts)
	}
	if (SalesNetworkFigures{}).AverageAnswer() != nil {
		t.Error("without answers there is no average")
	}
}

func TestSalesNetworkCatalogBehind(t *testing.T) {
	for _, c := range []struct {
		used, latest int64
		want         bool
	}{{0, 3, false}, {3, 3, false}, {3, 0, false}, {2, 3, true}} {
		if got := (SalesNetworkPartner{CatalogVersion: c.used, LatestCatalogVersion: c.latest}).CatalogBehind(); got != c.want {
			t.Errorf("%+v: %v", c, got)
		}
	}
}
