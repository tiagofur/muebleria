package api

// Contrato: pedidos de una tienda a su fábrica (#456) — la tienda envía la
// cotización aceptada; la fábrica la revisa, pregunta, acepta o rechaza. Cada
// taller lee el mismo pedido; nadie ve lo que cobra la tienda.

import (
	"errors"
	"net/http"
	"time"

	openapi "github.com/tiagofur/muebles-backend/internal/api/openapi/generated"
	"github.com/tiagofur/muebles-backend/internal/application"
	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/storage"
)

func registerManufacturingOrderRoutes(server *Server, mux *http.ServeMux, authMW func(http.Handler) http.Handler) {
	const base = "/api/manufacturing-orders"
	mux.Handle("GET "+base, noStoreMiddleware(authMW(http.HandlerFunc(server.HandleListManufacturingOrders))))
	mux.Handle("POST "+base, noStoreMiddleware(authMW(server.RequireIdempotency("manufacturing_order.submit", http.HandlerFunc(server.HandleSubmitManufacturingOrder)))))
	mux.Handle("GET "+base+"/missing", noStoreMiddleware(authMW(http.HandlerFunc(server.HandleListProjectsWithoutOrder))))
	mux.Handle("GET "+base+"/{orderId}", noStoreMiddleware(authMW(http.HandlerFunc(server.HandleGetManufacturingOrder))))
	for path, action := range map[string]domain.ManufacturingOrderAction{
		"start-review": domain.ManufacturingOrderStartReview, "request-clarification": domain.ManufacturingOrderRequestClarification,
		"respond": domain.ManufacturingOrderRespond, "accept": domain.ManufacturingOrderAccept,
		"reject": domain.ManufacturingOrderReject, "cancel": domain.ManufacturingOrderCancel,
		"schedule": domain.ManufacturingOrderSchedule, "reschedule": domain.ManufacturingOrderReschedule,
		"start-production": domain.ManufacturingOrderStartProduction, "mark-ready": domain.ManufacturingOrderMarkReady, "complete": domain.ManufacturingOrderComplete,
	} {
		mux.Handle("POST "+base+"/{orderId}/"+path, noStoreMiddleware(authMW(server.RequireIdempotency("manufacturing_order."+string(action), server.moveManufacturingOrder(action)))))
	}
}

// manufacturingOrderService admits a person of a workshop. The role of each
// side is checked against the order. A support session only reads.
func (s *Server) manufacturingOrderService(w http.ResponseWriter, r *http.Request, write bool) (*application.ManufacturingOrderService, application.ManufacturingOrderActor, bool) {
	claims := claimsFromRequest(r)
	if claims == nil || claims.OrgID == "" || (write && claims.Support != nil) {
		respondWithManufacturingOrderError(w, domain.ErrManufacturingOrderDenied)
		return nil, application.ManufacturingOrderActor{}, false
	}
	store, ok := s.Store.(application.ManufacturingOrderStore)
	if !ok {
		respondWithError(w, http.StatusServiceUnavailable, "manufacturing orders are unavailable")
		return nil, application.ManufacturingOrderActor{}, false
	}
	return application.NewManufacturingOrderService(store), application.ManufacturingOrderActor{RelationshipActor: relationshipActor(r, claims), Roles: actorRoles(claims)}, true
}

func (s *Server) HandleListManufacturingOrders(w http.ResponseWriter, r *http.Request) {
	service, actor, ok := s.manufacturingOrderService(w, r, false)
	if !ok {
		return
	}
	limit, ok := catalogPublicationLimit(w, r)
	if !ok {
		return
	}
	query := r.URL.Query()
	q := storage.ManufacturingOrderQuery{State: query.Get("state"), ProjectID: query.Get("project_id"), RelationshipID: query.Get("relationship_id"),
		Cursor: query.Get("cursor"), Limit: limit}
	side := domain.ManufacturingOrderSide(query.Get("side"))
	switch side {
	case "":
	case domain.ManufacturingOrderStore, domain.ManufacturingOrderFactory:
		q.Sides = []domain.ManufacturingOrderSide{side}
	default:
		respondWithAPIError(w, http.StatusBadRequest, openapi.ApiErrorCodeBadRequest, "filtro inválido: side", nil)
		return
	}
	if (q.State != "" && q.State != "open" && q.State != "closed") || (q.ProjectID != "" && !isValidUUID(q.ProjectID)) ||
		(q.RelationshipID != "" && !isValidUUID(q.RelationshipID)) {
		respondWithAPIError(w, http.StatusBadRequest, openapi.ApiErrorCodeBadRequest, "filtro inválido: state, project_id o relationship_id", nil)
		return
	}
	page, err := service.List(r.Context(), actor, q)
	if err != nil {
		respondWithManufacturingOrderError(w, err)
		return
	}
	out := openapi.ManufacturingOrderPage{Items: make([]openapi.ManufacturingOrder, 0, len(page.Items)), NextCursor: optionalString(page.NextCursor)}
	for _, item := range page.Items {
		out.Items = append(out.Items, toManufacturingOrderDTO(item, actor))
	}
	respondWithJSON(w, http.StatusOK, out)
}

func (s *Server) HandleListProjectsWithoutOrder(w http.ResponseWriter, r *http.Request) {
	service, actor, ok := s.manufacturingOrderService(w, r, false)
	if !ok {
		return
	}
	limit, ok := catalogPublicationLimit(w, r)
	if !ok {
		return
	}
	page, err := service.WithoutOrder(r.Context(), actor, r.URL.Query().Get("cursor"), limit)
	if err != nil {
		respondWithManufacturingOrderError(w, err)
		return
	}
	out := openapi.ProjectWithoutOrderPage{Items: make([]openapi.ProjectWithoutOrder, 0, len(page.Items)), NextCursor: optionalString(page.NextCursor)}
	for _, item := range page.Items {
		dto := openapi.ProjectWithoutOrder{ProjectID: item.ProjectID, ProjectName: item.ProjectName,
			Store: openapi.ManufacturingOrderParty{ID: item.StoreID, Name: item.StoreName}, Evidence: string(item.Evidence()),
			CreatedAt: item.CreatedAt.UTC().Format(time.RFC3339Nano)}
		if item.QuoteRevisionNumber > 0 {
			number := int64(item.QuoteRevisionNumber)
			dto.QuoteRevisionNumber = &number
		}
		if item.ReleasedAt != nil {
			at := item.ReleasedAt.UTC().Format(time.RFC3339Nano)
			dto.ReleasedAt = &at
		}
		out.Items = append(out.Items, dto)
	}
	respondWithJSON(w, http.StatusOK, out)
}

func (s *Server) HandleGetManufacturingOrder(w http.ResponseWriter, r *http.Request) {
	service, actor, ok := s.manufacturingOrderService(w, r, false)
	if !ok {
		return
	}
	id := r.PathValue("orderId")
	if !isValidUUID(id) {
		respondWithManufacturingOrderError(w, domain.ErrManufacturingOrderNotFound)
		return
	}
	order, err := service.Get(r.Context(), actor, id)
	respondWithManufacturingOrder(w, http.StatusOK, order, actor, err)
}

func (s *Server) HandleSubmitManufacturingOrder(w http.ResponseWriter, r *http.Request) {
	service, actor, ok := s.manufacturingOrderService(w, r, true)
	if !ok {
		return
	}
	var body openapi.SubmitManufacturingOrderRequest
	if !decodeGeneratedJSONBody(w, r, &body) {
		return
	}
	requested, valid := calendarDay(body.RequestedDate)
	if !valid || !isValidUUID(body.RelationshipID) || !isValidUUID(body.QuoteRevisionID) {
		respondWithManufacturingOrderError(w, domain.ErrInvalidManufacturingOrder)
		return
	}
	order, err := service.Submit(r.Context(), application.SubmitManufacturingOrderCommand{ManufacturingOrderActor: actor, RelationshipID: body.RelationshipID,
		QuoteRevisionID: body.QuoteRevisionID, RequestedDate: requested, Note: valueOrZero(body.Note)})
	respondWithManufacturingOrder(w, http.StatusCreated, order, actor, err)
}

func (s *Server) moveManufacturingOrder(action domain.ManufacturingOrderAction) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		service, actor, ok := s.manufacturingOrderService(w, r, true)
		if !ok {
			return
		}
		cmd := application.ManufacturingOrderCommand{ManufacturingOrderActor: actor, OrderID: r.PathValue("orderId"), Action: action}
		if cmd.ExpectedVersion, ok = RequireIfMatch(w, r); !ok {
			return
		}
		if !isValidUUID(cmd.OrderID) {
			respondWithManufacturingOrderError(w, domain.ErrManufacturingOrderNotFound)
			return
		}
		switch action {
		case domain.ManufacturingOrderRespond:
			var body openapi.RespondManufacturingOrderRequest
			if !decodeGeneratedJSONBody(w, r, &body) {
				return
			}
			requested, valid := calendarDay(body.RequestedDate)
			if !valid || !isValidUUID(body.QuoteRevisionID) {
				respondWithManufacturingOrderError(w, domain.ErrInvalidManufacturingOrder)
				return
			}
			cmd.QuoteRevisionID, cmd.RequestedDate, cmd.Note = body.QuoteRevisionID, requested, valueOrZero(body.Note)
		case domain.ManufacturingOrderSchedule, domain.ManufacturingOrderReschedule:
			var body openapi.ScheduleManufacturingOrderRequest
			if !decodeGeneratedJSONBody(w, r, &body) {
				return
			}
			committed, valid := calendarDay(&body.CommittedDate)
			if !valid {
				respondWithManufacturingOrderError(w, domain.ErrInvalidManufacturingOrder)
				return
			}
			cmd.CommittedDate, cmd.Note = committed, valueOrZero(body.Note)
		default:
			var body openapi.ManufacturingOrderNoteRequest
			if !decodeGeneratedJSONBody(w, r, &body) {
				return
			}
			cmd.Note = valueOrZero(body.Note)
		}
		order, err := service.Move(r.Context(), cmd)
		respondWithManufacturingOrder(w, http.StatusOK, order, actor, err)
	}
}

// calendarDay reads an optional calendar day.
func calendarDay(value *string) (*time.Time, bool) {
	if value == nil {
		return nil, true
	}
	day, err := time.Parse(time.DateOnly, *value)
	return &day, err == nil
}

func respondWithManufacturingOrder(w http.ResponseWriter, status int, order *domain.ManufacturingOrder, actor application.ManufacturingOrderActor, err error) {
	if err != nil {
		respondWithManufacturingOrderError(w, err)
		return
	}
	w.Header().Set("ETag", FormatVersionETag(order.Version))
	respondWithJSON(w, status, toManufacturingOrderDTO(*order, actor))
}

func toManufacturingOrderDTO(value domain.ManufacturingOrder, actor application.ManufacturingOrderActor) openapi.ManufacturingOrder {
	side := value.SideOf(actor.OrganizationID)
	out := openapi.ManufacturingOrder{ID: value.ID, ProjectID: value.ProjectID, ProjectName: value.ProjectName, RelationshipID: value.RelationshipID,
		Side: openapi.ManufacturingOrderSide(side), Store: openapi.ManufacturingOrderParty{ID: value.StoreID, Name: value.StoreName},
		Factory: openapi.ManufacturingOrderParty{ID: value.FactoryID, Name: value.FactoryName}, Status: openapi.ManufacturingOrderStatus(value.Status),
		Version: value.Version, QuoteReplaced: value.QuoteReplaced, ProgressShared: value.ProgressShared, Actions: []openapi.ManufacturingOrderAction{}, LastNote: optionalString(value.LastNote),
		Current: toManufacturingOrderSubmissionDTO(value.Current), CreatedAt: value.CreatedAt.UTC().Format(time.RFC3339Nano), UpdatedAt: value.UpdatedAt.UTC().Format(time.RFC3339Nano)}
	if value.CommittedDate != nil {
		day := value.CommittedDate.Format(time.DateOnly)
		out.CommittedDate = &day
	}
	for _, action := range value.ActionsFor(side, actor.Roles) {
		out.Actions = append(out.Actions, openapi.ManufacturingOrderAction(action))
	}
	for _, submission := range value.Submissions {
		out.Submissions = append(out.Submissions, toManufacturingOrderSubmissionDTO(submission))
	}
	for _, event := range value.Events {
		item := openapi.ManufacturingOrderEvent{ToStatus: openapi.ManufacturingOrderStatus(event.To), By: openapi.ManufacturingOrderSide(event.By),
			SubmissionNumber: int64(event.SubmissionNumber), Note: optionalString(event.Note), At: event.At.UTC().Format(time.RFC3339Nano)}
		if event.From != "" {
			from := openapi.ManufacturingOrderStatus(event.From)
			item.FromStatus = &from
		}
		if event.CommittedDate != nil {
			day := event.CommittedDate.Format(time.DateOnly)
			item.CommittedDate = &day
		}
		out.Events = append(out.Events, item)
	}
	return out
}

func toManufacturingOrderSubmissionDTO(value domain.ManufacturingOrderSubmission) openapi.ManufacturingOrderSubmission {
	out := openapi.ManufacturingOrderSubmission{Number: int64(value.Number), QuoteRevisionID: value.QuoteRevisionID, QuoteRevisionNumber: int64(value.QuoteRevisionNumber),
		CatalogPublicationID: value.CatalogPublicationID, CatalogVersion: value.CatalogVersion, PricePolicyID: value.PricePolicyID, PriceVersion: value.PriceVersion,
		Currency: value.Currency, TaxIncluded: value.TaxIncluded, Total: value.Total, Note: optionalString(value.Note), SubmittedBy: value.SubmittedBy,
		SubmittedAt: value.SubmittedAt.UTC().Format(time.RFC3339Nano), Items: make([]openapi.ManufacturingOrderItem, 0, len(value.Items))}
	if value.RequestedDate != nil {
		day := value.RequestedDate.Format(time.DateOnly)
		out.RequestedDate = &day
	}
	for _, item := range value.Items {
		out.Items = append(out.Items, openapi.ManufacturingOrderItem{FurnitureInstanceID: item.FurnitureInstanceID, ProductID: item.ProductID,
			ProductCode: item.ProductCode, ProductName: item.ProductName, SourceVersion: item.SourceVersion, Price: item.Price})
	}
	return out
}

func respondWithManufacturingOrderError(w http.ResponseWriter, err error) {
	conflict := func(code openapi.ApiErrorCode, message string, details map[string]any) {
		respondWithAPIError(w, http.StatusConflict, code, message, details)
	}
	var notReady *domain.ManufacturingOrderNotReadyError
	switch {
	case errors.As(err, &notReady):
		units := make([]map[string]string, 0, len(notReady.Units))
		for _, unit := range notReady.Units {
			units = append(units, map[string]string{"furniture_instance_id": unit.FurnitureInstanceID, "name": unit.Name, "reason": string(unit.Reason)})
		}
		message := "La cotización no usa el catálogo y los precios de compra de la fábrica; cotizá de nuevo la obra"
		if len(units) > 0 {
			message = "Hay muebles que la fábrica no publica o que no tienen precio de compra"
		}
		conflict(openapi.ApiErrorCodeManufacturingOrderQuoteIncomplete, message, map[string]any{"units": units})
	case errors.Is(err, domain.ErrInvalidManufacturingOrder):
		respondWithAPIError(w, http.StatusBadRequest, openapi.ApiErrorCodeBadRequest, "Revisá la cotización, la fecha y el texto: el motivo es obligatorio y admite hasta 1000 caracteres", nil)
	case errors.Is(err, storage.ErrManufacturingOrderCursorInvalid):
		respondWithAPIError(w, http.StatusBadRequest, openapi.ApiErrorCodeBadRequest, "cursor inválido", nil)
	case errors.Is(err, domain.ErrManufacturingOrderNotFound):
		respondWithAPIError(w, http.StatusNotFound, openapi.ApiErrorCodeNotFound, "No encontramos ese pedido", nil)
	case errors.Is(err, domain.ErrManufacturingOrderDenied), errors.Is(err, application.ErrRelationshipActorDenied):
		respondWithAPIError(w, http.StatusForbidden, openapi.ApiErrorCodeForbidden, "No tenés permiso para ver o decidir este pedido", nil)
	case errors.Is(err, application.ErrFactoryNotAuthorized):
		respondWithAPIError(w, http.StatusForbidden, openapi.ApiErrorCodeFactoryNotAuthorized, "El vínculo entre los talleres no permite este pedido", nil)
	case errors.Is(err, application.ErrRelationshipNotActive):
		conflict(openapi.ApiErrorCodeRelationshipNotActive, "El vínculo entre los talleres no está activo; el pedido sólo se puede rechazar o cancelar", nil)
	case errors.Is(err, domain.ErrManufacturingOrderExists):
		conflict(openapi.ApiErrorCodeManufacturingOrderExists, "Esta obra ya tiene un pedido en curso con la fábrica", nil)
	case errors.Is(err, domain.ErrManufacturingOrderQuote):
		conflict(openapi.ApiErrorCodeManufacturingOrderQuoteNotAccepted, "Sólo se envía la cotización aceptada de la obra", nil)
	case errors.Is(err, domain.ErrManufacturingOrderQuoteReplaced):
		conflict(openapi.ApiErrorCodeManufacturingOrderQuoteNotAccepted, "La tienda aceptó otra cotización después de enviar el pedido; pedile una aclaración", nil)
	case errors.Is(err, domain.ErrManufacturingOrderStatusConflict):
		conflict(openapi.ApiErrorCodeManufacturingOrderStatusConflict, "El pedido no admite eso en su estado actual", nil)
	case errors.Is(err, storage.ErrVersionConflict):
		conflict(openapi.ApiErrorCodeVersionConflict, "El pedido cambió; actualizá e intentá de nuevo", nil)
	default:
		respondWithInternalError(w, err, "manufacturing order")
	}
}
