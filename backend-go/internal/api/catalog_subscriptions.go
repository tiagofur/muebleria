package api

// Contrato: la tienda usa el catálogo publicado de su fábrica (#454) — su
// administración se suscribe, pasa a una versión nueva y deja de usarlo; quien
// vende lo lee. La fábrica ve qué versión usa cada tienda.

import (
	"errors"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"

	openapi "github.com/tiagofur/muebles-backend/internal/api/openapi/generated"
	"github.com/tiagofur/muebles-backend/internal/application"
	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/storage"
)

func registerCatalogSubscriptionRoutes(server *Server, mux *http.ServeMux, authMW func(http.Handler) http.Handler) {
	read := func(handler http.HandlerFunc) http.Handler { return authMW(handler) }
	command := func(operation string, handler http.HandlerFunc) http.Handler {
		return authMW(server.RequireIdempotency(operation, handler))
	}
	mux.Handle("GET /api/catalog-offers", read(server.HandleListCatalogOffers))
	mux.Handle("GET /api/catalog-subscriptions", read(server.HandleListCatalogSubscriptions))
	mux.Handle("POST /api/catalog-subscriptions", command("catalog_subscriptions.create", server.HandleCreateCatalogSubscription))
	mux.Handle("GET /api/catalog-subscriptions/{subscriptionId}", read(server.HandleGetCatalogSubscription))
	mux.Handle("GET /api/catalog-subscriptions/{subscriptionId}/products", read(server.HandleListCatalogSubscriptionProducts))
	mux.Handle("GET /api/catalog-subscriptions/{subscriptionId}/update", read(server.HandleReviewCatalogSubscriptionUpdate))
	mux.Handle("PUT /api/catalog-subscriptions/{subscriptionId}/products/{productId}", command("catalog_subscriptions.set_product", server.HandleSetStoreCatalogProduct))
	mux.Handle("GET /api/catalog-subscriptions/{subscriptionId}/copies", consistentReleaseCatalogMiddleware(read(server.HandleListStoreCatalogCopies)))
	commands := map[string]http.Handler{
		"apply": command("catalog_subscriptions.apply", server.HandleApplyCatalogSubscriptionUpdate),
		"end":   command("catalog_subscriptions.end", server.HandleEndCatalogSubscription),
		// It compares the live catalog, so it needs one coherent view of it.
		"decide-copies": consistentReleaseCatalogMiddleware(command("catalog_subscriptions.decide_copies", server.HandleDecideStoreCatalogCopies)),
	}
	mux.HandleFunc("POST /api/catalog-subscriptions/{subscriptionCommand}", func(w http.ResponseWriter, r *http.Request) {
		id, name, _ := strings.Cut(r.PathValue("subscriptionCommand"), ":")
		handler, ok := commands[name]
		if !ok || !isValidUUID(id) {
			http.NotFound(w, r)
			return
		}
		r.SetPathValue("subscriptionId", id)
		handler.ServeHTTP(w, r)
	})
}

type catalogSubscriptionAccess int

const (
	// Both parties: every member of the store, and who prepares the catalog in
	// the factory.
	catalogSubscriptionParty catalogSubscriptionAccess = iota
	catalogSubscriptionStoreMember
	// Who decides how the store presents the catalog, in person.
	catalogSubscriptionStoreManager
	// The same people, also through a support session.
	catalogSubscriptionStoreReviewer
	// The administration of the store, in person.
	catalogSubscriptionStoreAdmin
)

func (s *Server) catalogSubscriptionService(w http.ResponseWriter, r *http.Request, access catalogSubscriptionAccess,
) (*application.CatalogSubscriptionService, application.RelationshipActor, bool) {
	claims := claimsFromRequest(r)
	none := application.RelationshipActor{}
	if claims == nil || claims.OrgID == "" {
		respondWithCatalogSubscriptionError(w, application.ErrRelationshipActorDenied)
		return nil, none, false
	}
	organization, err := s.Store.GetOrganizationByID(r.Context(), claims.OrgID)
	if err != nil {
		respondWithInternalError(w, err, "catalog subscriptions")
		return nil, none, false
	}
	roles := actorRoles(claims)
	allowed := organization.Type != domain.OrganizationTypeFactory
	switch {
	case access == catalogSubscriptionStoreAdmin:
		allowed = allowed && claims.Support == nil && domain.AnyRole(roles, domain.RoleCanPublishCatalog)
	case access == catalogSubscriptionStoreManager:
		allowed = allowed && claims.Support == nil && domain.AnyRole(roles, domain.RoleCanManageStoreCatalog)
	case access == catalogSubscriptionStoreReviewer:
		allowed = allowed && domain.AnyRole(roles, domain.RoleCanManageStoreCatalog)
	case access == catalogSubscriptionParty && !allowed:
		allowed = domain.AnyRole(roles, domain.RoleCanMutateCatalog)
	}
	if !allowed {
		respondWithCatalogSubscriptionError(w, application.ErrRelationshipActorDenied)
		return nil, none, false
	}
	store, ok := s.Store.(application.CatalogSubscriptionStore)
	if !ok {
		respondWithError(w, http.StatusServiceUnavailable, "catalog subscriptions are unavailable")
		return nil, none, false
	}
	if id := r.PathValue("subscriptionId"); id != "" && !isValidUUID(id) {
		respondWithCatalogSubscriptionError(w, storage.ErrCatalogSubscriptionNotFound)
		return nil, none, false
	}
	return application.NewCatalogSubscriptionService(store), relationshipActor(r, claims), true
}

func (s *Server) HandleListCatalogOffers(w http.ResponseWriter, r *http.Request) {
	service, actor, ok := s.catalogSubscriptionService(w, r, catalogSubscriptionStoreMember)
	if !ok {
		return
	}
	offers, err := service.Offers(r.Context(), actor.OrganizationID)
	if err != nil {
		respondWithCatalogSubscriptionError(w, err)
		return
	}
	out := openapi.CatalogOfferList{Items: make([]openapi.CatalogFactoryOffer, 0, len(offers))}
	for _, item := range offers {
		out.Items = append(out.Items, openapi.CatalogFactoryOffer{RelationshipID: item.Relationship.ID,
			Factory: toRelationshipPartyDTO(item.Relationship.Counterparty(actor.OrganizationID)), Offer: *toCatalogOfferDTO(&item.Offer)})
	}
	respondWithJSON(w, http.StatusOK, out)
}

func (s *Server) HandleListCatalogSubscriptions(w http.ResponseWriter, r *http.Request) {
	service, _, ok := s.catalogSubscriptionService(w, r, catalogSubscriptionParty)
	if !ok {
		return
	}
	limit, ok := catalogPublicationLimit(w, r)
	if !ok {
		return
	}
	page, err := service.List(r.Context(), r.URL.Query().Get("cursor"), limit)
	if err != nil {
		respondWithCatalogSubscriptionError(w, err)
		return
	}
	out := openapi.StoreCatalogSubscriptionPage{Items: make([]openapi.StoreCatalogSubscription, 0, len(page.Items)), NextCursor: optionalString(page.NextCursor)}
	for _, item := range page.Items {
		out.Items = append(out.Items, toCatalogSubscriptionDTO(item))
	}
	respondWithJSON(w, http.StatusOK, out)
}

func (s *Server) HandleGetCatalogSubscription(w http.ResponseWriter, r *http.Request) {
	service, _, ok := s.catalogSubscriptionService(w, r, catalogSubscriptionParty)
	if !ok {
		return
	}
	subscription, err := service.Get(r.Context(), r.PathValue("subscriptionId"))
	respondWithCatalogSubscription(w, http.StatusOK, subscription, err)
}

func (s *Server) HandleListCatalogSubscriptionProducts(w http.ResponseWriter, r *http.Request) {
	service, actor, ok := s.catalogSubscriptionService(w, r, catalogSubscriptionStoreMember)
	if !ok {
		return
	}
	limit, ok := catalogPublicationLimit(w, r)
	if !ok {
		return
	}
	publicationID := r.URL.Query().Get("publication_id")
	if publicationID != "" && !isValidUUID(publicationID) {
		respondWithAPIError(w, http.StatusBadRequest, openapi.ApiErrorCodeBadRequest, "filtro inválido: publication_id", nil)
		return
	}
	includeHidden := false
	if raw := r.URL.Query().Get("include_hidden"); raw != "" {
		var err error
		if includeHidden, err = strconv.ParseBool(raw); err != nil {
			respondWithAPIError(w, http.StatusBadRequest, openapi.ApiErrorCodeBadRequest, "filtro inválido: include_hidden", nil)
			return
		}
	}
	content, err := service.Content(r.Context(), actor.OrganizationID, r.PathValue("subscriptionId"), publicationID, includeHidden)
	if errors.Is(err, storage.ErrCatalogVersionUnavailable) {
		// Asking for a version is reading: the same answer as for an unknown one.
		respondWithCatalogPublicationError(w, storage.ErrCatalogPublicationNotFound)
		return
	}
	if err != nil {
		respondWithCatalogSubscriptionError(w, err)
		return
	}
	page, more, found := content.Page(r.URL.Query().Get("cursor"), limit)
	if !found {
		respondWithCatalogSubscriptionError(w, storage.ErrCatalogPublicationCursorInvalid)
		return
	}
	base := toCatalogPublicationProductPageDTO(page, more)
	out := openapi.StoreCatalogProductPage{Items: make([]openapi.StoreCatalogProduct, 0, len(base.Items)), Options: base.Options, Categories: base.Categories, NextCursor: base.NextCursor}
	for _, product := range base.Items {
		item := openapi.StoreCatalogProduct{Product: product}
		if overlay, ok := content.Overlays[product.ProductID]; ok {
			dto := toStoreCatalogOverlayDTO(overlay)
			item.Overlay = &dto
		}
		out.Items = append(out.Items, item)
	}
	respondWithJSON(w, http.StatusOK, out)
}

func (s *Server) HandleSetStoreCatalogProduct(w http.ResponseWriter, r *http.Request) {
	service, actor, ok := s.catalogSubscriptionService(w, r, catalogSubscriptionStoreManager)
	if !ok {
		return
	}
	productID := r.PathValue("productId")
	if !isValidUUID(productID) {
		respondWithCatalogSubscriptionError(w, storage.ErrStoreCatalogProductNotFound)
		return
	}
	// A field of the product itself is unknown here and refuses the request.
	var body openapi.StoreCatalogProductRequest
	if !decodeGeneratedJSONBody(w, r, &body) {
		return
	}
	if body.ExpectedVersion < 0 {
		respondWithCatalogSubscriptionError(w, application.ErrInvalidStoreCatalogProduct)
		return
	}
	overlay := domain.StoreCatalogOverlay{ProductID: productID, DisplayName: valueOrZero(body.DisplayName), Description: valueOrZero(body.Description),
		CategoryName: valueOrZero(body.CategoryName), Hidden: valueOrZero(body.Hidden), Unavailable: valueOrZero(body.Unavailable),
		RetailPrice: body.RetailPrice, RetailCurrency: valueOrZero(body.RetailCurrency), Notes: valueOrZero(body.Notes)}
	if body.SortOrder != nil {
		order := int(*body.SortOrder)
		overlay.SortOrder = &order
	}
	saved, err := service.SetProduct(r.Context(), application.StoreCatalogProductCommand{RelationshipActor: actor,
		SubscriptionID: r.PathValue("subscriptionId"), ExpectedVersion: body.ExpectedVersion, Overlay: overlay})
	if err != nil {
		respondWithCatalogSubscriptionError(w, err)
		return
	}
	respondWithJSON(w, http.StatusOK, toStoreCatalogOverlayDTO(*saved))
}

func valueOrZero[T any](value *T) (out T) {
	if value != nil {
		out = *value
	}
	return out
}

func toStoreCatalogOverlayDTO(value domain.StoreCatalogOverlay) openapi.StoreCatalogOverlay {
	out := openapi.StoreCatalogOverlay{ProductID: value.ProductID, DisplayName: value.DisplayName, Description: value.Description, CategoryName: value.CategoryName,
		Hidden: value.Hidden, Unavailable: value.Unavailable, RetailPrice: value.RetailPrice, RetailCurrency: optionalString(value.RetailCurrency),
		Notes: value.Notes, UpdatedAt: value.UpdatedAt.UTC().Format(time.RFC3339Nano), Version: value.Version}
	if value.SortOrder != nil {
		order := int64(*value.SortOrder)
		out.SortOrder = &order
	}
	return out
}

func (s *Server) HandleReviewCatalogSubscriptionUpdate(w http.ResponseWriter, r *http.Request) {
	service, actor, ok := s.catalogSubscriptionService(w, r, catalogSubscriptionStoreMember)
	if !ok {
		return
	}
	review, err := service.ReviewUpdate(r.Context(), actor.OrganizationID, r.PathValue("subscriptionId"))
	if err != nil {
		respondWithCatalogSubscriptionError(w, err)
		return
	}
	respondWithJSON(w, http.StatusOK, openapi.CatalogSubscriptionUpdate{
		SubscriptionID: review.Subscription.ID, CurrentVersion: review.Subscription.CatalogVersion, Update: toCatalogOfferDTO(review.Update),
		Breaking: review.Breaking(), Changes: toCatalogPublicationChangeDTOs(review.Changes),
		CustomizedProductIds: review.CustomizedProductIDs,
	})
}

func (s *Server) HandleCreateCatalogSubscription(w http.ResponseWriter, r *http.Request) {
	service, actor, ok := s.catalogSubscriptionService(w, r, catalogSubscriptionStoreAdmin)
	if !ok {
		return
	}
	var body openapi.CreateCatalogSubscriptionRequest
	if !decodeGeneratedJSONBody(w, r, &body) {
		return
	}
	if !isValidUUID(body.RelationshipID) || !isValidUUID(body.PublicationID) {
		respondWithError(w, http.StatusBadRequest, "relationship_id o publication_id inválido")
		return
	}
	subscription, err := service.Subscribe(r.Context(), application.CatalogSubscriptionCommand{
		RelationshipActor: actor, RelationshipID: body.RelationshipID, PublicationID: body.PublicationID})
	respondWithCatalogSubscription(w, http.StatusCreated, subscription, err)
}

func (s *Server) HandleApplyCatalogSubscriptionUpdate(w http.ResponseWriter, r *http.Request) {
	service, actor, ok := s.catalogSubscriptionService(w, r, catalogSubscriptionStoreAdmin)
	if !ok {
		return
	}
	version, ok := RequireIfMatch(w, r)
	if !ok {
		return
	}
	var body openapi.ApplyCatalogSubscriptionUpdateRequest
	if !decodeGeneratedJSONBody(w, r, &body) {
		return
	}
	if !isValidUUID(body.PublicationID) {
		respondWithError(w, http.StatusBadRequest, "publication_id inválido")
		return
	}
	subscription, err := service.ApplyUpdate(r.Context(), application.CatalogSubscriptionCommand{RelationshipActor: actor,
		SubscriptionID: r.PathValue("subscriptionId"), PublicationID: body.PublicationID, ExpectedVersion: version})
	respondWithCatalogSubscription(w, http.StatusOK, subscription, err)
}

func (s *Server) HandleEndCatalogSubscription(w http.ResponseWriter, r *http.Request) {
	service, actor, ok := s.catalogSubscriptionService(w, r, catalogSubscriptionStoreAdmin)
	if !ok {
		return
	}
	version, ok := RequireIfMatch(w, r)
	if !ok {
		return
	}
	subscription, err := service.End(r.Context(), application.CatalogSubscriptionCommand{RelationshipActor: actor,
		SubscriptionID: r.PathValue("subscriptionId"), ExpectedVersion: version})
	respondWithCatalogSubscription(w, http.StatusOK, subscription, err)
}

func (s *Server) HandleListStoreCatalogCopies(w http.ResponseWriter, r *http.Request) {
	service, actor, ok := s.catalogSubscriptionService(w, r, catalogSubscriptionStoreReviewer)
	if !ok {
		return
	}
	limit, ok := catalogPublicationLimit(w, r)
	if !ok {
		return
	}
	values := r.URL.Query()
	class, decision := domain.CatalogCopyClass(values.Get("classification")), domain.CatalogCopyDecision(values.Get("decision"))
	if (class != "" && !slices.Contains(domain.CatalogCopyClasses, class)) || (decision != "" && !domain.IsValidCatalogCopyDecision(decision)) {
		respondWithAPIError(w, http.StatusBadRequest, openapi.ApiErrorCodeBadRequest, "filtro inválido: classification o decision", nil)
		return
	}
	report, err := service.Copies(r.Context(), actor, r.PathValue("subscriptionId"))
	if err != nil {
		respondWithCatalogSubscriptionError(w, err)
		return
	}
	out := openapi.StoreCatalogCopyPage{Summary: toCatalogCopySummaryDTO(*report), Items: []openapi.StoreCatalogCopy{}}
	copies := slices.DeleteFunc(report.Copies, func(item domain.StoreCatalogCopy) bool {
		return (class != "" && item.Class != class) || (decision != "" && item.Decision != decision)
	})
	if cursor := values.Get("cursor"); cursor != "" {
		at := slices.IndexFunc(copies, func(item domain.StoreCatalogCopy) bool { return item.ModuleID == cursor })
		if at < 0 {
			respondWithCatalogSubscriptionError(w, storage.ErrCatalogPublicationCursorInvalid)
			return
		}
		copies = copies[at+1:]
	}
	if len(copies) > limit {
		copies = copies[:limit]
		out.NextCursor = &copies[limit-1].ModuleID
	}
	for _, item := range copies {
		out.Items = append(out.Items, toStoreCatalogCopyDTO(item))
	}
	respondWithJSON(w, http.StatusOK, out)
}

func (s *Server) HandleDecideStoreCatalogCopies(w http.ResponseWriter, r *http.Request) {
	service, actor, ok := s.catalogSubscriptionService(w, r, catalogSubscriptionStoreAdmin)
	if !ok {
		return
	}
	var body openapi.DecideStoreCatalogCopiesRequest
	if !decodeGeneratedJSONBody(w, r, &body) {
		return
	}
	cmd := application.CatalogCopyCommand{RelationshipActor: actor, SubscriptionID: r.PathValue("subscriptionId"), PublicationID: body.PublicationID}
	valid := isValidUUID(body.PublicationID)
	for _, item := range body.Decisions {
		productID := valueOrZero(item.ProductID)
		valid = valid && isValidUUID(item.ModuleID) && (productID == "" || isValidUUID(productID))
		cmd.Decisions = append(cmd.Decisions, domain.StoreCatalogCopyDecision{ModuleID: item.ModuleID, Decision: domain.CatalogCopyDecision(item.Decision),
			ProductID: productID, Version: item.ExpectedVersion})
	}
	if !valid {
		respondWithCatalogSubscriptionError(w, application.ErrInvalidCatalogCopyDecision)
		return
	}
	report, err := service.DecideCopies(r.Context(), cmd)
	if err != nil {
		respondWithCatalogSubscriptionError(w, err)
		return
	}
	respondWithJSON(w, http.StatusOK, toCatalogCopySummaryDTO(*report))
}

func toCatalogCopySummaryDTO(report application.CatalogCopyReport) openapi.StoreCatalogCopySummary {
	out := openapi.StoreCatalogCopySummary{PublicationID: report.Subscription.PublicationID, CatalogVersion: report.Subscription.CatalogVersion,
		Total: int64(len(report.Copies)), ProductsWithoutCopy: int64(report.ProductsWithoutCopy)}
	for _, item := range report.Copies {
		*map[domain.CatalogCopyClass]*int64{domain.CatalogCopyEquivalent: &out.Equivalent, domain.CatalogCopyCommercial: &out.Commercial,
			domain.CatalogCopyManufacturing: &out.Manufacturing, domain.CatalogCopyUnverified: &out.Unverified, domain.CatalogCopyUnmatched: &out.Unmatched}[item.Class]++
		*map[domain.CatalogCopyDecision]*int64{domain.CatalogCopyPending: &out.Pending, domain.CatalogCopyLinked: &out.Linked, domain.CatalogCopyOwn: &out.Own}[item.Decision]++
	}
	return out
}

func toStoreCatalogCopyDTO(value domain.StoreCatalogCopy) openapi.StoreCatalogCopy {
	out := openapi.StoreCatalogCopy{ModuleID: value.ModuleID, Code: value.Code, Name: value.Name, ProductID: optionalString(value.ProductID), ProductName: optionalString(value.ProductName),
		Classification: openapi.StoreCatalogCopyClassification(value.Class), Areas: make([]openapi.CatalogPublicationArea, 0, len(value.Areas)), Linkable: value.Class.Linkable(),
		Decision: openapi.StoreCatalogCopyDecision(value.Decision), Version: value.Version}
	for _, area := range value.Areas {
		out.Areas = append(out.Areas, openapi.CatalogPublicationArea(area))
	}
	return out
}

func respondWithCatalogSubscription(w http.ResponseWriter, status int, subscription *domain.StoreCatalogSubscription, err error) {
	if err != nil {
		respondWithCatalogSubscriptionError(w, err)
		return
	}
	w.Header().Set("ETag", FormatVersionETag(subscription.Version))
	respondWithJSON(w, status, toCatalogSubscriptionDTO(*subscription))
}

func toCatalogOfferDTO(offer *domain.CatalogOffer) *openapi.CatalogOffer {
	if offer == nil {
		return nil
	}
	return &openapi.CatalogOffer{PublicationID: offer.PublicationID, Version: offer.Version,
		PublishedAt: offer.PublishedAt.UTC().Format(time.RFC3339Nano), ProductCount: int64(offer.ProductCount)}
}

func toCatalogSubscriptionDTO(value domain.StoreCatalogSubscription) openapi.StoreCatalogSubscription {
	out := openapi.StoreCatalogSubscription{
		ID: value.ID, RelationshipID: value.Relationship.ID, Store: toRelationshipPartyDTO(value.Store()), Factory: toRelationshipPartyDTO(value.Factory()),
		Status: openapi.StoreCatalogSubscriptionStatus(value.Status), PublicationID: value.PublicationID, CatalogVersion: value.CatalogVersion,
		PublicationStatus: openapi.CatalogPublicationStatus(value.PublicationStatus), Update: toCatalogOfferDTO(value.Update), CanUpdate: value.CanUpdate(),
		CreatedAt: value.CreatedAt.UTC().Format(time.RFC3339Nano), LastAppliedAt: value.LastAppliedAt.UTC().Format(time.RFC3339Nano), Version: value.Version,
	}
	if value.EndedAt != nil {
		at := value.EndedAt.UTC().Format(time.RFC3339Nano)
		out.EndedAt = &at
	}
	return out
}

func respondWithCatalogSubscriptionError(w http.ResponseWriter, err error) {
	var notEquivalent *application.CatalogCopyNotEquivalentError
	switch {
	case errors.Is(err, storage.ErrCatalogPublicationCursorInvalid):
		respondWithAPIError(w, http.StatusBadRequest, openapi.ApiErrorCodeBadRequest, "filtro inválido: cursor", nil)
	case errors.Is(err, application.ErrRelationshipActorDenied), errors.Is(err, application.ErrCatalogSubscriptionNotOfStore):
		respondWithAPIError(w, http.StatusForbidden, openapi.ApiErrorCodeForbidden, "No tenés permiso para usar el catálogo de una fábrica desde este taller", nil)
	case errors.Is(err, application.ErrRelationshipCapabilityDenied):
		respondWithAPIError(w, http.StatusForbidden, openapi.ApiErrorCodeForbidden, "El vínculo con la fábrica no incluye este permiso del catálogo", nil)
	case errors.Is(err, application.ErrRelationshipNotActive):
		respondWithAPIError(w, http.StatusConflict, openapi.ApiErrorCodeRelationshipNotActive, "El vínculo con la fábrica no está activo", nil)
	case errors.Is(err, storage.ErrRelationshipNotFound):
		respondWithAPIError(w, http.StatusNotFound, openapi.ApiErrorCodeNotFound, "No encontramos ese vínculo", nil)
	case errors.As(err, &notEquivalent):
		copies := make([]openapi.StoreCatalogCopy, 0, len(notEquivalent.Copies))
		for _, item := range notEquivalent.Copies {
			copies = append(copies, toStoreCatalogCopyDTO(item))
		}
		respondWithAPIError(w, http.StatusUnprocessableEntity, openapi.ApiErrorCodeCatalogCopyNotEquivalent,
			"Hay muebles que no se fabrican igual que los de la fábrica; no se guardó ninguna decisión", map[string]any{"copies": copies})
	case errors.Is(err, storage.ErrCatalogCopyProductTaken):
		respondWithAPIError(w, http.StatusConflict, openapi.ApiErrorCodeCatalogCopyProductTaken, "Otro mueble de la tienda ya es ese mueble de la fábrica", nil)
	case errors.Is(err, application.ErrInvalidCatalogCopyDecision):
		respondWithAPIError(w, http.StatusBadRequest, openapi.ApiErrorCodeBadRequest, "Revisá los muebles y las decisiones", nil)
	case errors.Is(err, application.ErrInvalidStoreCatalogProduct):
		respondWithAPIError(w, http.StatusBadRequest, openapi.ApiErrorCodeBadRequest, "Revisá los textos, el orden, el precio y la moneda del mueble", nil)
	case errors.Is(err, storage.ErrStoreCatalogProductNotFound):
		respondWithAPIError(w, http.StatusNotFound, openapi.ApiErrorCodeNotFound, "Ese mueble no está en el catálogo que usa la tienda", nil)
	case errors.Is(err, storage.ErrCatalogSubscriptionNotFound):
		respondWithAPIError(w, http.StatusNotFound, openapi.ApiErrorCodeNotFound, "No encontramos esa suscripción al catálogo", nil)
	case errors.Is(err, storage.ErrVersionConflict):
		respondWithAPIError(w, http.StatusConflict, openapi.ApiErrorCodeVersionConflict, "La suscripción cambió; actualizá e intentá de nuevo", nil)
	case errors.Is(err, storage.ErrCatalogSubscriptionExists):
		respondWithAPIError(w, http.StatusConflict, openapi.ApiErrorCodeCatalogSubscriptionExists, "La tienda ya usa el catálogo de esta fábrica", nil)
	case errors.Is(err, application.ErrCatalogSubscriptionEnded):
		respondWithAPIError(w, http.StatusConflict, openapi.ApiErrorCodeCatalogSubscriptionEnded, "La tienda ya dejó de usar este catálogo", nil)
	case errors.Is(err, storage.ErrCatalogVersionUnavailable):
		respondWithAPIError(w, http.StatusConflict, openapi.ApiErrorCodeCatalogVersionUnavailable, "La fábrica no ofrece esa versión del catálogo; actualizá para ver la vigente", nil)
	default:
		respondWithInternalError(w, err, "catalog subscription")
	}
}
