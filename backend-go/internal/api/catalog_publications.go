package api

// Contrato: publicaciones del catálogo para las tiendas (#454) — ingeniería y
// administración preparan el borrador; sólo administración publica y retira.

import (
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"

	openapi "github.com/tiagofur/muebles-backend/internal/api/openapi/generated"
	"github.com/tiagofur/muebles-backend/internal/application"
	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/storage"
)

const (
	catalogPublicationPageDefault = 50
	catalogPublicationPageMax     = 100
)

func registerCatalogPublicationRoutes(server *Server, mux *http.ServeMux, authMW func(http.Handler) http.Handler) {
	// The draft reads the live catalog, so its transaction needs one coherent
	// view of it from the start.
	read := func(handler http.HandlerFunc) http.Handler {
		return consistentReleaseCatalogMiddleware(authMW(handler))
	}
	command := func(operation string, handler http.HandlerFunc) http.Handler {
		return consistentReleaseCatalogMiddleware(authMW(server.RequireIdempotency(operation, handler)))
	}
	mux.Handle("GET /api/catalog-publications", read(server.HandleListCatalogPublications))
	mux.Handle("POST /api/catalog-publications", command("catalog_publications.create", server.HandleCreateCatalogPublicationDraft))
	mux.Handle("GET /api/catalog-publications/{publicationId}", read(server.HandleGetCatalogPublication))
	mux.Handle("PUT /api/catalog-publications/{publicationId}", command("catalog_publications.update", server.HandleUpdateCatalogPublicationDraft))
	mux.Handle("GET /api/catalog-publications/{publicationId}/products", read(server.HandleListCatalogPublicationProducts))
	mux.Handle("GET /api/catalog-publications/{publicationId}/review", read(server.HandleReviewCatalogPublication))
	commands := map[string]http.Handler{
		"publish": command("catalog_publications.publish", server.HandlePublishCatalogPublication),
		"retire":  command("catalog_publications.retire", server.HandleRetireCatalogPublication),
	}
	mux.HandleFunc("POST /api/catalog-publications/{publicationCommand}", func(w http.ResponseWriter, r *http.Request) {
		id, name, _ := strings.Cut(r.PathValue("publicationCommand"), ":")
		handler, ok := commands[name]
		if !ok || !isValidUUID(id) {
			http.NotFound(w, r)
			return
		}
		r.SetPathValue("publicationId", id)
		handler.ServeHTTP(w, r)
	})
}

// catalogPublicationAccess admits the roles of one operation in a factory. A
// support session only reads.
func (s *Server) catalogPublicationAccess(w http.ResponseWriter, r *http.Request, write bool, can func(domain.UserRole) bool,
) (*application.CatalogPublicationService, application.RelationshipActor, bool) {
	claims := claimsFromRequest(r)
	denied := application.RelationshipActor{}
	if claims == nil || claims.OrgID == "" || (write && claims.Support != nil) || !domain.AnyRole(actorRoles(claims), can) {
		respondWithAPIError(w, http.StatusForbidden, openapi.ApiErrorCodeForbidden, "no tenés permiso para publicar el catálogo", nil)
		return nil, denied, false
	}
	organization, err := s.Store.GetOrganizationByID(r.Context(), claims.OrgID)
	if err != nil {
		respondWithInternalError(w, err, "catalog publications")
		return nil, denied, false
	}
	if organization.Type != domain.OrganizationTypeFactory {
		respondWithCatalogPublicationError(w, application.ErrCatalogPublicationNotAFactory)
		return nil, denied, false
	}
	store, ok := s.Store.(application.CatalogPublicationStore)
	if !ok {
		respondWithError(w, http.StatusServiceUnavailable, "catalog publications are unavailable")
		return nil, denied, false
	}
	if id := r.PathValue("publicationId"); id != "" && !isValidUUID(id) {
		respondWithCatalogPublicationError(w, storage.ErrCatalogPublicationNotFound)
		return nil, denied, false
	}
	return application.NewCatalogPublicationService(store), relationshipActor(r, claims), true
}

func catalogPublicationLimit(w http.ResponseWriter, r *http.Request) (int, bool) {
	raw := r.URL.Query().Get("limit")
	if raw == "" {
		return catalogPublicationPageDefault, true
	}
	limit, err := strconv.Atoi(raw)
	if err != nil || limit < 1 || limit > catalogPublicationPageMax {
		respondWithAPIError(w, http.StatusBadRequest, openapi.ApiErrorCodeBadRequest, "filtro inválido: limit", nil)
		return 0, false
	}
	return limit, true
}

func (s *Server) HandleListCatalogPublications(w http.ResponseWriter, r *http.Request) {
	service, actor, ok := s.catalogPublicationAccess(w, r, false, domain.RoleCanSeeCatalogPublications)
	if !ok {
		return
	}
	limit, ok := catalogPublicationLimit(w, r)
	if !ok {
		return
	}
	values := r.URL.Query()
	q := storage.CatalogPublicationQuery{Status: domain.CatalogPublicationStatus(values.Get("status")), Cursor: values.Get("cursor"), Limit: limit}
	if q.Status != "" && !domain.IsValidCatalogPublicationStatus(q.Status) {
		respondWithAPIError(w, http.StatusBadRequest, openapi.ApiErrorCodeBadRequest, "filtro inválido: status", nil)
		return
	}
	page, err := service.List(r.Context(), actor, q)
	if err != nil {
		respondWithCatalogPublicationError(w, err)
		return
	}
	out := openapi.CatalogPublicationPage{Items: make([]openapi.CatalogPublication, 0, len(page.Items)), NextCursor: optionalString(page.NextCursor)}
	for _, item := range page.Items {
		out.Items = append(out.Items, toCatalogPublicationDTO(item))
	}
	respondWithJSON(w, http.StatusOK, out)
}

func (s *Server) HandleGetCatalogPublication(w http.ResponseWriter, r *http.Request) {
	service, actor, ok := s.catalogPublicationAccess(w, r, false, domain.RoleCanSeeCatalogPublications)
	if !ok {
		return
	}
	publication, err := service.Get(r.Context(), actor, r.PathValue("publicationId"))
	respondWithCatalogPublication(w, http.StatusOK, publication, err)
}

func (s *Server) HandleListCatalogPublicationProducts(w http.ResponseWriter, r *http.Request) {
	service, actor, ok := s.catalogPublicationAccess(w, r, false, domain.RoleCanSeeCatalogPublications)
	if !ok {
		return
	}
	limit, ok := catalogPublicationLimit(w, r)
	if !ok {
		return
	}
	content, err := service.Content(r.Context(), actor, r.PathValue("publicationId"))
	if err != nil {
		respondWithCatalogPublicationError(w, err)
		return
	}
	page, more, found := content.Page(r.URL.Query().Get("cursor"), limit)
	if !found {
		respondWithCatalogPublicationError(w, storage.ErrCatalogPublicationCursorInvalid)
		return
	}
	respondWithJSON(w, http.StatusOK, toCatalogPublicationProductPageDTO(page, more))
}

func (s *Server) HandleReviewCatalogPublication(w http.ResponseWriter, r *http.Request) {
	service, actor, ok := s.catalogPublicationAccess(w, r, false, domain.RoleCanMutateCatalog)
	if !ok {
		return
	}
	review, err := service.Review(r.Context(), actor, r.PathValue("publicationId"))
	if err != nil {
		respondWithCatalogPublicationError(w, err)
		return
	}
	out := openapi.CatalogPublicationReview{
		PublicationID: review.Publication.ID, ProductCount: int64(review.ProductCount), SourceFingerprint: review.SourceFingerprint, Breaking: review.Breaking(),
		Changes: toCatalogPublicationChangeDTOs(review.Changes), Issues: toCatalogPublicationIssueDTOs(review.Issues),
	}
	if review.Base != nil {
		out.BasePublicationID, out.BaseVersion = &review.Base.ID, &review.Base.Version
	}
	respondWithJSON(w, http.StatusOK, out)
}

func toCatalogPublicationChangeDTOs(changes []domain.CatalogPublicationChange) []openapi.CatalogPublicationChange {
	out := make([]openapi.CatalogPublicationChange, 0, len(changes))
	for _, change := range changes {
		dto := openapi.CatalogPublicationChange{Kind: openapi.CatalogPublicationChangeKind(change.Kind), ID: change.ID, Code: change.Code, Name: change.Name,
			Areas: make([]openapi.CatalogPublicationArea, 0, len(change.Areas)), Breaking: change.Breaking}
		for _, area := range change.Areas {
			dto.Areas = append(dto.Areas, openapi.CatalogPublicationArea(area))
		}
		out = append(out, dto)
	}
	return out
}

func (s *Server) HandleCreateCatalogPublicationDraft(w http.ResponseWriter, r *http.Request) {
	service, actor, ok := s.catalogPublicationAccess(w, r, true, domain.RoleCanMutateCatalog)
	if !ok {
		return
	}
	cmd, ok := decodeCatalogPublicationDraft(w, r, actor)
	if !ok {
		return
	}
	publication, err := service.CreateDraft(r.Context(), cmd)
	respondWithCatalogPublication(w, http.StatusCreated, publication, err)
}

func (s *Server) HandleUpdateCatalogPublicationDraft(w http.ResponseWriter, r *http.Request) {
	service, actor, ok := s.catalogPublicationAccess(w, r, true, domain.RoleCanMutateCatalog)
	if !ok {
		return
	}
	revision, ok := RequireIfMatch(w, r)
	if !ok {
		return
	}
	cmd, ok := decodeCatalogPublicationDraft(w, r, actor)
	if !ok {
		return
	}
	cmd.PublicationID, cmd.ExpectedRevision = r.PathValue("publicationId"), revision
	publication, err := service.UpdateDraft(r.Context(), cmd)
	respondWithCatalogPublication(w, http.StatusOK, publication, err)
}

func decodeCatalogPublicationDraft(w http.ResponseWriter, r *http.Request, actor application.RelationshipActor) (application.CatalogPublicationCommand, bool) {
	cmd := application.CatalogPublicationCommand{RelationshipActor: actor}
	var body openapi.CatalogPublicationDraftRequest
	if !decodeGeneratedJSONBody(w, r, &body) {
		return cmd, false
	}
	valid := body.ProductIds != nil
	for _, id := range body.ProductIds {
		valid = valid && isValidUUID(id)
	}
	if !valid {
		respondWithError(w, http.StatusBadRequest, "product_ids inválido")
		return cmd, false
	}
	cmd.ProductIDs = body.ProductIds
	if body.Notes != nil {
		cmd.Notes = *body.Notes
	}
	return cmd, true
}

func (s *Server) HandlePublishCatalogPublication(w http.ResponseWriter, r *http.Request) {
	service, actor, ok := s.catalogPublicationAccess(w, r, true, domain.RoleCanPublishCatalog)
	if !ok {
		return
	}
	revision, ok := RequireIfMatch(w, r)
	if !ok {
		return
	}
	var body openapi.PublishCatalogPublicationRequest
	if !decodeGeneratedJSONBody(w, r, &body) {
		return
	}
	publication, err := service.Publish(r.Context(), application.CatalogPublicationCommand{RelationshipActor: actor,
		PublicationID: r.PathValue("publicationId"), ExpectedRevision: revision, ReviewedFingerprint: body.SourceFingerprint})
	respondWithCatalogPublication(w, http.StatusOK, publication, err)
}

func (s *Server) HandleRetireCatalogPublication(w http.ResponseWriter, r *http.Request) {
	service, actor, ok := s.catalogPublicationAccess(w, r, true, domain.RoleCanPublishCatalog)
	if !ok {
		return
	}
	revision, ok := RequireIfMatch(w, r)
	if !ok {
		return
	}
	var body openapi.RetireCatalogPublicationRequest
	if !decodeGeneratedJSONBody(w, r, &body) {
		return
	}
	publication, err := service.Retire(r.Context(), application.CatalogPublicationCommand{RelationshipActor: actor,
		PublicationID: r.PathValue("publicationId"), ExpectedRevision: revision, Reason: body.Reason})
	respondWithCatalogPublication(w, http.StatusOK, publication, err)
}

func respondWithCatalogPublication(w http.ResponseWriter, status int, publication *domain.CatalogPublication, err error) {
	if err != nil {
		respondWithCatalogPublicationError(w, err)
		return
	}
	w.Header().Set("ETag", FormatVersionETag(publication.Revision))
	respondWithJSON(w, status, toCatalogPublicationDTO(*publication))
}

func toCatalogPublicationDTO(value domain.CatalogPublication) openapi.CatalogPublication {
	at := func(value *time.Time) *string {
		if value == nil {
			return nil
		}
		out := value.UTC().Format(time.RFC3339Nano)
		return &out
	}
	out := openapi.CatalogPublication{
		ID: value.ID, Status: openapi.CatalogPublicationStatus(value.Status), Revision: value.Revision, Notes: value.Notes,
		ProductIds: append([]string{}, value.ProductIDs...), ContentFingerprint: optionalString(value.ContentFingerprint), RetireReason: optionalString(value.RetireReason),
		CreatedAt: *at(&value.CreatedAt), UpdatedAt: *at(&value.UpdatedAt), PublishedAt: at(value.PublishedAt), RetiredAt: at(value.RetiredAt),
	}
	if value.Version > 0 {
		out.Version = &value.Version
	}
	return out
}

func toCatalogPublicationIssueDTOs(issues []domain.CatalogPublicationIssue) []openapi.CatalogPublicationIssue {
	out := make([]openapi.CatalogPublicationIssue, 0, len(issues))
	for _, issue := range issues {
		out = append(out, openapi.CatalogPublicationIssue{Code: openapi.CatalogPublicationIssueCode(issue.Code), ProductID: optionalString(issue.ProductID),
			ProductCode: optionalString(issue.ProductCode), ProductName: optionalString(issue.ProductName), Role: optionalString(issue.Role)})
	}
	return out
}

func toCatalogPublicationProductPageDTO(page domain.CatalogPublicationContent, more bool) openapi.CatalogPublicationProductPage {
	out := openapi.CatalogPublicationProductPage{
		Items:      make([]openapi.CatalogPublicationProduct, 0, len(page.Items)),
		Options:    make([]openapi.CatalogPublicationOption, 0, len(page.Manifest.Options)),
		Categories: make([]openapi.CatalogPublicationCategory, 0, len(page.Manifest.Categories)),
	}
	for _, option := range page.Manifest.Options {
		dto := openapi.CatalogPublicationOption{ID: option.ID, Kind: openapi.CatalogPublicationChoiceKind(option.Kind), Code: option.Code, Name: option.Name, Grain: option.Grain,
			ImageURL: optionalString(option.ImageURL), PreviewColor: optionalString(option.PreviewColor), PreviewTextureURL: optionalString(option.PreviewTextureURL)}
		if option.ThicknessMm > 0 {
			dto.ThicknessMm = &option.ThicknessMm
		}
		out.Options = append(out.Options, dto)
	}
	for _, category := range page.Manifest.Categories {
		out.Categories = append(out.Categories, openapi.CatalogPublicationCategory{ID: category.ID, Name: category.Name, ParentID: optionalString(category.ParentID), SortOrder: int64(category.SortOrder)})
	}
	for _, item := range page.Items {
		out.Items = append(out.Items, toCatalogPublicationProductDTO(item))
	}
	if more {
		out.NextCursor = &page.Items[len(page.Items)-1].Product.ProductID
	}
	return out
}

func toCatalogPublicationProductDTO(item domain.CatalogPublicationItem) openapi.CatalogPublicationProduct {
	integer := func(value *int) *int64 {
		if value == nil {
			return nil
		}
		out := int64(*value)
		return &out
	}
	product := item.Product
	out := openapi.CatalogPublicationProduct{
		ProductID: product.ProductID, SourceVersion: item.SourceVersion, Checksum: item.Checksum, Code: product.Code, Name: product.Name,
		CategoryID: optionalString(product.CategoryID), FurnitureType: product.FurnitureType, PanelThicknessDim: optionalString(product.PanelThicknessDim),
		ImageURL: optionalString(product.ImageURL), WidthMm: int64(product.WidthMm), HeightMm: int64(product.HeightMm), DepthMm: int64(product.DepthMm),
		BaseMode: product.BaseMode, BaseClearanceMm: integer(product.BaseClearanceMm),
		Presets:    make([]openapi.CatalogPublicationMeasures, 0, len(product.Presets)),
		Parameters: make([]openapi.CatalogPublicationParameter, 0, len(product.Parameters)),
		Choices:    make([]openapi.CatalogPublicationChoice, 0, len(product.Choices)),
	}
	for _, preset := range product.Presets {
		out.Presets = append(out.Presets, openapi.CatalogPublicationMeasures{Name: optionalString(preset.Name),
			WidthMm: int64(preset.WidthMm), HeightMm: int64(preset.HeightMm), DepthMm: int64(preset.DepthMm)})
	}
	for _, parameter := range product.Parameters {
		dto := openapi.CatalogPublicationParameter{Name: parameter.Name, Label: parameter.Label, Type: openapi.FurnitureParameterType(parameter.Type),
			Category: openapi.FurnitureParameterCategory(parameter.Category), Required: parameter.Required, Min: parameter.Min, Max: parameter.Max, Step: parameter.Step,
			MaxLength: integer(parameter.MaxLength), Options: parameter.Options}
		if parameter.Unit != "" {
			unit := openapi.FurnitureParameterUnit(parameter.Unit)
			dto.Unit = &unit
		}
		if parameter.DefaultValue != nil {
			dto.DefaultValue = &parameter.DefaultValue
		}
		if parameter.Integer {
			dto.Integer = &parameter.Integer
		}
		out.Parameters = append(out.Parameters, dto)
	}
	for _, choice := range product.Choices {
		out.Choices = append(out.Choices, openapi.CatalogPublicationChoice{Role: choice.Role, Name: choice.Name,
			Kind: openapi.CatalogPublicationChoiceKind(choice.Kind), Required: choice.Required, OptionIds: append([]string{}, choice.OptionIDs...)})
	}
	return out
}

func respondWithCatalogPublicationError(w http.ResponseWriter, err error) {
	var notReady *application.CatalogPublicationNotReadyError
	switch {
	case errors.Is(err, application.ErrInvalidCatalogPublication):
		respondWithAPIError(w, http.StatusBadRequest, openapi.ApiErrorCodeBadRequest, "Revisá los muebles, las notas y el motivo de la publicación", nil)
	case errors.Is(err, storage.ErrCatalogPublicationCursorInvalid):
		respondWithAPIError(w, http.StatusBadRequest, openapi.ApiErrorCodeBadRequest, "filtro inválido: cursor", nil)
	case errors.Is(err, application.ErrCatalogPublicationNotAFactory):
		respondWithAPIError(w, http.StatusForbidden, openapi.ApiErrorCodeForbidden, "Sólo una fábrica publica su catálogo", nil)
	case errors.Is(err, storage.ErrCatalogPublicationNotFound):
		respondWithAPIError(w, http.StatusNotFound, openapi.ApiErrorCodeNotFound, "No encontramos esa versión del catálogo", nil)
	case errors.Is(err, storage.ErrVersionConflict):
		respondWithAPIError(w, http.StatusConflict, openapi.ApiErrorCodeVersionConflict, "La versión del catálogo cambió; actualizá e intentá de nuevo", nil)
	case errors.Is(err, storage.ErrCatalogPublicationDraftExists):
		respondWithAPIError(w, http.StatusConflict, openapi.ApiErrorCodeCatalogDraftExists, "Ya hay un borrador del catálogo; seguí con ese", nil)
	case errors.Is(err, application.ErrCatalogPublicationStatusConflict):
		respondWithAPIError(w, http.StatusConflict, openapi.ApiErrorCodeCatalogPublicationStatusConflict, "Esa versión del catálogo ya no admite este cambio", nil)
	case errors.Is(err, application.ErrCatalogPublicationStale):
		respondWithAPIError(w, http.StatusConflict, openapi.ApiErrorCodeCatalogDraftStale, "El catálogo cambió después de la revisión; revisalo de nuevo antes de publicar", nil)
	case errors.As(err, &notReady):
		respondWithAPIError(w, http.StatusUnprocessableEntity, openapi.ApiErrorCodeCatalogDraftNotReady, "El borrador todavía no se puede publicar",
			map[string]any{"issues": toCatalogPublicationIssueDTOs(notReady.Issues)})
	default:
		respondWithInternalError(w, err, "catalog publication")
	}
}
