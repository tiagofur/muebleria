package api

import (
	"context"
	"net/http"
	"time"

	openapi "github.com/tiagofur/muebles-backend/internal/api/openapi/generated"
	"github.com/tiagofur/muebles-backend/internal/domain"
)

type salesNetworkStore interface {
	ListSalesNetwork(ctx context.Context, days int) ([]domain.SalesNetworkPartner, error)
}

// HandleGetSalesNetwork is the summary of the stores of a factory (#459). The
// amounts are only for who may see what the stores pay.
func (s *Server) HandleGetSalesNetwork(w http.ResponseWriter, r *http.Request) {
	claims, _, ok := s.requireOrgTeamCapability(w, r, domain.TeamCapabilityView)
	if !ok {
		return
	}
	store, ok := s.Store.(salesNetworkStore)
	if !ok {
		respondWithError(w, http.StatusServiceUnavailable, "the sales network is unavailable")
		return
	}
	partners, err := store.ListSalesNetwork(r.Context(), domain.SalesNetworkPeriodDays)
	if err != nil {
		respondWithInternalError(w, err, "get sales network")
		return
	}
	prices := domain.AnyRole(actorRoles(claims), func(role domain.UserRole) bool {
		return domain.ManufacturingOrderFactory.CanSeePrices(role, false)
	})
	out := openapi.SalesNetworkReadModel{AsOf: time.Now().UTC().Format(time.RFC3339Nano), PeriodDays: domain.SalesNetworkPeriodDays,
		Totals: toSalesNetworkFiguresDTO(domain.SalesNetworkTotals(partners), prices), Partners: make([]openapi.SalesNetworkPartner, 0, len(partners))}
	for _, p := range partners {
		dto := openapi.SalesNetworkPartner{Store: openapi.StoreSetupParty{ID: p.StoreID, Name: p.StoreName}, Status: openapi.SalesNetworkPartnerStatus(p.Status),
			Ready: p.Ready, CatalogBehind: p.CatalogBehind(), Figures: toSalesNetworkFiguresDTO(p.SalesNetworkFigures, prices)}
		if p.CatalogVersion > 0 {
			dto.CatalogVersion = &p.CatalogVersion
		}
		out.Partners = append(out.Partners, dto)
	}
	respondWithJSON(w, http.StatusOK, out)
}

func toSalesNetworkFiguresDTO(f domain.SalesNetworkFigures, prices bool) openapi.SalesNetworkFigures {
	at := func(value *time.Time) *string {
		if value == nil {
			return nil
		}
		out := value.UTC().Format(time.RFC3339Nano)
		return &out
	}
	out := openapi.SalesNetworkFigures{NeedsAnswer: f.NeedsAnswer, NeedsDate: f.NeedsDate, WaitsStore: f.WaitsStore, Underway: f.Underway, Late: f.Late,
		Received: f.Received, Accepted: f.Accepted, Rejected: f.Rejected, Cancelled: f.Cancelled, Pending: f.Pending, Answers: f.Answers,
		InstallationsUnassigned: f.InstallationsUnassigned, InstallationsUnanswered: f.InstallationsUnanswered, InstallationsScheduled: f.InstallationsScheduled,
		OldestUnansweredAt: at(f.OldestUnanswered), LastActivityAt: at(f.LastActivity)}
	if average := f.AverageAnswer(); average != nil {
		hours := average.Hours()
		out.AverageAnswerHours = &hours
	}
	if prices {
		amounts := make([]openapi.SalesNetworkAmount, 0, len(f.Amounts))
		for _, a := range f.Amounts {
			amounts = append(amounts, openapi.SalesNetworkAmount{Currency: a.Currency, TaxIncluded: a.TaxIncluded, Total: a.Total, Orders: a.Orders})
		}
		out.Amounts, out.OrdersWithoutTotal = amounts, &f.WithoutTotal
	}
	return out
}
