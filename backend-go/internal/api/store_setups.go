package api

import (
	"context"
	"net/http"

	openapi "github.com/tiagofur/muebles-backend/internal/api/openapi/generated"
	"github.com/tiagofur/muebles-backend/internal/domain"
)

type storeSetupStore interface {
	ListStoreSetups(context.Context) ([]domain.StoreSetup, error)
}

// HandleListStoreSetups says what is missing for each store to quote with the
// catalog of its factory (#459). Both sides read it, as their relationships.
func (s *Server) HandleListStoreSetups(w http.ResponseWriter, r *http.Request) {
	if _, _, ok := s.requireOrgTeamCapability(w, r, domain.TeamCapabilityView); !ok {
		return
	}
	store, ok := s.Store.(storeSetupStore)
	if !ok {
		respondWithError(w, http.StatusServiceUnavailable, "store setups are unavailable")
		return
	}
	setups, err := store.ListStoreSetups(r.Context())
	if err != nil {
		respondWithInternalError(w, err, "list store setups")
		return
	}
	out := make([]openapi.StoreSetup, 0, len(setups))
	for _, setup := range setups {
		out = append(out, toStoreSetupDTO(setup))
	}
	respondWithJSON(w, http.StatusOK, out)
}

func toStoreSetupDTO(value domain.StoreSetup) openapi.StoreSetup {
	out := openapi.StoreSetup{
		RelationshipID: value.RelationshipID,
		Store:          openapi.StoreSetupParty{ID: value.StoreID, Name: value.StoreName}, Factory: openapi.StoreSetupParty{ID: value.FactoryID, Name: value.FactoryName},
		Ready: value.Ready(), CanEnterStore: value.CanEnter, OwnCosts: !value.CostsWithheld,
		ProductCount: value.Products, SellableCount: value.Sellable,
	}
	for _, step := range value.Steps() {
		out.Steps = append(out.Steps, openapi.StoreSetupStep{Key: openapi.StoreSetupStepKey(step.Key), Status: openapi.StoreSetupStepStatus(step.Status), Owner: openapi.StoreSetupStepOwner(step.Owner)})
	}
	return out
}
