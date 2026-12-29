package api

// Contrato: precios al público de la tienda (#455) — la administración decide,
// quien vende ve el precio y su límite de descuento, y sólo quien dirige la
// tienda ve cuánto paga y cuánto gana.

import (
	"errors"
	"net/http"
	"time"

	openapi "github.com/tiagofur/muebles-backend/internal/api/openapi/generated"
	"github.com/tiagofur/muebles-backend/internal/application"
	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/storage"
)

func registerStoreRetailRoutes(server *Server, mux *http.ServeMux, authMW func(http.Handler) http.Handler) {
	mux.Handle("GET /api/store-retail-policies", authMW(http.HandlerFunc(server.HandleListStoreRetailPolicies)))
	mux.Handle("POST /api/store-retail-policies", authMW(server.RequireIdempotency("store_retail.change", http.HandlerFunc(server.HandleChangeStoreRetailPolicy))))
	// It saves nothing, so it needs no idempotency key.
	mux.Handle("POST /api/store-retail-policies/preview", authMW(http.HandlerFunc(server.HandlePreviewStoreRetailPolicy)))
	mux.Handle("GET /api/store-retail-prices/{relationshipId}", authMW(http.HandlerFunc(server.HandleGetStoreRetailPrices)))
}

func (s *Server) storeRetailService(w http.ResponseWriter, r *http.Request, write bool, can func(domain.UserRole) bool) (*application.StoreRetailService, application.RelationshipActor, bool) {
	_, actor, ok := s.partnerPriceAccess(w, r, false, write, can)
	if !ok {
		return nil, actor, false
	}
	store, ok := s.Store.(application.StoreRetailStore)
	if !ok {
		respondWithError(w, http.StatusServiceUnavailable, "retail prices are unavailable")
		return nil, actor, false
	}
	return application.NewStoreRetailService(store), actor, true
}

func (s *Server) HandleListStoreRetailPolicies(w http.ResponseWriter, r *http.Request) {
	service, actor, ok := s.storeRetailService(w, r, false, domain.RoleCanManageStoreCatalog)
	if !ok {
		return
	}
	limit, ok := catalogPublicationLimit(w, r)
	if !ok {
		return
	}
	relationshipID := r.URL.Query().Get("relationship_id")
	if !isValidUUID(relationshipID) {
		respondWithAPIError(w, http.StatusBadRequest, openapi.ApiErrorCodeBadRequest, "filtro inválido: relationship_id", nil)
		return
	}
	page, err := service.List(r.Context(), actor.OrganizationID, relationshipID, storage.StoreRetailPolicyQuery{Cursor: r.URL.Query().Get("cursor"), Limit: limit})
	if err != nil {
		respondWithStoreRetailError(w, err)
		return
	}
	out := openapi.StoreRetailPolicyPage{Items: make([]openapi.StoreRetailPolicy, 0, len(page.Items)), NextCursor: optionalString(page.NextCursor)}
	for _, item := range page.Items {
		out.Items = append(out.Items, toStoreRetailPolicyDTO(item))
	}
	respondWithJSON(w, http.StatusOK, out)
}

func (s *Server) HandlePreviewStoreRetailPolicy(w http.ResponseWriter, r *http.Request) {
	service, actor, ok := s.storeRetailService(w, r, false, domain.RoleCanManageStoreCatalog)
	if !ok {
		return
	}
	cmd, ok := decodeStoreRetail(w, r, actor)
	if !ok {
		return
	}
	products, err := service.Preview(r.Context(), cmd)
	if err != nil {
		respondWithStoreRetailError(w, err)
		return
	}
	out := openapi.StoreRetailPreview{Currency: cmd.Terms.Currency, Products: make([]openapi.StoreRetailExample, 0, len(products))}
	for _, product := range products {
		line := toStoreRetailPriceDTO(product)
		out.Products = append(out.Products, openapi.StoreRetailExample{ProductID: line.ProductID, ProductCode: line.ProductCode, ProductName: line.ProductName,
			Hidden: line.Hidden, Unavailable: line.Unavailable, Missing: line.Missing, ListPrice: line.ListPrice, Price: line.Price, Fixed: line.Fixed,
			Promotion: line.Promotion, PurchasePrice: product.Purchase, Gain: product.Retail.Gain})
	}
	respondWithJSON(w, http.StatusOK, out)
}

func (s *Server) HandleChangeStoreRetailPolicy(w http.ResponseWriter, r *http.Request) {
	service, actor, ok := s.storeRetailService(w, r, true, domain.RoleCanCommitStoreRetail)
	if !ok {
		return
	}
	cmd, ok := decodeStoreRetail(w, r, actor)
	if !ok {
		return
	}
	policy, err := service.Change(r.Context(), cmd)
	if err != nil {
		respondWithStoreRetailError(w, err)
		return
	}
	respondWithJSON(w, http.StatusCreated, toStoreRetailPolicyDTO(*policy))
}

func (s *Server) HandleGetStoreRetailPrices(w http.ResponseWriter, r *http.Request) {
	service, actor, ok := s.storeRetailService(w, r, false, domain.RoleCanSeeStorePrices)
	if !ok {
		return
	}
	relationshipID := r.PathValue("relationshipId")
	if !isValidUUID(relationshipID) {
		respondWithStoreRetailError(w, storage.ErrCatalogSubscriptionNotFound)
		return
	}
	roles := actorRoles(claimsFromRequest(r))
	list, err := service.Prices(r.Context(), actor.OrganizationID, relationshipID, domain.AnyRole(roles, domain.RoleCanManageStoreCatalog))
	if err != nil {
		respondWithStoreRetailError(w, err)
		return
	}
	policy := list.Policy
	out := openapi.StoreRetailPriceList{Version: policy.Version, EffectiveFrom: policy.EffectiveFrom.UTC().Format(time.RFC3339Nano), Currency: policy.Currency,
		TaxPercent: policy.TaxPercent, TaxIncluded: policy.TaxIncluded, MaxDiscountPercent: policy.DiscountLimit(roles),
		Products: make([]openapi.StoreRetailPrice, 0, len(list.Products))}
	for _, product := range list.Products {
		out.Products = append(out.Products, toStoreRetailPriceDTO(product))
	}
	respondWithJSON(w, http.StatusOK, out)
}

func decodeStoreRetail(w http.ResponseWriter, r *http.Request, actor application.RelationshipActor) (application.StoreRetailCommand, bool) {
	cmd := application.StoreRetailCommand{RelationshipActor: actor}
	var body openapi.StoreRetailPolicyRequest
	if !decodeGeneratedJSONBody(w, r, &body) {
		return cmd, false
	}
	valid := isValidUUID(body.RelationshipID)
	moment := func(raw string) time.Time {
		at, err := time.Parse(time.RFC3339Nano, raw)
		valid = valid && err == nil && at.Year() >= 2000 && at.Year() <= 2100
		return at
	}
	cmd.RelationshipID, cmd.ExpectedVersion = body.RelationshipID, body.ExpectedVersion
	cmd.Terms = domain.StoreRetailTerms{Currency: body.Currency, MarkupPercent: body.MarkupPercent, Rounding: valueOrZero(body.Rounding),
		TaxPercent: valueOrZero(body.TaxPercent), TaxIncluded: valueOrZero(body.TaxIncluded),
		SellerDiscountPercent: valueOrZero(body.SellerDiscountPercent), ManagerDiscountPercent: valueOrZero(body.ManagerDiscountPercent)}
	for _, own := range body.Products {
		valid = valid && isValidUUID(own.ProductID)
		cmd.Terms.Products = append(cmd.Terms.Products, domain.StoreRetailMarkup{ProductID: own.ProductID, MarkupPercent: own.MarkupPercent})
	}
	for _, promotion := range body.Promotions {
		for _, id := range promotion.ProductIds {
			valid = valid && isValidUUID(id)
		}
		cmd.Terms.Promotions = append(cmd.Terms.Promotions, domain.StorePromotion{Name: promotion.Name, DiscountPercent: promotion.DiscountPercent,
			StartsAt: moment(promotion.StartsAt), EndsAt: moment(promotion.EndsAt), ProductIDs: promotion.ProductIds})
	}
	if body.EffectiveFrom != nil {
		from := moment(*body.EffectiveFrom)
		cmd.Terms.EffectiveFrom = &from
	}
	if !valid {
		respondWithStoreRetailError(w, application.ErrInvalidStoreRetail)
	}
	return cmd, valid
}

func toStoreRetailPriceDTO(value application.StoreRetailProduct) openapi.StoreRetailPrice {
	out := openapi.StoreRetailPrice{ProductID: value.ProductID, ProductCode: value.Code, ProductName: value.Name,
		Hidden: value.Hidden, Unavailable: value.Unavailable, Fixed: value.Retail.Fixed}
	if value.Retail.Gap != "" {
		missing := openapi.StoreRetailMissing(value.Retail.Gap)
		out.Missing = &missing
		return out
	}
	out.ListPrice, out.Price = &value.Retail.ListPrice, &value.Retail.Price
	if value.Retail.Promotion != nil {
		out.Promotion = &value.Retail.Promotion.Name
	}
	return out
}

func toStoreRetailPolicyDTO(value domain.StoreRetailPolicy) openapi.StoreRetailPolicy {
	out := openapi.StoreRetailPolicy{ID: value.ID, Version: value.Version, State: openapi.PartnerPriceState(value.State), Currency: value.Currency,
		MarkupPercent: value.MarkupPercent, Products: make([]openapi.StoreRetailMarkup, 0, len(value.Products)),
		Promotions: make([]openapi.StoreRetailPromotion, 0, len(value.Promotions)), Rounding: value.Rounding, TaxPercent: value.TaxPercent, TaxIncluded: value.TaxIncluded,
		SellerDiscountPercent: value.SellerDiscountPercent, ManagerDiscountPercent: value.ManagerDiscountPercent,
		EffectiveFrom: value.EffectiveFrom.UTC().Format(time.RFC3339Nano), CreatedAt: value.CreatedAt.UTC().Format(time.RFC3339Nano)}
	for _, own := range value.Products {
		out.Products = append(out.Products, openapi.StoreRetailMarkup{ProductID: own.ProductID, MarkupPercent: own.MarkupPercent})
	}
	for _, promotion := range value.Promotions {
		out.Promotions = append(out.Promotions, openapi.StoreRetailPromotion{Name: promotion.Name, DiscountPercent: promotion.DiscountPercent,
			StartsAt: promotion.StartsAt.UTC().Format(time.RFC3339Nano), EndsAt: promotion.EndsAt.UTC().Format(time.RFC3339Nano), ProductIds: promotion.ProductIDs})
	}
	return out
}

func respondWithStoreRetailError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, application.ErrInvalidStoreRetail):
		respondWithAPIError(w, http.StatusBadRequest, openapi.ApiErrorCodeBadRequest, "Revisá la moneda, los porcentajes, el redondeo y las promociones", nil)
	case errors.Is(err, storage.ErrStoreRetailPolicyCursorInvalid):
		respondWithAPIError(w, http.StatusBadRequest, openapi.ApiErrorCodeBadRequest, "cursor inválido", nil)
	case errors.Is(err, application.ErrStoreRetailNotDefined):
		respondWithAPIError(w, http.StatusNotFound, openapi.ApiErrorCodeNotFound, "Tu tienda todavía no definió sus precios al público", nil)
	case errors.Is(err, application.ErrRelationshipNotActive):
		respondWithAPIError(w, http.StatusConflict, openapi.ApiErrorCodeRelationshipNotActive, "El vínculo con esa fábrica no está activo o no incluye el catálogo", nil)
	case errors.Is(err, storage.ErrVersionConflict):
		respondWithAPIError(w, http.StatusConflict, openapi.ApiErrorCodeVersionConflict, "Los precios al público cambiaron; actualizá e intentá de nuevo", nil)
	case errors.Is(err, storage.ErrRelationshipNotFound):
		respondWithRelationshipError(w, err)
	default:
		respondWithCatalogSubscriptionError(w, err)
	}
}
