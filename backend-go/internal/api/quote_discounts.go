package api

// Contrato: descuentos de la tienda sobre lo que cotizó (#455) — cada puesto
// aplica hasta su límite; lo que pasa de ahí lo decide otra persona de la
// tienda. La fábrica no los ve.

import (
	"context"
	"errors"
	"net/http"
	"time"

	openapi "github.com/tiagofur/muebles-backend/internal/api/openapi/generated"
	"github.com/tiagofur/muebles-backend/internal/application"
	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/storage"
)

func registerQuoteDiscountRoutes(server *Server, mux *http.ServeMux, authMW func(http.Handler) http.Handler) {
	mux.Handle("GET /api/quote-discounts", noStoreMiddleware(authMW(http.HandlerFunc(server.HandleListQuoteDiscounts))))
	mux.Handle("POST /api/quote-discounts/{requestId}/approve", noStoreMiddleware(authMW(server.RequireIdempotency("quote_discount.approve", http.HandlerFunc(server.HandleApproveQuoteDiscount)))))
	mux.Handle("POST /api/quote-discounts/{requestId}/reject", noStoreMiddleware(authMW(server.RequireIdempotency("quote_discount.reject", http.HandlerFunc(server.HandleRejectQuoteDiscount)))))
	mux.Handle("POST /api/quote-discounts/{requestId}/cancel", noStoreMiddleware(authMW(server.RequireIdempotency("quote_discount.cancel", http.HandlerFunc(server.HandleCancelQuoteDiscount)))))
}

func (s *Server) quoteDiscountService(w http.ResponseWriter, r *http.Request, write bool, can func(domain.UserRole) bool) (*application.QuoteDiscountService, application.RelationshipActor, []domain.UserRole, bool) {
	_, actor, ok := s.partnerPriceAccess(w, r, false, write, can)
	if !ok {
		return nil, actor, nil, false
	}
	store, ok := s.Store.(application.QuoteDiscountStore)
	if !ok {
		respondWithError(w, http.StatusServiceUnavailable, "quote discounts are unavailable")
		return nil, actor, nil, false
	}
	return application.NewQuoteDiscountService(store), actor, actorRoles(claimsFromRequest(r)), true
}

// quoteDiscountBody is openapi.QuoteDiscountCommand and says if the percent
// came: 0 takes the discount away, so a missing one cannot mean 0.
type quoteDiscountBody struct {
	DiscountPercent *float64 `json:"discountPercent"`
	Reason          *string  `json:"reason,omitempty"`
}

func decodeQuoteDiscount(w http.ResponseWriter, r *http.Request, body *quoteDiscountBody) bool {
	if !decodeGeneratedJSONBody(w, r, body) {
		return false
	}
	if body.DiscountPercent == nil {
		respondWithQuoteDiscountError(w, domain.ErrInvalidQuoteDiscount)
		return false
	}
	return true
}

// HandlePreviewQuoteDiscount serves POST
// /api/projects/{projectId}/quote-revisions/{quoteRevisionId}:discount-preview.
func (s *Server) HandlePreviewQuoteDiscount(w http.ResponseWriter, r *http.Request) {
	service, actor, roles, ok := s.quoteDiscountService(w, r, false, domain.RoleCanMutateProjects)
	if !ok {
		return
	}
	var body quoteDiscountBody
	if !decodeQuoteDiscount(w, r, &body) {
		return
	}
	out, err := service.Preview(r.Context(), application.QuoteDiscountCommand{RelationshipActor: actor, Roles: roles,
		ProjectID: r.PathValue("projectId"), QuoteRevisionID: r.PathValue("quoteRevisionId"), Percent: *body.DiscountPercent})
	if err != nil {
		respondWithQuoteDiscountError(w, err)
		return
	}
	respondWithJSON(w, http.StatusOK, toQuoteDiscountTermsDTO(*out))
}

// HandleQuoteDiscount serves POST
// /api/projects/{projectId}/quote-revisions/{quoteRevisionId}:discount.
func (s *Server) HandleQuoteDiscount(w http.ResponseWriter, r *http.Request) {
	service, actor, roles, ok := s.quoteDiscountService(w, r, true, domain.RoleCanMutateProjects)
	if !ok {
		return
	}
	var body quoteDiscountBody
	if !decodeQuoteDiscount(w, r, &body) {
		return
	}
	out, err := service.Apply(r.Context(), application.QuoteDiscountCommand{RelationshipActor: actor, Roles: roles,
		ProjectID: r.PathValue("projectId"), QuoteRevisionID: r.PathValue("quoteRevisionId"), Percent: *body.DiscountPercent, Reason: valueOrZero(body.Reason)})
	if err != nil {
		respondWithQuoteDiscountError(w, err)
		return
	}
	result := openapi.QuoteDiscountResult{Outcome: "applied", Terms: toQuoteDiscountTermsDTO(*out)}
	if out.Request != nil {
		request := toQuoteDiscountRequestDTO(*out.Request, actor.UserID)
		result.Outcome, result.Request = "approval_requested", &request
	} else {
		revision := toQuoteRevisionDTO(out.Revision)
		result.QuoteRevision = &revision
	}
	respondWithJSON(w, http.StatusCreated, result)
}

func (s *Server) HandleListQuoteDiscounts(w http.ResponseWriter, r *http.Request) {
	service, actor, roles, ok := s.quoteDiscountService(w, r, false, domain.RoleCanMutateProjects)
	if !ok {
		return
	}
	limit, ok := catalogPublicationLimit(w, r)
	if !ok {
		return
	}
	query := r.URL.Query()
	q := storage.QuoteDiscountQuery{State: query.Get("state"), ProjectID: query.Get("projectId"), Cursor: query.Get("cursor"), Limit: limit}
	if (q.State != "" && q.State != "pending" && q.State != "decided") || (q.ProjectID != "" && !isValidUUID(q.ProjectID)) {
		respondWithAPIError(w, http.StatusBadRequest, openapi.ApiErrorCodeBadRequest, "filtro inválido: state o projectId", nil)
		return
	}
	page, err := service.List(r.Context(), actor.UserID, roles, q)
	if err != nil {
		respondWithQuoteDiscountError(w, err)
		return
	}
	out := openapi.QuoteDiscountRequestPage{Items: make([]openapi.QuoteDiscountRequest, 0, len(page.Items)), NextCursor: optionalString(page.NextCursor)}
	for _, item := range page.Items {
		out.Items = append(out.Items, toQuoteDiscountRequestDTO(item, actor.UserID))
	}
	respondWithJSON(w, http.StatusOK, out)
}

func (s *Server) HandleApproveQuoteDiscount(w http.ResponseWriter, r *http.Request) {
	s.decideQuoteDiscount(w, r, domain.RoleCanDecideQuoteDiscounts, (*application.QuoteDiscountService).Approve)
}

func (s *Server) HandleRejectQuoteDiscount(w http.ResponseWriter, r *http.Request) {
	s.decideQuoteDiscount(w, r, domain.RoleCanDecideQuoteDiscounts, (*application.QuoteDiscountService).Reject)
}

func (s *Server) HandleCancelQuoteDiscount(w http.ResponseWriter, r *http.Request) {
	s.decideQuoteDiscount(w, r, domain.RoleCanMutateProjects, (*application.QuoteDiscountService).Cancel)
}

func (s *Server) decideQuoteDiscount(w http.ResponseWriter, r *http.Request, can func(domain.UserRole) bool,
	decide func(*application.QuoteDiscountService, context.Context, application.QuoteDiscountDecision) (*domain.QuoteDiscountRequest, error),
) {
	service, actor, roles, ok := s.quoteDiscountService(w, r, true, can)
	if !ok {
		return
	}
	id := r.PathValue("requestId")
	if !isValidUUID(id) {
		respondWithQuoteDiscountError(w, domain.ErrQuoteDiscountNotFound)
		return
	}
	var body openapi.QuoteDiscountDecisionRequest
	if !decodeGeneratedJSONBody(w, r, &body) {
		return
	}
	out, err := decide(service, r.Context(), application.QuoteDiscountDecision{RelationshipActor: actor, Roles: roles, DiscountID: id, Note: valueOrZero(body.Note)})
	if err != nil {
		respondWithQuoteDiscountError(w, err)
		return
	}
	respondWithJSON(w, http.StatusOK, toQuoteDiscountRequestDTO(*out, actor.UserID))
}

func toQuoteDiscountTermsDTO(value application.QuoteDiscountOutcome) openapi.QuoteDiscountTerms {
	return openapi.QuoteDiscountTerms{DiscountPercent: value.Terms.Percent, Currency: value.Terms.Currency, CurrentTotal: value.Terms.CurrentTotal,
		FullTotal: value.Terms.FullTotal, Total: value.Terms.Total, LimitPercent: value.Limit, NeedsApproval: value.NeedsApproval()}
}

func toQuoteDiscountRequestDTO(value domain.QuoteDiscountRequest, readerID string) openapi.QuoteDiscountRequest {
	out := openapi.QuoteDiscountRequest{ID: value.ID, ProjectId: value.ProjectID, ProjectName: value.ProjectName, QuoteRevisionId: value.QuoteRevisionID,
		RevisionNumber: int64(value.RevisionNumber), DiscountPercent: value.Percent, Reason: value.Reason, Currency: value.Currency,
		CurrentTotal: value.CurrentTotal, Total: value.Total, State: openapi.QuoteDiscountRequestState(value.State), RequestedBy: value.RequestedBy,
		Mine: value.RequestedByID == readerID, CreatedAt: value.CreatedAt.UTC().Format(time.RFC3339Nano), DecidedBy: optionalString(value.DecidedBy),
		DecisionNote: optionalString(value.DecisionNote), ResultQuoteRevisionId: optionalString(value.ResultQuoteRevisionID)}
	if value.DecidedAt != nil {
		at := value.DecidedAt.UTC().Format(time.RFC3339Nano)
		out.DecidedAt = &at
	}
	return out
}

func respondWithQuoteDiscountError(w http.ResponseWriter, err error) {
	conflict := func(message string) {
		respondWithAPIError(w, http.StatusConflict, openapi.ApiErrorCodeConflict, message, nil)
	}
	switch {
	case errors.Is(err, domain.ErrInvalidQuoteDiscount):
		respondWithAPIError(w, http.StatusBadRequest, openapi.ApiErrorCodeBadRequest, "El descuento va de 0 a menos de 100, con hasta dos decimales, y el texto hasta 500 caracteres", nil)
	case errors.Is(err, domain.ErrQuoteDiscountNeedsReason):
		respondWithAPIError(w, http.StatusBadRequest, openapi.ApiErrorCodeBadRequest, "Escribí el motivo", nil)
	case errors.Is(err, storage.ErrQuoteDiscountCursorInvalid):
		respondWithAPIError(w, http.StatusBadRequest, openapi.ApiErrorCodeBadRequest, "cursor inválido", nil)
	case errors.Is(err, domain.ErrQuoteDiscountNotFound):
		respondWithAPIError(w, http.StatusNotFound, openapi.ApiErrorCodeNotFound, "Ese pedido de descuento no existe", nil)
	case errors.Is(err, domain.ErrQuoteDiscountOverLimit):
		respondWithAPIError(w, http.StatusForbidden, openapi.ApiErrorCodeForbidden, "Ese descuento pasa tu límite; lo tiene que aprobar la administración de la tienda", nil)
	case errors.Is(err, domain.ErrQuoteDiscountOwn):
		respondWithAPIError(w, http.StatusForbidden, openapi.ApiErrorCodeForbidden, "No podés decidir un descuento que pediste vos", nil)
	case errors.Is(err, domain.ErrQuoteDiscountStale), errors.Is(err, domain.ErrQuoteRevisionConflict):
		respondWithAPIError(w, http.StatusConflict, openapi.ApiErrorCodeVersionConflict, "La obra ya tiene una cotización más nueva; pedí el descuento sobre esa", nil)
	case errors.Is(err, domain.ErrQuoteDiscountNotAvailable):
		conflict("Esta cotización no usa los precios al público de la tienda, o el vínculo con la fábrica no está activo; no admite descuento")
	case errors.Is(err, domain.ErrQuoteDiscountNoChange):
		conflict("La cotización ya tiene ese descuento")
	case errors.Is(err, domain.ErrQuoteDiscountPending):
		conflict("Esta cotización ya tiene un descuento esperando aprobación")
	case errors.Is(err, domain.ErrQuoteDiscountDecided):
		conflict("Ese pedido ya se decidió")
	case errors.Is(err, domain.ErrQuoteRevisionExpired):
		respondWithAPIError(w, http.StatusConflict, openapi.ApiErrorCodeQuoteExpired, "La cotización venció; actualizá sus precios antes de dar un descuento", nil)
	default:
		respondWithQuoteLifecycleError(w, err, "discount")
	}
}
