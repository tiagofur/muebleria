package api

import (
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"time"

	openapi "github.com/tiagofur/muebles-backend/internal/api/openapi/generated"
	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/storage"
)

// #394 / DT-10: explicit re-quote API (ADR-0003, digital-thread §§16, 25.5).
//
// POST /api/projects/{projectId}/quote-revisions:requote creates the next
// DRAFT QuoteRevision from an exact base quote revision and an exact design
// revision. The command is explicit: reconciliation/classification never
// creates revisions by itself, and the accepted source revision is never
// rewritten. Everything (reconciliation, classification, values) is
// recomputed server-side; the client only chooses which FurnitureInstances
// incorporate design truth.

// HandleProjectQuoteRequote serves POST
// /api/projects/{projectId}/quote-revisions:requote.
func (s *Server) HandleProjectQuoteRequote(w http.ResponseWriter, r *http.Request) {
	claims := claimsFromRequest(r)
	if claims == nil {
		respondWithError(w, http.StatusUnauthorized, "invalid token")
		return
	}
	if !requirePermission(w, domain.AnyRole(actorRoles(claims), domain.RoleCanMutateProjects), "no tenés permiso para crear cotizaciones en esta obra") {
		return
	}

	projectID := r.PathValue("projectId")
	if !isValidUUID(projectID) {
		respondWithAPIError(w, http.StatusBadRequest, openapi.ApiErrorCodeBadRequest, "projectId inválido", nil)
		return
	}

	var payload openapi.RequoteProjectQuoteRequest
	limitJSONBody(w, r)
	if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
		if bodyTooLarge(w, err) {
			return
		}
		respondWithAPIError(w, http.StatusBadRequest, openapi.ApiErrorCodeBadRequest, "cuerpo de solicitud inválido", nil)
		return
	}

	baseQuoteRevID := strings.TrimSpace(payload.BaseQuoteRevisionId)
	designRevID := strings.TrimSpace(payload.DesignRevisionId)
	if !isValidUUID(baseQuoteRevID) || !isValidUUID(designRevID) {
		respondWithAPIError(w, http.StatusBadRequest, openapi.ApiErrorCodeBadRequest, "baseQuoteRevisionId y designRevisionId deben ser UUID válidos", nil)
		return
	}
	for _, id := range payload.IncludeFurnitureInstanceIds {
		if !isValidUUID(strings.TrimSpace(id)) {
			respondWithAPIError(w, http.StatusBadRequest, openapi.ApiErrorCodeBadRequest, "includeFurnitureInstanceIds debe contener UUID válidos", nil)
			return
		}
	}

	result, err := s.Store.RequoteProjectQuote(r.Context(), storage.RequoteProjectQuoteCommand{
		ProjectID:                   projectID,
		BaseQuoteRevisionID:         baseQuoteRevID,
		DesignRevisionID:            designRevID,
		IncludeFurnitureInstanceIDs: payload.IncludeFurnitureInstanceIds,
		ActorUserID:                 claims.UserID,
		IP:                          clientIP(r),
		RequestID:                   RequestIDFromContext(r.Context()),
	})
	if err != nil {
		respondWithQuoteRequoteError(w, err)
		return
	}

	// #1239: the requote response carries the same CommercialSnapshot DTO as
	// the list/design-first surfaces — cost-blind actors get the redacted
	// policy (sale price stays, workshop cost stack does not).
	revision := result.Revision
	if !s.actorCanViewCosts(r) {
		redacted := *revision
		redacted.CommercialSnapshot = domain.RedactQuoteCommercialSnapshot(revision.CommercialSnapshot)
		revision = &redacted
	}
	respondWithJSON(w, http.StatusCreated, openapi.ProjectQuoteRequoteResult{
		QuoteRevision: toQuoteRevisionDTO(revision),
		Impact:        toImpactSummaryDTO(result.Classification.Summary),
	})
}

func toQuoteRevisionDTO(rev *domain.QuoteRevision) openapi.QuoteRevision {
	dto := openapi.QuoteRevision{
		ID:             rev.ID,
		ProjectId:      rev.ProjectID,
		RevisionNumber: int64(rev.RevisionNumber),
		Status:         openapi.QuoteRevisionStatus(rev.Status),
		SourceType:     openapi.QuoteRevisionSourceType(rev.SourceType),
	}
	if rev.BaseQuoteRevisionID != "" {
		b := rev.BaseQuoteRevisionID
		dto.BaseQuoteRevisionId = &b
	}
	if rev.SourceDesignRevisionID != "" {
		d := rev.SourceDesignRevisionID
		dto.SourceDesignRevisionId = &d
	}
	if rev.Notes != "" {
		n := rev.Notes
		dto.Notes = &n
	}
	if rev.CreatedBy != "" {
		c := rev.CreatedBy
		dto.CreatedBy = &c
	}
	if rev.PublishedAt != nil {
		p := rev.PublishedAt.UTC().Format(time.RFC3339Nano)
		dto.PublishedAt = &p
	}
	if rev.AcceptedAt != nil {
		a := rev.AcceptedAt.UTC().Format(time.RFC3339Nano)
		dto.AcceptedAt = &a
	}
	if rev.ValidUntil != nil {
		v := *rev.ValidUntil
		dto.ValidUntil = &v
	}
	dto.CommercialSnapshot = toQuoteCommercialSnapshotDTO(rev.CommercialSnapshot)
	return dto
}

func respondWithQuoteRequoteError(w http.ResponseWriter, err error) {
	var missing *domain.MissingRetailPricesError
	switch {
	case errors.Is(err, domain.ErrInvalidRevisionID):
		respondWithAPIError(w, http.StatusBadRequest, openapi.ApiErrorCodeBadRequest, "revision ID inválido", nil)
	case errors.Is(err, domain.ErrRequoteInvalidSelection):
		respondWithAPIError(w, http.StatusBadRequest, openapi.ApiErrorCodeBadRequest, "Selección inválida: cada mueble incluido debe ser un cambio comercial incorporable de esta reconciliación exacta (modificado con impacto comercial o modelado sin cotizar). No se creó ninguna cotización.", nil)
	case errors.Is(err, domain.ErrDesignNotFound):
		respondWithAPIError(w, http.StatusNotFound, openapi.ApiErrorCodeNotFound, "proyecto no encontrado", nil)
	case errors.Is(err, domain.ErrDesignRevisionNotFound):
		respondWithAPIError(w, http.StatusNotFound, openapi.ApiErrorCodeNotFound, "revisión de diseño no encontrada", nil)
	case errors.Is(err, domain.ErrQuoteRevisionNotFound):
		respondWithAPIError(w, http.StatusNotFound, openapi.ApiErrorCodeNotFound, "revisión comercial base no encontrada", nil)
	case errors.Is(err, domain.ErrCrossProjectReconciliation):
		respondWithAPIError(w, http.StatusConflict, openapi.ApiErrorCodeConflict, "cross-project requote rejected", nil)
	case errors.Is(err, domain.ErrFurnitureInstanceProjectNotWritable):
		respondWithAPIError(w, http.StatusForbidden, openapi.ApiErrorCodeForbidden, "Sólo la organización dueña de la obra puede crear sus cotizaciones", nil)
	case errors.Is(err, domain.ErrRequoteBlockedByConflict):
		respondWithAPIError(w, http.StatusConflict, openapi.ApiErrorCodeConflict, "La reconciliación tiene conflictos: resolvelos antes de crear una nueva cotización", nil)
	case errors.Is(err, domain.ErrRequoteNoCommercialChange):
		respondWithAPIError(w, http.StatusConflict, openapi.ApiErrorCodeConflict, "No hay cambios comerciales que incorporen: no se crea una nueva cotización", nil)
	case errors.Is(err, domain.ErrQuoteRevisionConflict):
		respondWithAPIError(w, http.StatusConflict, openapi.ApiErrorCodeVersionConflict, "La cotización base quedó desactualizada (hay una revisión más nueva): reconciliá de nuevo contra la última revisión", nil)
	case errors.Is(err, domain.ErrQuoteCommercialSnapshotMissing):
		respondWithAPIError(w, http.StatusConflict, openapi.ApiErrorCodeConflict, "La cotización base no congeló todo el contexto comercial necesario para re-cotizar. Creá una revisión con el contrato actual; no se infieren presets ni bases desde datos mutables.", nil)
	case errors.As(err, &missing):
		// #455: the text names the furniture and who gives it a price.
		respondWithAPIError(w, http.StatusConflict, openapi.ApiErrorCodeConflict, missing.Error(), nil)
	case errors.Is(err, domain.ErrQuoteUnitUnfreezable):
		// #1312: a specific draft unit cannot get its pricing context frozen —
		// the wrapped detail names the unit and the fix, unlike a corrupt
		// payload. The text is server-authored Spanish, safe to surface.
		respondWithAPIError(w, http.StatusConflict, openapi.ApiErrorCodeConflict, err.Error(), nil)
	case errors.Is(err, domain.ErrInvalidRevisionSnapshot):
		respondWithAPIError(w, http.StatusConflict, openapi.ApiErrorCodeConflict, "invalid revision snapshot: corrupt or malformed payload", nil)
	case errors.Is(err, domain.ErrRequoteInconsistentInput):
		respondWithAPIError(w, http.StatusConflict, openapi.ApiErrorCodeConflict, "inconsistent requote input", nil)
	default:
		respondWithInternalError(w, err, "quote requote command")
	}
}
