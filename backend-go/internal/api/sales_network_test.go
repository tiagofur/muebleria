package api

import (
	"testing"
	"time"

	"github.com/tiagofur/muebles-backend/internal/domain"
)

func TestSalesNetworkFiguresSayWhatIsMissing(t *testing.T) {
	now := time.Now()
	figures := domain.SalesNetworkFigures{Answers: 2, AnswerSeconds: 7200, LastActivity: &now, WithoutTotal: 1,
		Amounts: []domain.SalesNetworkAmount{{Currency: "MXN", Total: 10, Orders: 1}}}
	got := toSalesNetworkFiguresDTO(figures, true)
	if got.AverageAnswerHours == nil || *got.AverageAnswerHours != 1 || len(got.Amounts) != 1 || *got.OrdersWithoutTotal != 1 || got.LastActivityAt == nil {
		t.Errorf("figures: %+v", got)
	}
	// Who may not see what the stores pay does not learn that there is anything.
	if hidden := toSalesNetworkFiguresDTO(figures, false); hidden.Amounts != nil || hidden.OrdersWithoutTotal != nil {
		t.Errorf("hidden: %+v", hidden)
	}
	if none := toSalesNetworkFiguresDTO(domain.SalesNetworkFigures{}, true); none.AverageAnswerHours != nil || none.OldestUnansweredAt != nil || none.OrdersWithoutTotal == nil {
		t.Errorf("none: %+v", none)
	}
}
