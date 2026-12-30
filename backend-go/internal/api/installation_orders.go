package api

// Contrato: qué taller instala cada obra (#457) — decide quien la vendió; el
// taller elegido acepta o devuelve el trabajo. El trabajo de instalación sigue
// en /api/projects/{id}/installation.

import (
	"errors"
	"net/http"
	"time"

	openapi "github.com/tiagofur/muebles-backend/internal/api/openapi/generated"
	"github.com/tiagofur/muebles-backend/internal/application"
	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/storage"
)

func registerInstallationOrderRoutes(server *Server, mux *http.ServeMux, authMW func(http.Handler) http.Handler) {
	const base = "/api/installation-orders"
	mux.Handle("GET "+base, noStoreMiddleware(authMW(http.HandlerFunc(server.HandleListInstallationOrders))))
	mux.Handle("POST "+base, noStoreMiddleware(authMW(server.RequireIdempotency("installation_order.create", http.HandlerFunc(server.HandleCreateInstallationOrder)))))
	mux.Handle("GET "+base+"/{orderId}", noStoreMiddleware(authMW(http.HandlerFunc(server.HandleGetInstallationOrder))))
	mux.Handle("GET "+base+"/{orderId}/work", noStoreMiddleware(authMW(http.HandlerFunc(server.HandleGetInstallationWork))))
	mux.Handle("PUT "+base+"/{orderId}/work", noStoreMiddleware(authMW(http.HandlerFunc(server.HandlePutInstallationWork))))
	mux.Handle("POST "+base+"/{orderId}/work/closeout", noStoreMiddleware(authMW(http.HandlerFunc(server.HandleInstallationWorkCloseout))))
	mux.Handle("POST "+base+"/{orderId}/work/install-units", noStoreMiddleware(authMW(http.HandlerFunc(server.HandleInstallUnits))))
	for _, action := range []domain.InstallationOrderAction{domain.InstallationOrderAssign, domain.InstallationOrderAccept,
		domain.InstallationOrderDecline, domain.InstallationOrderPlan, domain.InstallationOrderCancel} {
		mux.Handle("POST "+base+"/{orderId}/"+string(action), noStoreMiddleware(authMW(server.RequireIdempotency("installation_order."+string(action), server.moveInstallationOrder(action)))))
	}
}

// installationOrderService admits a person of a workshop. A support session only
// reads.
func (s *Server) installationOrderService(w http.ResponseWriter, r *http.Request, write bool) (*application.InstallationOrderService, application.InstallationOrderActor, bool) {
	claims := claimsFromRequest(r)
	if claims == nil || claims.OrgID == "" || (write && claims.Support != nil) {
		respondWithInstallationOrderError(w, domain.ErrInstallationOrderDenied)
		return nil, application.InstallationOrderActor{}, false
	}
	store, ok := s.Store.(application.InstallationOrderStore)
	if !ok {
		respondWithError(w, http.StatusServiceUnavailable, "installation orders are unavailable")
		return nil, application.InstallationOrderActor{}, false
	}
	return application.NewInstallationOrderService(store), application.InstallationOrderActor{RelationshipActor: relationshipActor(r, claims), Roles: actorRoles(claims)}, true
}

func (s *Server) HandleListInstallationOrders(w http.ResponseWriter, r *http.Request) {
	service, actor, ok := s.installationOrderService(w, r, false)
	if !ok {
		return
	}
	limit, ok := catalogPublicationLimit(w, r)
	if !ok {
		return
	}
	query := r.URL.Query()
	q := storage.InstallationOrderQuery{Side: query.Get("side"), State: query.Get("state"), ProjectID: query.Get("project_id"), Cursor: query.Get("cursor"), Limit: limit}
	if (q.Side != "" && q.Side != "assigner" && q.Side != "installer") || (q.State != "" && q.State != "open" && q.State != "closed") ||
		(q.ProjectID != "" && !isValidUUID(q.ProjectID)) {
		respondWithAPIError(w, http.StatusBadRequest, openapi.ApiErrorCodeBadRequest, "filtro inválido: side, state o project_id", nil)
		return
	}
	page, err := service.List(r.Context(), actor, q)
	if err != nil {
		respondWithInstallationOrderError(w, err)
		return
	}
	out := openapi.InstallationOrderPage{Items: make([]openapi.InstallationOrder, 0, len(page.Items)), NextCursor: optionalString(page.NextCursor)}
	for _, item := range page.Items {
		out.Items = append(out.Items, toInstallationOrderDTO(item, actor))
	}
	respondWithJSON(w, http.StatusOK, out)
}

func (s *Server) HandleGetInstallationOrder(w http.ResponseWriter, r *http.Request) {
	service, actor, ok := s.installationOrderService(w, r, false)
	if !ok {
		return
	}
	id := r.PathValue("orderId")
	if !isValidUUID(id) {
		respondWithInstallationOrderError(w, domain.ErrInstallationOrderNotFound)
		return
	}
	order, err := service.Get(r.Context(), actor, id)
	respondWithInstallationOrder(w, http.StatusOK, order, actor, err)
}

func (s *Server) HandleCreateInstallationOrder(w http.ResponseWriter, r *http.Request) {
	service, actor, ok := s.installationOrderService(w, r, true)
	if !ok {
		return
	}
	var body openapi.CreateInstallationOrderRequest
	if !decodeGeneratedJSONBody(w, r, &body) {
		return
	}
	plan, valid := installationOrderPlan(body.ServiceScope, body.ScheduledFrom, body.ScheduledTo)
	if !valid || !isValidUUID(body.ProjectID) || (body.RelationshipID != nil && !isValidUUID(*body.RelationshipID)) {
		respondWithInstallationOrderError(w, domain.ErrInvalidInstallationOrder)
		return
	}
	order, err := service.Create(r.Context(), actor, storage.InstallationOrderCreateCommand{InstallationOrderPlanInput: plan, ProjectID: body.ProjectID,
		Installer: domain.InstallationInstaller(body.Installer), RelationshipID: valueOrZero(body.RelationshipID), Note: valueOrZero(body.Note)})
	respondWithInstallationOrder(w, http.StatusCreated, order, actor, err)
}

func (s *Server) moveInstallationOrder(action domain.InstallationOrderAction) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		service, actor, ok := s.installationOrderService(w, r, true)
		if !ok {
			return
		}
		cmd := storage.InstallationOrderMoveCommand{OrderID: r.PathValue("orderId"), Action: action}
		if cmd.ExpectedVersion, ok = RequireIfMatch(w, r); !ok {
			return
		}
		if !isValidUUID(cmd.OrderID) {
			respondWithInstallationOrderError(w, domain.ErrInstallationOrderNotFound)
			return
		}
		valid := true
		switch action {
		case domain.InstallationOrderAssign:
			var body openapi.AssignInstallationOrderRequest
			if !decodeGeneratedJSONBody(w, r, &body) {
				return
			}
			valid = body.RelationshipID == nil || isValidUUID(*body.RelationshipID)
			cmd.Installer, cmd.RelationshipID, cmd.Note = domain.InstallationInstaller(body.Installer), valueOrZero(body.RelationshipID), valueOrZero(body.Note)
		case domain.InstallationOrderPlan:
			var body openapi.PlanInstallationOrderRequest
			if !decodeGeneratedJSONBody(w, r, &body) {
				return
			}
			cmd.InstallationOrderPlanInput, valid = installationOrderPlan(body.ServiceScope, body.ScheduledFrom, body.ScheduledTo)
			cmd.Note = valueOrZero(body.Note)
		default:
			var body openapi.InstallationOrderNoteRequest
			if !decodeGeneratedJSONBody(w, r, &body) {
				return
			}
			cmd.Note = valueOrZero(body.Note)
		}
		if !valid {
			respondWithInstallationOrderError(w, domain.ErrInvalidInstallationOrder)
			return
		}
		order, err := service.Move(r.Context(), actor, cmd)
		respondWithInstallationOrder(w, http.StatusOK, order, actor, err)
	}
}

func installationOrderPlan(scope, from, to *string) (storage.InstallationOrderPlanInput, bool) {
	first, fromOK := calendarDay(from)
	last, toOK := calendarDay(to)
	return storage.InstallationOrderPlanInput{ServiceScope: valueOrZero(scope), ScheduledFrom: first, ScheduledTo: last}, fromOK && toOK
}

func respondWithInstallationOrder(w http.ResponseWriter, status int, order *domain.InstallationOrder, actor application.InstallationOrderActor, err error) {
	if err != nil {
		respondWithInstallationOrderError(w, err)
		return
	}
	w.Header().Set("ETag", FormatVersionETag(order.Version))
	respondWithJSON(w, status, toInstallationOrderDTO(*order, actor))
}

func toInstallationOrderDTO(value domain.InstallationOrder, actor application.InstallationOrderActor) openapi.InstallationOrder {
	party := func(value *domain.InstallationOrderParty) *openapi.InstallationOrderParty {
		if value == nil {
			return nil
		}
		return &openapi.InstallationOrderParty{ID: value.ID, Name: value.Name}
	}
	day := func(value *time.Time) *string {
		if value == nil {
			return nil
		}
		return optionalString(value.Format(time.DateOnly))
	}
	out := openapi.InstallationOrder{ID: value.ID, ProjectID: value.ProjectID, ProjectName: value.ProjectName, Seller: *party(&value.Seller),
		Manufacturer: party(value.Manufacturer), Installer: party(value.Installer), RelationshipID: optionalString(value.RelationshipID),
		ManufacturingOrderID: optionalString(value.ManufacturingOrderID), Assigns: value.Assigns(actor.OrganizationID), Installs: value.Installs(actor.OrganizationID),
		Status: openapi.InstallationOrderStatus(value.Status), ServiceScope: optionalString(value.ServiceScope), ScheduledFrom: day(value.ScheduledFrom),
		ScheduledTo: day(value.ScheduledTo), Version: value.Version, Actions: []openapi.InstallationOrderAction{},
		CreatedAt: value.CreatedAt.UTC().Format(time.RFC3339Nano), UpdatedAt: value.UpdatedAt.UTC().Format(time.RFC3339Nano)}
	for _, action := range value.ActionsFor(actor.OrganizationID, actor.Roles) {
		out.Actions = append(out.Actions, openapi.InstallationOrderAction(action))
	}
	for _, event := range value.Events {
		item := openapi.InstallationOrderEvent{Action: string(event.Action), ToStatus: openapi.InstallationOrderStatus(event.To),
			Note: optionalString(event.Note), At: event.At.UTC().Format(time.RFC3339Nano)}
		if event.From != "" {
			from := openapi.InstallationOrderStatus(event.From)
			item.FromStatus = &from
		}
		out.Events = append(out.Events, item)
	}
	return out
}

func respondWithInstallationOrderError(w http.ResponseWriter, err error) {
	conflict := func(code openapi.ApiErrorCode, message string) {
		respondWithAPIError(w, http.StatusConflict, code, message, nil)
	}
	switch {
	case errors.Is(err, domain.ErrInvalidInstallationOrder):
		respondWithAPIError(w, http.StatusBadRequest, openapi.ApiErrorCodeBadRequest, "Revisá el taller, las fechas y el texto: al cambiar, devolver o cancelar hay que decir el motivo, de hasta 1000 caracteres", nil)
	case errors.Is(err, storage.ErrInstallationOrderCursorInvalid):
		respondWithAPIError(w, http.StatusBadRequest, openapi.ApiErrorCodeBadRequest, "cursor inválido", nil)
	case errors.Is(err, domain.ErrInstallationOrderNotFound):
		respondWithAPIError(w, http.StatusNotFound, openapi.ApiErrorCodeNotFound, "No encontramos esa instalación entre las de tu taller", nil)
	case errors.Is(err, domain.ErrInstallationOrderDenied), errors.Is(err, application.ErrRelationshipActorDenied):
		respondWithAPIError(w, http.StatusForbidden, openapi.ApiErrorCodeForbidden, "No tenés permiso para ver o decidir esta instalación", nil)
	case errors.Is(err, domain.ErrInstallationOrderInstaller):
		respondWithAPIError(w, http.StatusForbidden, openapi.ApiErrorCodeInstallerNotAuthorized, "El vínculo entre los talleres no permite encargarle esta instalación", nil)
	case errors.Is(err, domain.ErrInstallationOrderExists):
		conflict(openapi.ApiErrorCodeInstallationOrderExists, "Esta obra ya tiene quien la instale")
	case errors.Is(err, domain.ErrInstallationOrderNotReady):
		conflict(openapi.ApiErrorCodeInstallationOrderNotReady, "La obra todavía no se puede instalar: falta que la fábrica acepte el pedido, o la obra ya se cerró o se perdió")
	case errors.Is(err, domain.ErrInstallationByAnother):
		conflict(openapi.ApiErrorCodeInstallationNotInCharge, "Tu taller no está a cargo de esta instalación, o todavía no la aceptó")
	case errors.Is(err, domain.ErrInstallationUnitsNotReady):
		conflict(openapi.ApiErrorCodeInstallationUnitsNotReady, "Sólo se instalan muebles que ya salieron de la fábrica, en una obra sin cerrar")
	case errors.Is(err, domain.ErrInstallationWorkClosed):
		conflict(openapi.ApiErrorCodeInstallationOrderStatusConflict, "La obra ya está cerrada")
	case errors.Is(err, domain.ErrInstallationOrderOpenVisits):
		conflict(openapi.ApiErrorCodeInstallationOpenVisits, "Hay visitas agendadas o en curso; completalas o cancelalas antes de cambiar quién instala")
	case errors.Is(err, domain.ErrInstallationOrderStatusConflict):
		conflict(openapi.ApiErrorCodeInstallationOrderStatusConflict, "La instalación no admite eso en su estado actual")
	case errors.Is(err, storage.ErrVersionConflict):
		conflict(openapi.ApiErrorCodeVersionConflict, "La instalación cambió; actualizá e intentá de nuevo")
	default:
		respondWithInternalError(w, err, "installation order")
	}
}
