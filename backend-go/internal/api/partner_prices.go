package api

// Contrato: precios de compra de cada tienda (#455) — la fábrica elige la lista
// y las condiciones; la tienda ve sus precios, nunca costos ni condiciones
// internas.

import (
	"errors"
	"net/http"
	"time"

	openapi "github.com/tiagofur/muebles-backend/internal/api/openapi/generated"
	"github.com/tiagofur/muebles-backend/internal/application"
	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/storage"
)

func registerPartnerPriceRoutes(server *Server, mux *http.ServeMux, authMW func(http.Handler) http.Handler) {
	mux.Handle("GET /api/partner-prices", authMW(http.HandlerFunc(server.HandleListPartnerPrices)))
	mux.Handle("POST /api/partner-prices", authMW(server.RequireIdempotency("partner_prices.assign", http.HandlerFunc(server.HandleAssignPartnerPrices))))
	// It saves nothing, so it needs no idempotency key.
	mux.Handle("POST /api/partner-prices/preview", authMW(http.HandlerFunc(server.HandlePreviewPartnerPrices)))
	mux.Handle("GET /api/partner-prices/{relationshipId}/costs", authMW(http.HandlerFunc(server.HandleReviewStoreCosts)))
	mux.Handle("POST /api/partner-prices/{relationshipId}/costs/remove", authMW(server.RequireIdempotency("partner_prices.remove_costs", http.HandlerFunc(server.HandleRemoveStoreCosts))))
	mux.Handle("GET /api/partner-prices/{relationshipId}/recipes", authMW(http.HandlerFunc(server.HandleReviewStoreRecipes)))
	mux.Handle("POST /api/partner-prices/{relationshipId}/recipes/withhold", authMW(server.RequireIdempotency("partner_prices.withhold_recipes", http.HandlerFunc(server.HandleWithholdStoreRecipes))))
	mux.Handle("GET /api/store-prices", authMW(http.HandlerFunc(server.HandleListStorePrices)))
	mux.Handle("GET /api/store-prices/{relationshipId}", authMW(http.HandlerFunc(server.HandleGetStorePrices)))
}

// partnerPriceAccess admits the roles of one operation, in a factory or in a
// store. A support session only reads.
func (s *Server) partnerPriceAccess(w http.ResponseWriter, r *http.Request, factory, write bool, can func(domain.UserRole) bool,
) (*application.PartnerPriceService, application.RelationshipActor, bool) {
	claims := claimsFromRequest(r)
	denied := application.RelationshipActor{}
	if claims == nil || claims.OrgID == "" || (write && claims.Support != nil) || !domain.AnyRole(actorRoles(claims), can) {
		respondWithAPIError(w, http.StatusForbidden, openapi.ApiErrorCodeForbidden, "no tenés permiso para ver o cambiar estos precios", nil)
		return nil, denied, false
	}
	organization, err := s.Store.GetOrganizationByID(r.Context(), claims.OrgID)
	if err != nil {
		respondWithInternalError(w, err, "partner prices")
		return nil, denied, false
	}
	if (organization.Type == domain.OrganizationTypeFactory) != factory {
		respondWithPartnerPriceError(w, application.ErrPartnerPricesNotOfFactory)
		return nil, denied, false
	}
	store, ok := s.Store.(application.PartnerPriceStore)
	if !ok {
		respondWithError(w, http.StatusServiceUnavailable, "partner prices are unavailable")
		return nil, denied, false
	}
	return application.NewPartnerPriceService(store), relationshipActor(r, claims), true
}

func (s *Server) HandleListPartnerPrices(w http.ResponseWriter, r *http.Request) {
	service, _, ok := s.partnerPriceAccess(w, r, true, false, domain.RoleCanPrepareFactoryPrices)
	if !ok {
		return
	}
	limit, ok := catalogPublicationLimit(w, r)
	if !ok {
		return
	}
	q := storage.PartnerPricePolicyQuery{RelationshipID: r.URL.Query().Get("relationship_id"), Cursor: r.URL.Query().Get("cursor"), Limit: limit}
	if q.RelationshipID != "" && !isValidUUID(q.RelationshipID) {
		respondWithAPIError(w, http.StatusBadRequest, openapi.ApiErrorCodeBadRequest, "filtro inválido: relationship_id", nil)
		return
	}
	page, err := service.List(r.Context(), q)
	if err != nil {
		respondWithPartnerPriceError(w, err)
		return
	}
	out := openapi.PartnerPricePolicyPage{Items: make([]openapi.PartnerPricePolicy, 0, len(page.Items)), NextCursor: optionalString(page.NextCursor)}
	for _, item := range page.Items {
		out.Items = append(out.Items, toPartnerPricePolicyDTO(item))
	}
	respondWithJSON(w, http.StatusOK, out)
}

func (s *Server) HandlePreviewPartnerPrices(w http.ResponseWriter, r *http.Request) {
	service, actor, ok := s.partnerPriceAccess(w, r, true, false, domain.RoleCanPrepareFactoryPrices)
	if !ok {
		return
	}
	cmd, ok := decodePartnerPrices(w, r, actor)
	if !ok {
		return
	}
	preview, err := service.Preview(r.Context(), cmd)
	if err != nil {
		respondWithPartnerPriceError(w, err)
		return
	}
	out := openapi.PartnerPricePreview{Currency: preview.Currency, Products: make([]openapi.PartnerPriceExample, 0, len(preview.Examples))}
	for _, example := range preview.Examples {
		out.Products = append(out.Products, openapi.PartnerPriceExample{ProductID: example.ProductID, ProductCode: example.ProductCode, ProductName: example.ProductName,
			Cost: example.Cost, ListPrice: example.Price, StorePrice: example.StorePrice, RaisedToMinimum: example.Raised, BelowCost: example.BelowCost()})
	}
	respondWithJSON(w, http.StatusOK, out)
}

func (s *Server) HandleAssignPartnerPrices(w http.ResponseWriter, r *http.Request) {
	service, actor, ok := s.partnerPriceAccess(w, r, true, true, domain.RoleCanCommitFactoryPrices)
	if !ok {
		return
	}
	cmd, ok := decodePartnerPrices(w, r, actor)
	if !ok {
		return
	}
	policy, err := service.Assign(r.Context(), cmd)
	if err != nil {
		respondWithPartnerPriceError(w, err)
		return
	}
	respondWithJSON(w, http.StatusCreated, toPartnerPricePolicyDTO(*policy))
}

func (s *Server) HandleReviewStoreCosts(w http.ResponseWriter, r *http.Request) {
	service, actor, ok := s.partnerPriceAccess(w, r, true, false, domain.RoleCanPrepareFactoryPrices)
	if !ok {
		return
	}
	id := r.PathValue("relationshipId")
	if !isValidUUID(id) {
		respondWithPartnerPriceError(w, storage.ErrRelationshipNotFound)
		return
	}
	review, err := service.ReviewStoreCosts(r.Context(), actor, id)
	if err != nil {
		respondWithPartnerPriceError(w, err)
		return
	}
	respondWithJSON(w, http.StatusOK, toStoreCostsReviewDTO(*review))
}

func (s *Server) HandleRemoveStoreCosts(w http.ResponseWriter, r *http.Request) {
	service, actor, ok := s.partnerPriceAccess(w, r, true, true, domain.RoleCanCommitFactoryPrices)
	if !ok {
		return
	}
	id := r.PathValue("relationshipId")
	if !isValidUUID(id) {
		respondWithPartnerPriceError(w, storage.ErrRelationshipNotFound)
		return
	}
	var body openapi.RemoveStoreCostsRequest
	if !decodeGeneratedJSONBody(w, r, &body) {
		return
	}
	review, err := service.RemoveStoreCosts(r.Context(), actor, id, body.UnpricedFurnitureCount)
	if err != nil {
		respondWithPartnerPriceError(w, err)
		return
	}
	respondWithJSON(w, http.StatusOK, toStoreCostsReviewDTO(*review))
}

func toStoreCostsReviewDTO(value domain.StoreCostsReview) openapi.StoreCostsReview {
	state := openapi.StoreCostsState("with_costs")
	switch {
	case value.Withheld:
		state = "without_costs"
	case !value.Copied:
		state = "not_copied"
	}
	out := openapi.StoreCostsReview{State: state, Removable: value.Removable(), Blockers: []openapi.StoreCostsBlocker{}, CostCount: value.CostCount,
		FurnitureCount: value.Furniture, UnpricedFurnitureCount: value.Unpriced()}
	for _, blocker := range value.Blockers() {
		out.Blockers = append(out.Blockers, openapi.StoreCostsBlocker(blocker))
	}
	return out
}

func (s *Server) HandleReviewStoreRecipes(w http.ResponseWriter, r *http.Request) {
	service, actor, ok := s.partnerPriceAccess(w, r, true, false, domain.RoleCanPrepareFactoryPrices)
	if !ok {
		return
	}
	id := r.PathValue("relationshipId")
	if !isValidUUID(id) {
		respondWithPartnerPriceError(w, storage.ErrRelationshipNotFound)
		return
	}
	review, err := service.ReviewStoreRecipes(r.Context(), actor, id)
	if err != nil {
		respondWithPartnerPriceError(w, err)
		return
	}
	respondWithJSON(w, http.StatusOK, toStoreRecipesReviewDTO(*review))
}

func (s *Server) HandleWithholdStoreRecipes(w http.ResponseWriter, r *http.Request) {
	service, actor, ok := s.partnerPriceAccess(w, r, true, true, domain.RoleCanCommitFactoryPrices)
	if !ok {
		return
	}
	id := r.PathValue("relationshipId")
	if !isValidUUID(id) {
		respondWithPartnerPriceError(w, storage.ErrRelationshipNotFound)
		return
	}
	review, err := service.WithholdStoreRecipes(r.Context(), actor, id)
	if err != nil {
		respondWithPartnerPriceError(w, err)
		return
	}
	respondWithJSON(w, http.StatusOK, toStoreRecipesReviewDTO(*review))
}

func toStoreRecipesReviewDTO(value domain.StoreRecipesReview) openapi.StoreRecipesReview {
	state := openapi.StoreRecipesState("with_recipes")
	switch {
	case value.Withheld:
		state = "without_recipes"
	case !value.Copied:
		state = "not_copied"
	}
	out := openapi.StoreRecipesReview{State: state, Withholdable: value.Withholdable(), Blockers: []openapi.StoreRecipesBlocker{}, FurnitureCount: value.Furniture}
	for _, blocker := range value.Blockers() {
		out.Blockers = append(out.Blockers, openapi.StoreRecipesBlocker(blocker))
	}
	return out
}

func decodePartnerPrices(w http.ResponseWriter, r *http.Request, actor application.RelationshipActor) (application.PartnerPriceCommand, bool) {
	cmd := application.PartnerPriceCommand{RelationshipActor: actor}
	var body openapi.PartnerPriceRequest
	if !decodeGeneratedJSONBody(w, r, &body) {
		return cmd, false
	}
	cmd.RelationshipID, cmd.ExpectedVersion = body.RelationshipID, body.ExpectedVersion
	cmd.Terms = domain.PartnerPriceTerms{PriceBookID: valueOrZero(body.PriceBookID), DiscountPercent: valueOrZero(body.DiscountPercent),
		MinimumMarkupPercent: body.MinimumMarkupPercent, PaymentTerms: valueOrZero(body.PaymentTerms),
		TaxIncluded: valueOrZero(body.TaxIncluded), VisibleToSellers: valueOrZero(body.VisibleToSellers)}
	valid := isValidUUID(cmd.RelationshipID) && (body.PriceBookID == nil || isValidUUID(*body.PriceBookID))
	if body.EffectiveFrom != nil {
		from, err := time.Parse(time.RFC3339Nano, *body.EffectiveFrom)
		valid = valid && err == nil && from.Year() >= 2000 && from.Year() <= 2100
		cmd.Terms.EffectiveFrom = &from
	}
	if !valid {
		respondWithPartnerPriceError(w, application.ErrInvalidPartnerPrices)
	}
	return cmd, valid
}

// storePriceReader admits who sells in the store and reports whether the
// person manages it.
func (s *Server) storePriceReader(w http.ResponseWriter, r *http.Request) (*application.PartnerPriceService, bool, bool) {
	service, _, ok := s.partnerPriceAccess(w, r, false, false, domain.RoleCanSeeStorePrices)
	if !ok {
		return nil, false, false
	}
	return service, domain.AnyRole(actorRoles(claimsFromRequest(r)), domain.RoleCanManageStoreCatalog), true
}

func (s *Server) HandleListStorePrices(w http.ResponseWriter, r *http.Request) {
	service, manager, ok := s.storePriceReader(w, r)
	if !ok {
		return
	}
	lists, err := service.StorePrices(r.Context(), manager)
	if err != nil {
		respondWithPartnerPriceError(w, err)
		return
	}
	out := openapi.StorePriceSummaryList{Items: make([]openapi.StorePriceSummary, 0, len(lists))}
	for _, list := range lists {
		out.Items = append(out.Items, toStorePriceSummaryDTO(list))
	}
	respondWithJSON(w, http.StatusOK, out)
}

func (s *Server) HandleGetStorePrices(w http.ResponseWriter, r *http.Request) {
	service, manager, ok := s.storePriceReader(w, r)
	if !ok {
		return
	}
	list, err := service.StorePriceList(r.Context(), r.PathValue("relationshipId"), manager)
	if err != nil {
		respondWithPartnerPriceError(w, err)
		return
	}
	out := openapi.StorePriceList{Summary: toStorePriceSummaryDTO(*list), Products: make([]openapi.StorePrice, 0, len(list.Prices))}
	for _, price := range list.Prices {
		out.Products = append(out.Products, openapi.StorePrice{ProductID: price.ProductID, ProductCode: price.Code, ProductName: price.Name, Price: price.Price})
	}
	respondWithJSON(w, http.StatusOK, out)
}

func toStorePriceSummaryDTO(value domain.StorePriceList) openapi.StorePriceSummary {
	relationship := value.Relationship
	factory := relationship.Source
	if relationship.Manufacturer() == relationship.Target.ID {
		factory = relationship.Target
	}
	out := openapi.StorePriceSummary{RelationshipID: relationship.ID, Factory: toRelationshipPartyDTO(factory), Version: value.Version,
		EffectiveFrom: value.EffectiveFrom.UTC().Format(time.RFC3339Nano), Currency: value.Currency, TaxIncluded: value.TaxIncluded,
		PaymentTerms: value.PaymentTerms, ProductCount: int64(len(value.Prices))}
	if value.ValidTo != nil {
		until := value.ValidTo.UTC().Format(time.RFC3339Nano)
		out.ValidTo = &until
	}
	return out
}

func toPartnerPricePolicyDTO(value domain.PartnerPricePolicy) openapi.PartnerPricePolicy {
	relationship := value.Relationship
	out := openapi.PartnerPricePolicy{ID: value.ID, RelationshipID: relationship.ID, Store: toRelationshipPartyDTO(relationship.Counterparty(relationship.Manufacturer())),
		Version: value.Version, State: openapi.PartnerPriceState(value.State), PriceBookID: optionalString(value.PriceBookID), PriceBookName: optionalString(value.PriceBookName),
		DiscountPercent: value.DiscountPercent, MinimumMarkupPercent: value.MinimumMarkupPercent, PaymentTerms: value.PaymentTerms, TaxIncluded: value.TaxIncluded,
		VisibleToSellers: value.VisibleToSellers, ProductCount: int64(value.ProductCount),
		EffectiveFrom: value.EffectiveFrom.UTC().Format(time.RFC3339Nano), CreatedAt: value.CreatedAt.UTC().Format(time.RFC3339Nano)}
	if value.PriceBookVersion > 0 {
		out.PriceBookVersion = &value.PriceBookVersion
	}
	return out
}

func respondWithPartnerPriceError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, application.ErrInvalidPartnerPrices):
		respondWithAPIError(w, http.StatusBadRequest, openapi.ApiErrorCodeBadRequest, "Revisá la tienda, la lista, los porcentajes y la fecha", nil)
	case errors.Is(err, application.ErrPartnerPricesNotOfFactory):
		respondWithAPIError(w, http.StatusForbidden, openapi.ApiErrorCodeForbidden, "Esto corresponde al otro taller del vínculo", nil)
	case errors.Is(err, application.ErrStorePricesNotForSellers):
		respondWithAPIError(w, http.StatusForbidden, openapi.ApiErrorCodeForbidden, "Los precios de compra los ve sólo la administración y la gerencia de ventas", nil)
	case errors.Is(err, application.ErrStorePricesNotFound):
		respondWithAPIError(w, http.StatusNotFound, openapi.ApiErrorCodeNotFound, "Esta fábrica todavía no tiene precios vigentes para tu tienda", nil)
	case errors.Is(err, storage.ErrPartnerPriceBookUnavailable):
		respondWithAPIError(w, http.StatusConflict, openapi.ApiErrorCodePriceBookStatusConflict, "Esa lista de precios no está activa o ya venció", nil)
	case errors.Is(err, application.ErrRelationshipNotActive):
		respondWithAPIError(w, http.StatusConflict, openapi.ApiErrorCodeRelationshipNotActive, "El vínculo con esa tienda no está activo o no incluye el catálogo", nil)
	case errors.Is(err, storage.ErrStoreCostsNotReady):
		respondWithAPIError(w, http.StatusConflict, openapi.ApiErrorCodeConflict, "Todavía no se le pueden quitar los costos a esta tienda; revisá qué falta", nil)
	case errors.Is(err, storage.ErrStoreCostsChanged):
		respondWithAPIError(w, http.StatusConflict, openapi.ApiErrorCodeVersionConflict, "Cambió la cantidad de muebles sin precio; revisala antes de confirmar", nil)
	case errors.Is(err, storage.ErrStoreRecipesNotReady):
		respondWithAPIError(w, http.StatusConflict, openapi.ApiErrorCodeConflict, "Todavía no se le pueden ocultar las recetas a esta tienda; revisá qué falta", nil)
	case errors.Is(err, storage.ErrVersionConflict):
		respondWithAPIError(w, http.StatusConflict, openapi.ApiErrorCodeVersionConflict, "Los precios de esta tienda cambiaron; actualizá e intentá de nuevo", nil)
	case errors.Is(err, storage.ErrRelationshipNotFound):
		respondWithRelationshipError(w, err)
	default:
		respondWithFactoryPriceBookError(w, err)
	}
}
