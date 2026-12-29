package api

// Contrato: listas de precios de la fábrica para sus tiendas (#455) — gerencia
// de ventas y administración las preparan; sólo administración activa y retira.

import (
	"errors"
	"net/http"
	"strings"
	"time"

	openapi "github.com/tiagofur/muebles-backend/internal/api/openapi/generated"
	"github.com/tiagofur/muebles-backend/internal/application"
	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/storage"
)

func registerFactoryPriceBookRoutes(server *Server, mux *http.ServeMux, authMW func(http.Handler) http.Handler) {
	// The draft reads the live costs, so its transaction needs one coherent view
	// of the catalog from the start.
	read := func(handler http.HandlerFunc) http.Handler {
		return consistentReleaseCatalogMiddleware(authMW(handler))
	}
	command := func(operation string, handler http.HandlerFunc) http.Handler {
		return consistentReleaseCatalogMiddleware(authMW(server.RequireIdempotency(operation, handler)))
	}
	mux.Handle("GET /api/factory-price-books", read(server.HandleListFactoryPriceBooks))
	mux.Handle("POST /api/factory-price-books", command("factory_price_books.create", server.HandleCreateFactoryPriceBookDraft))
	mux.Handle("GET /api/factory-price-books/{priceBookId}", read(server.HandleGetFactoryPriceBook))
	mux.Handle("PUT /api/factory-price-books/{priceBookId}", command("factory_price_books.update", server.HandleUpdateFactoryPriceBookDraft))
	mux.Handle("GET /api/factory-price-books/{priceBookId}/review", read(server.HandleReviewFactoryPriceBook))
	commands := map[string]http.Handler{
		"activate": command("factory_price_books.activate", server.HandleActivateFactoryPriceBook),
		"retire":   command("factory_price_books.retire", server.HandleRetireFactoryPriceBook),
	}
	mux.HandleFunc("POST /api/factory-price-books/{priceBookCommand}", func(w http.ResponseWriter, r *http.Request) {
		id, name, _ := strings.Cut(r.PathValue("priceBookCommand"), ":")
		handler, ok := commands[name]
		if !ok || !isValidUUID(id) {
			http.NotFound(w, r)
			return
		}
		r.SetPathValue("priceBookId", id)
		handler.ServeHTTP(w, r)
	})
}

// factoryPriceBookAccess admits the roles of one operation in a factory. A
// support session only reads.
func (s *Server) factoryPriceBookAccess(w http.ResponseWriter, r *http.Request, write bool, can func(domain.UserRole) bool,
) (*application.FactoryPriceBookService, application.RelationshipActor, bool) {
	claims := claimsFromRequest(r)
	denied := application.RelationshipActor{}
	if claims == nil || claims.OrgID == "" || (write && claims.Support != nil) || !domain.AnyRole(actorRoles(claims), can) {
		respondWithAPIError(w, http.StatusForbidden, openapi.ApiErrorCodeForbidden, "no tenés permiso para ver o cambiar los precios para las tiendas", nil)
		return nil, denied, false
	}
	organization, err := s.Store.GetOrganizationByID(r.Context(), claims.OrgID)
	if err != nil {
		respondWithInternalError(w, err, "factory price books")
		return nil, denied, false
	}
	if organization.Type != domain.OrganizationTypeFactory {
		respondWithFactoryPriceBookError(w, application.ErrFactoryPriceBookNotAFactory)
		return nil, denied, false
	}
	store, ok := s.Store.(application.FactoryPriceBookStore)
	if !ok {
		respondWithError(w, http.StatusServiceUnavailable, "factory price books are unavailable")
		return nil, denied, false
	}
	if id := r.PathValue("priceBookId"); id != "" && !isValidUUID(id) {
		respondWithFactoryPriceBookError(w, storage.ErrFactoryPriceBookNotFound)
		return nil, denied, false
	}
	return application.NewFactoryPriceBookService(store), relationshipActor(r, claims), true
}

func (s *Server) HandleListFactoryPriceBooks(w http.ResponseWriter, r *http.Request) {
	service, actor, ok := s.factoryPriceBookAccess(w, r, false, domain.RoleCanPrepareFactoryPrices)
	if !ok {
		return
	}
	limit, ok := catalogPublicationLimit(w, r)
	if !ok {
		return
	}
	values := r.URL.Query()
	q := storage.FactoryPriceBookQuery{Status: domain.FactoryPriceBookStatus(values.Get("status")), Cursor: values.Get("cursor"), Limit: limit}
	if q.Status != "" && !domain.IsValidFactoryPriceBookStatus(q.Status) {
		respondWithAPIError(w, http.StatusBadRequest, openapi.ApiErrorCodeBadRequest, "filtro inválido: status", nil)
		return
	}
	page, err := service.List(r.Context(), actor, q)
	if err != nil {
		respondWithFactoryPriceBookError(w, err)
		return
	}
	out := openapi.FactoryPriceBookPage{Items: make([]openapi.FactoryPriceBookSummary, 0, len(page.Items)), NextCursor: optionalString(page.NextCursor)}
	for _, item := range page.Items {
		out.Items = append(out.Items, toFactoryPriceBookSummaryDTO(item))
	}
	respondWithJSON(w, http.StatusOK, out)
}

func (s *Server) HandleGetFactoryPriceBook(w http.ResponseWriter, r *http.Request) {
	service, actor, ok := s.factoryPriceBookAccess(w, r, false, domain.RoleCanPrepareFactoryPrices)
	if !ok {
		return
	}
	book, err := service.Get(r.Context(), actor, r.PathValue("priceBookId"))
	respondWithFactoryPriceBook(w, http.StatusOK, book, err)
}

func (s *Server) HandleReviewFactoryPriceBook(w http.ResponseWriter, r *http.Request) {
	service, actor, ok := s.factoryPriceBookAccess(w, r, false, domain.RoleCanPrepareFactoryPrices)
	if !ok {
		return
	}
	review, err := service.Review(r.Context(), actor, r.PathValue("priceBookId"))
	if err != nil {
		respondWithFactoryPriceBookError(w, err)
		return
	}
	out := openapi.FactoryPriceBookReview{PriceBookID: review.PriceBook.ID, Currency: review.PriceBook.Currency, BasisFingerprint: review.BasisFingerprint,
		Products: make([]openapi.FactoryPriceExample, 0, len(review.Examples)), Issues: toFactoryPriceIssueDTOs(review.Issues)}
	for _, example := range review.Examples {
		out.Products = append(out.Products, openapi.FactoryPriceExample{ProductID: example.ProductID, ProductCode: example.ProductCode, ProductName: example.ProductName,
			Factor: example.Rule.Factor, FixedPrice: example.Rule.Price, Cost: example.Cost, Price: example.Price, BelowCost: example.BelowCost()})
	}
	respondWithJSON(w, http.StatusOK, out)
}

func (s *Server) HandleCreateFactoryPriceBookDraft(w http.ResponseWriter, r *http.Request) {
	service, actor, ok := s.factoryPriceBookAccess(w, r, true, domain.RoleCanPrepareFactoryPrices)
	if !ok {
		return
	}
	terms, ok := decodeFactoryPriceTerms(w, r)
	if !ok {
		return
	}
	book, err := service.CreateDraft(r.Context(), application.FactoryPriceBookCommand{RelationshipActor: actor, Terms: terms})
	respondWithFactoryPriceBook(w, http.StatusCreated, book, err)
}

func (s *Server) HandleUpdateFactoryPriceBookDraft(w http.ResponseWriter, r *http.Request) {
	service, actor, ok := s.factoryPriceBookAccess(w, r, true, domain.RoleCanPrepareFactoryPrices)
	if !ok {
		return
	}
	revision, ok := RequireIfMatch(w, r)
	if !ok {
		return
	}
	terms, ok := decodeFactoryPriceTerms(w, r)
	if !ok {
		return
	}
	book, err := service.UpdateDraft(r.Context(), application.FactoryPriceBookCommand{RelationshipActor: actor,
		PriceBookID: r.PathValue("priceBookId"), ExpectedRevision: revision, Terms: terms})
	respondWithFactoryPriceBook(w, http.StatusOK, book, err)
}

func decodeFactoryPriceTerms(w http.ResponseWriter, r *http.Request) (domain.FactoryPriceTerms, bool) {
	var body openapi.FactoryPriceBookDraftRequest
	if !decodeGeneratedJSONBody(w, r, &body) {
		return domain.FactoryPriceTerms{}, false
	}
	out := domain.FactoryPriceTerms{PublicationID: body.PublicationID, Name: body.Name, Currency: body.Currency, Factor: body.Factor}
	if body.Notes != nil {
		out.Notes = *body.Notes
	}
	valid := isValidUUID(body.PublicationID)
	for _, line := range body.Lines {
		valid = valid && isValidUUID(line.ProductID)
		out.Lines = append(out.Lines, domain.FactoryPriceLine{ProductID: line.ProductID, Factor: line.Factor, Price: line.Price})
	}
	at := func(raw *string) *time.Time {
		if raw == nil {
			return nil
		}
		value, err := time.Parse(time.RFC3339Nano, *raw)
		valid = valid && err == nil && value.Year() >= 2000 && value.Year() <= 2100
		return &value
	}
	out.EffectiveFrom, out.EffectiveTo = at(body.EffectiveFrom), at(body.EffectiveTo)
	if !valid {
		respondWithFactoryPriceBookError(w, application.ErrInvalidFactoryPriceBook)
		return out, false
	}
	return out, true
}

func (s *Server) HandleActivateFactoryPriceBook(w http.ResponseWriter, r *http.Request) {
	service, actor, ok := s.factoryPriceBookAccess(w, r, true, domain.RoleCanCommitFactoryPrices)
	if !ok {
		return
	}
	revision, ok := RequireIfMatch(w, r)
	if !ok {
		return
	}
	var body openapi.ActivateFactoryPriceBookRequest
	if !decodeGeneratedJSONBody(w, r, &body) {
		return
	}
	book, err := service.Activate(r.Context(), application.FactoryPriceBookCommand{RelationshipActor: actor,
		PriceBookID: r.PathValue("priceBookId"), ExpectedRevision: revision, ReviewedFingerprint: body.BasisFingerprint})
	respondWithFactoryPriceBook(w, http.StatusOK, book, err)
}

func (s *Server) HandleRetireFactoryPriceBook(w http.ResponseWriter, r *http.Request) {
	service, actor, ok := s.factoryPriceBookAccess(w, r, true, domain.RoleCanCommitFactoryPrices)
	if !ok {
		return
	}
	revision, ok := RequireIfMatch(w, r)
	if !ok {
		return
	}
	var body openapi.RetireFactoryPriceBookRequest
	if !decodeGeneratedJSONBody(w, r, &body) {
		return
	}
	book, err := service.Retire(r.Context(), application.FactoryPriceBookCommand{RelationshipActor: actor,
		PriceBookID: r.PathValue("priceBookId"), ExpectedRevision: revision, Reason: body.Reason})
	respondWithFactoryPriceBook(w, http.StatusOK, book, err)
}

func respondWithFactoryPriceBook(w http.ResponseWriter, status int, book *domain.FactoryPriceBook, err error) {
	if err != nil {
		respondWithFactoryPriceBookError(w, err)
		return
	}
	lines := make([]openapi.FactoryPriceLine, 0, len(book.Lines))
	for _, line := range book.Lines {
		lines = append(lines, openapi.FactoryPriceLine{ProductID: line.ProductID, Factor: line.Factor, Price: line.Price})
	}
	w.Header().Set("ETag", FormatVersionETag(book.Revision))
	respondWithJSON(w, status, openapi.FactoryPriceBook{Summary: toFactoryPriceBookSummaryDTO(*book), Lines: lines})
}

func toFactoryPriceBookSummaryDTO(value domain.FactoryPriceBook) openapi.FactoryPriceBookSummary {
	at := func(value *time.Time) *string {
		if value == nil {
			return nil
		}
		out := value.UTC().Format(time.RFC3339Nano)
		return &out
	}
	out := openapi.FactoryPriceBookSummary{
		ID: value.ID, Status: openapi.FactoryPriceBookStatus(value.Status), Revision: value.Revision, PublicationID: value.PublicationID,
		Name: value.Name, Notes: value.Notes, Currency: value.Currency, Factor: value.Factor, LineCount: int64(len(value.Lines)),
		EffectiveFrom: at(value.EffectiveFrom), EffectiveTo: at(value.EffectiveTo), RetireReason: optionalString(value.RetireReason),
		CreatedAt: *at(&value.CreatedAt), UpdatedAt: *at(&value.UpdatedAt), ActivatedAt: at(value.ActivatedAt), RetiredAt: at(value.RetiredAt),
	}
	if value.Version > 0 {
		out.Version = &value.Version
	}
	return out
}

func toFactoryPriceIssueDTOs(issues []domain.FactoryPriceIssue) []openapi.FactoryPriceIssue {
	out := make([]openapi.FactoryPriceIssue, 0, len(issues))
	for _, issue := range issues {
		out = append(out, openapi.FactoryPriceIssue{Code: openapi.FactoryPriceIssueCode(issue.Code), ProductID: optionalString(issue.ProductID),
			ProductCode: optionalString(issue.ProductCode), ProductName: optionalString(issue.ProductName), OptionName: optionalString(issue.OptionName)})
	}
	return out
}

func respondWithFactoryPriceBookError(w http.ResponseWriter, err error) {
	var notReady *application.FactoryPriceBookNotReadyError
	switch {
	case errors.Is(err, application.ErrInvalidFactoryPriceBook):
		respondWithAPIError(w, http.StatusBadRequest, openapi.ApiErrorCodeBadRequest, "Revisá el nombre, la moneda, los precios y las fechas de la lista", nil)
	case errors.Is(err, storage.ErrFactoryPriceBookCursorInvalid):
		respondWithAPIError(w, http.StatusBadRequest, openapi.ApiErrorCodeBadRequest, "filtro inválido: cursor", nil)
	case errors.Is(err, application.ErrFactoryPriceBookNotAFactory):
		respondWithAPIError(w, http.StatusForbidden, openapi.ApiErrorCodeForbidden, "Sólo una fábrica tiene listas de precios para tiendas", nil)
	case errors.Is(err, storage.ErrFactoryPriceBookNotFound):
		respondWithAPIError(w, http.StatusNotFound, openapi.ApiErrorCodeNotFound, "No encontramos esa lista de precios", nil)
	case errors.Is(err, storage.ErrCatalogPublicationNotFound):
		respondWithAPIError(w, http.StatusNotFound, openapi.ApiErrorCodeNotFound, "No encontramos esa versión publicada del catálogo", nil)
	case errors.Is(err, storage.ErrVersionConflict):
		respondWithAPIError(w, http.StatusConflict, openapi.ApiErrorCodeVersionConflict, "La lista de precios cambió; actualizá e intentá de nuevo", nil)
	case errors.Is(err, storage.ErrFactoryPriceBookDraftExists):
		respondWithAPIError(w, http.StatusConflict, openapi.ApiErrorCodePriceBookDraftExists, "Ya hay un borrador de lista de precios; seguí con ese", nil)
	case errors.Is(err, application.ErrFactoryPriceBookStatusConflict):
		respondWithAPIError(w, http.StatusConflict, openapi.ApiErrorCodePriceBookStatusConflict, "Esa lista de precios ya no admite este cambio", nil)
	case errors.Is(err, application.ErrFactoryPriceBookStale):
		respondWithAPIError(w, http.StatusConflict, openapi.ApiErrorCodePriceBookDraftStale, "Los costos cambiaron después de la revisión; revisá la lista de nuevo antes de activarla", nil)
	case errors.As(err, &notReady):
		respondWithAPIError(w, http.StatusUnprocessableEntity, openapi.ApiErrorCodePriceBookDraftNotReady, "La lista de precios todavía no se puede activar",
			map[string]any{"issues": toFactoryPriceIssueDTOs(notReady.Issues)})
	default:
		respondWithInternalError(w, err, "factory price book")
	}
}
