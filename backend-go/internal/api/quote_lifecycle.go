package api

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"regexp"
	"strings"

	openapi "github.com/tiagofur/muebles-backend/internal/api/openapi/generated"
	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/domain/engine"
	"github.com/tiagofur/muebles-backend/internal/storage"
)

var designWorkingFingerprintPattern = regexp.MustCompile(`^sha256-[0-9a-f]{64}$`)

// #571 / WEB-DT-4: commercial QuoteRevision lifecycle API (ADR-0003,
// digital-thread §§15–16, 25).
//
// POST /api/projects/{projectId}/quote-revisions converts the project's
// current editable commercial state into the FIRST immutable draft revision.
// The client sends no commercial payload — the server snapshots quote lines,
// their materialized physical units, authored design truth and catalog
// definitions. POST .../{quoteRevisionId}:publish and :accept are the explicit
// lifecycle commands on an exact revision; acceptance supersedes the previous
// accepted revision atomically in one server-side transaction.

// quoteRevisionCommandRouter adapts the command-oriented OpenAPI path
// /api/projects/{projectId}/quote-revisions/{quoteRevisionId}:{command} to
// net/http's ServeMux (same pattern as designRevisionCommandRouter). The
// wildcard must occupy an entire segment, so the revisionId:command segment is
// captured and split here.
func quoteRevisionCommandRouter(commands map[string]http.Handler) http.Handler {
	return colonCommandRouter("quoteRevisionCommand", "quoteRevisionId", commands)
}

// colonCommandRouter splits a captured "{id}:{command}" segment (wildcard
// segmentParam) into the idParam path value and dispatches the command.
func colonCommandRouter(segmentParam, idParam string, commands map[string]http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		segment := r.PathValue(segmentParam)
		id, command, ok := strings.Cut(segment, ":")
		if !ok || id == "" || command == "" || strings.Contains(command, ":") {
			http.NotFound(w, r)
			return
		}
		handler, ok := commands[command]
		if !ok {
			http.NotFound(w, r)
			return
		}
		r.SetPathValue(idParam, id)
		handler.ServeHTTP(w, r)
	})
}

// HandleCreateInitialQuoteRevision serves POST
// /api/projects/{projectId}/quote-revisions.
func (s *Server) HandleCreateInitialQuoteRevision(w http.ResponseWriter, r *http.Request) {
	claims := claimsFromRequest(r)
	if claims == nil {
		respondWithError(w, http.StatusUnauthorized, "invalid token")
		return
	}
	if !requirePermission(w, domain.AnyRole(actorRoles(claims), domain.RoleCanMutateProjects), "no tenés permiso para crear revisiones de cotización en esta obra") {
		return
	}

	projectID := r.PathValue("projectId")
	if !isValidUUID(projectID) {
		respondWithAPIError(w, http.StatusBadRequest, openapi.ApiErrorCodeBadRequest, "projectId inválido", nil)
		return
	}

	var payload openapi.CreateInitialQuoteRevisionRequest
	limitJSONBody(w, r)
	if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
		if bodyTooLarge(w, err) {
			return
		}
		respondWithAPIError(w, http.StatusBadRequest, openapi.ApiErrorCodeBadRequest, "cuerpo de solicitud inválido", nil)
		return
	}
	notes := ""
	if payload.Notes != nil {
		notes = strings.TrimSpace(*payload.Notes)
	}
	// #642 legacy recovery: an explicit exact base modernizes a snapshot-less
	// legacy latest revision into the next revision with canonical authority.
	baseQuoteRevisionID := ""
	if payload.BaseQuoteRevisionId != nil {
		baseQuoteRevisionID = strings.TrimSpace(*payload.BaseQuoteRevisionId)
		if baseQuoteRevisionID != "" && !isValidUUID(baseQuoteRevisionID) {
			respondWithAPIError(w, http.StatusBadRequest, openapi.ApiErrorCodeBadRequest, "baseQuoteRevisionId debe ser un UUID válido", nil)
			return
		}
	}

	result, err := s.Store.CreateInitialQuoteRevision(r.Context(), storage.CreateInitialQuoteRevisionCommand{
		ProjectID:           projectID,
		Notes:               notes,
		BaseQuoteRevisionID: baseQuoteRevisionID,
		ActorUserID:         claims.UserID,
		IP:                  clientIP(r),
		RequestID:           RequestIDFromContext(r.Context()),
	})
	if err != nil {
		respondWithQuoteLifecycleError(w, err, "create")
		return
	}

	// #642/#1239: cost-blind actors get the same redacted snapshot policy as
	// the design-first create and the revision list — sale price (commercial
	// truth) stays, the workshop cost stack does not.
	revision := result.Revision
	if !s.actorCanViewCosts(r) {
		redacted := *revision
		redacted.CommercialSnapshot = domain.RedactQuoteCommercialSnapshot(revision.CommercialSnapshot)
		revision = &redacted
	}
	respondWithJSON(w, http.StatusCreated, toQuoteRevisionDTO(revision))
}

// HandleCreateInitialDesignQuoteRevision serves the design-first Q1 command.
func (s *Server) HandleCreateInitialDesignQuoteRevision(w http.ResponseWriter, r *http.Request) {
	claims := claimsFromRequest(r)
	if claims == nil {
		respondWithError(w, http.StatusUnauthorized, "invalid token")
		return
	}
	if !requirePermission(w, domain.AnyRole(actorRoles(claims), domain.RoleCanMutateProjects), "no tenés permiso para crear revisiones de cotización en esta obra") {
		return
	}
	projectID, designID := r.PathValue("projectId"), r.PathValue("designId")
	if !isValidUUID(projectID) || !isValidUUID(designID) {
		respondWithAPIError(w, http.StatusBadRequest, openapi.ApiErrorCodeBadRequest, "projectId o designId inválido", nil)
		return
	}
	var payload openapi.CreateInitialDesignQuoteRevisionRequest
	if !decodeGeneratedJSONBody(w, r, &payload) {
		return
	}
	if strings.TrimSpace(payload.WorkingVersion) == "" || !designWorkingFingerprintPattern.MatchString(payload.WorkingFingerprint) {
		respondWithAPIError(w, http.StatusBadRequest, openapi.ApiErrorCodeBadRequest, "workingVersion y workingFingerprint son obligatorios", nil)
		return
	}
	notes := ""
	if payload.Notes != nil {
		notes = strings.TrimSpace(*payload.Notes)
	}
	result, err := s.Store.CreateInitialDesignQuoteRevision(r.Context(), storage.CreateInitialDesignQuoteRevisionCommand{
		ProjectID: projectID, DesignID: designID,
		WorkingVersion: strings.TrimSpace(payload.WorkingVersion), WorkingFingerprint: strings.TrimSpace(payload.WorkingFingerprint),
		Notes: notes, ActorUserID: claims.UserID, IP: clientIP(r), RequestID: RequestIDFromContext(r.Context()),
	})
	if err != nil {
		if errors.Is(err, domain.ErrDesignRevisionConflict) {
			respondWithAPIError(w, http.StatusConflict, openapi.ApiErrorCodeVersionConflict, "El working copy del diseño cambió: actualizá la proyección antes de cotizar", nil)
			return
		}
		respondWithQuoteLifecycleError(w, err, "create")
		return
	}
	revision := result.Revision
	if !s.actorCanViewCosts(r) {
		redacted := *revision
		redacted.CommercialSnapshot = domain.RedactQuoteCommercialSnapshot(revision.CommercialSnapshot)
		revision = &redacted
	}
	respondWithJSON(w, http.StatusCreated, toQuoteRevisionDTO(revision))
}

// HandleQuoteRevisionPublish serves POST
// /api/projects/{projectId}/quote-revisions/{quoteRevisionId}:publish.
func (s *Server) HandleQuoteRevisionPublish(w http.ResponseWriter, r *http.Request) {
	claims := claimsFromRequest(r)
	if claims == nil {
		respondWithError(w, http.StatusUnauthorized, "invalid token")
		return
	}
	if !requirePermission(w, domain.AnyRole(actorRoles(claims), domain.RoleCanMutateProjects), "no tenés permiso para publicar revisiones de cotización") {
		return
	}

	projectID := r.PathValue("projectId")
	quoteRevisionID := r.PathValue("quoteRevisionId")
	if !isValidUUID(projectID) || !isValidUUID(quoteRevisionID) {
		respondWithAPIError(w, http.StatusBadRequest, openapi.ApiErrorCodeBadRequest, "projectId o quoteRevisionId inválido", nil)
		return
	}

	rev, err := s.Store.PublishQuoteRevision(r.Context(), storage.QuoteRevisionLifecycleCommand{
		ProjectID:       projectID,
		QuoteRevisionID: quoteRevisionID,
		ActorUserID:     claims.UserID,
		IP:              clientIP(r),
		RequestID:       RequestIDFromContext(r.Context()),
	})
	if err != nil {
		respondWithQuoteLifecycleError(w, err, "publish")
		return
	}
	respondWithJSON(w, http.StatusOK, toQuoteRevisionDTO(rev))
}

// HandleQuoteRevisionAccept serves POST
// /api/projects/{projectId}/quote-revisions/{quoteRevisionId}:accept.
func (s *Server) HandleQuoteRevisionAccept(w http.ResponseWriter, r *http.Request) {
	claims := claimsFromRequest(r)
	if claims == nil {
		respondWithError(w, http.StatusUnauthorized, "invalid token")
		return
	}
	if !requirePermission(w, domain.AnyRole(actorRoles(claims), domain.RoleCanAcceptQuoteRevisions), "no tenés permiso para aceptar revisiones de cotización") {
		return
	}

	projectID := r.PathValue("projectId")
	quoteRevisionID := r.PathValue("quoteRevisionId")
	if !isValidUUID(projectID) || !isValidUUID(quoteRevisionID) {
		respondWithAPIError(w, http.StatusBadRequest, openapi.ApiErrorCodeBadRequest, "projectId o quoteRevisionId inválido", nil)
		return
	}

	// #1648: optional body {acknowledgeExpired}. An empty body keeps the
	// pre-#1648 contract (no acknowledgement).
	var body openapi.AcceptQuoteRevisionRequest
	if r.Body != nil && r.ContentLength != 0 {
		raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxJSONBodyBytes))
		if err != nil {
			respondWithAPIError(w, http.StatusBadRequest, openapi.ApiErrorCodeBadRequest, "cuerpo inválido", nil)
			return
		}
		if len(bytes.TrimSpace(raw)) > 0 {
			dec := json.NewDecoder(bytes.NewReader(raw))
			dec.DisallowUnknownFields()
			if err := dec.Decode(&body); err != nil {
				respondWithAPIError(w, http.StatusBadRequest, openapi.ApiErrorCodeBadRequest, "cuerpo inválido", nil)
				return
			}
		}
	}

	result, err := s.Store.AcceptQuoteRevision(r.Context(), storage.QuoteRevisionLifecycleCommand{
		ProjectID:          projectID,
		QuoteRevisionID:    quoteRevisionID,
		ActorUserID:        claims.UserID,
		IP:                 clientIP(r),
		RequestID:          RequestIDFromContext(r.Context()),
		AcknowledgeExpired: body.AcknowledgeExpired != nil && *body.AcknowledgeExpired,
	})
	if err != nil {
		respondWithQuoteLifecycleError(w, err, "accept")
		return
	}
	respondWithJSON(w, http.StatusOK, toQuoteRevisionDTO(result.Revision))
}

// respondWithQuoteLifecycleError maps the storage verdicts to the API error
// taxonomy. Missing, foreign and cross-project objects share the uniform 404
// (no existence oracle); lifecycle violations are typed 409s; ownership stays
// 403. The command discriminates only the conflict copy.
func respondWithQuoteLifecycleError(w http.ResponseWriter, err error, command string) {
	var unpriceable *engine.UnitParametersError
	var missing *domain.MissingRetailPricesError
	var unavailable *domain.QuoteChoiceUnavailableError
	switch {
	case errors.Is(err, domain.ErrInvalidRevisionID):
		respondWithAPIError(w, http.StatusBadRequest, openapi.ApiErrorCodeBadRequest, "revision ID inválido", nil)
	case errors.Is(err, domain.ErrDesignNotFound):
		respondWithAPIError(w, http.StatusNotFound, openapi.ApiErrorCodeNotFound, "proyecto no encontrado", nil)
	case errors.Is(err, domain.ErrQuoteRevisionNotFound):
		respondWithAPIError(w, http.StatusNotFound, openapi.ApiErrorCodeNotFound, "La revisión de cotización no existe en esta obra", nil)
	case errors.Is(err, domain.ErrFurnitureInstanceProjectNotWritable):
		respondWithAPIError(w, http.StatusForbidden, openapi.ApiErrorCodeForbidden, "Sólo la organización dueña de la obra puede administrar sus cotizaciones", nil)
	case errors.Is(err, domain.ErrQuoteRevisionAccepted):
		respondWithAPIError(w, http.StatusConflict, openapi.ApiErrorCodeConflict, "La obra ya tiene una cotización aceptada por el flujo operacional: reabrila antes de crear la revisión comercial inicial", nil)
	case errors.Is(err, domain.ErrQuoteRevisionConflict):
		// The #393 writer rejects a baseless create once revisions exist: the
		// initial command is Q1-only by contract (requote owns Q2+).
		respondWithAPIError(w, http.StatusConflict, openapi.ApiErrorCodeConflict, "Esta obra ya tiene una revisión de cotización: las revisiones siguientes se crean desde la reconciliación (requote)", nil)
	case errors.Is(err, domain.ErrQuoteRevisionInvalidTransition):
		if command == "accept" {
			respondWithAPIError(w, http.StatusConflict, openapi.ApiErrorCodeConflict, "La cotización no puede aceptarse desde su estado actual: publicá el borrador primero. Una cotización aceptada o reemplazada es histórico inmutable.", nil)
			return
		}
		respondWithAPIError(w, http.StatusConflict, openapi.ApiErrorCodeConflict, "La cotización no puede publicarse desde su estado actual: sólo un borrador se publica, y lo publicado/aceptado/reemplazado es histórico inmutable.", nil)
	case errors.Is(err, domain.ErrQuoteRevisionExpired):
		respondWithAPIError(w, http.StatusConflict, openapi.ApiErrorCodeQuoteExpired, "La cotización está vencida: los precios pueden estar desactualizados. Re-cotizá, o confirmá explícitamente que la aceptás igual.", nil)
	case errors.Is(err, domain.ErrQuoteCommercialSnapshotMissing):
		respondWithAPIError(w, http.StatusConflict, openapi.ApiErrorCodeConflict, "Esta revisión no congeló su verdad comercial (legado): creá una nueva revisión de cotización para publicar. Nunca se recalcula la histórica.", nil)
	case errors.Is(err, domain.ErrQuoteRevisionNotLegacy):
		// #642 legacy recovery: modernization only applies to snapshot-less
		// legacy rows; a modern latest revision continues through requote.
		respondWithAPIError(w, http.StatusConflict, openapi.ApiErrorCodeConflict, "La última revisión ya tiene autoridad comercial moderna: usá re-cotización para crear la siguiente", nil)
	case errors.As(err, &unpriceable):
		// #1884: the text names the furniture and the parameter to correct.
		respondWithAPIError(w, http.StatusConflict, openapi.ApiErrorCodeConflict, unpriceable.Error(), nil)
	case errors.As(err, &missing):
		// #455: the text names the furniture and who gives it a price.
		respondWithAPIError(w, http.StatusConflict, openapi.ApiErrorCodeConflict, missing.Error(), nil)
	case errors.As(err, &unavailable):
		// #1962: the text names the furniture and the option to choose again.
		respondWithAPIError(w, http.StatusConflict, openapi.ApiErrorCodeConflict, unavailable.Error(), nil)
	case errors.Is(err, domain.ErrQuoteUnitUnfreezable):
		// #1312: a specific unit cannot get its pricing context frozen — the
		// wrapped detail names the unit and the fix, unlike a corrupt payload.
		respondWithAPIError(w, http.StatusConflict, openapi.ApiErrorCodeConflict, "Una unidad del borrador no puede congelarse comercialmente: corregí el diseño o el catálogo de esa unidad", map[string]any{"reason": err.Error()})
	case errors.Is(err, domain.ErrInvalidRevisionSnapshot):
		// Discriminates only the payload copy: the typed error carries the
		// exact snapshot defect (missing lines, corrupt frozen payload,
		// unpriceable configuration) without leaking internals.
		respondWithAPIError(w, http.StatusConflict, openapi.ApiErrorCodeConflict, "El estado comercial de la obra no produce una revisión válida: revisá las líneas de cotización y volvé a intentarlo", map[string]any{"reason": err.Error()})
	default:
		respondWithInternalError(w, err, "quote revision lifecycle command")
	}
}
