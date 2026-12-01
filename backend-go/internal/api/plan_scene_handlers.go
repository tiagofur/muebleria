package api

// #1665 PS-2 (ADR-0011) — GET /api/projects/{projectId}/plan-scene: the
// read-only plan every <PlanSheet> renders. Consumed by the web.

import (
	"errors"
	"log/slog"
	"net/http"
	"strings"

	openapi "github.com/tiagofur/muebles-backend/internal/api/openapi/generated"
	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/storage"
)

// HandleProjectPlanScene answers the draft scene (no designRevisionId) or the
// scene of the exact revision. A project the caller cannot see is 404 (RLS:
// cross-tenant reads are indistinguishable from missing ones); a revision
// that is unknown or belongs to another project is an explicit 404 — never a
// fallback to the latest revision or to the draft.
func (s *Server) HandleProjectPlanScene(w http.ResponseWriter, r *http.Request) {
	claims := claimsFromRequest(r)
	if claims == nil {
		respondWithError(w, http.StatusUnauthorized, "invalid token")
		return
	}
	if !requirePermission(w, domain.AnyRole(actorRoles(claims), domain.RoleCanAccessProjects), "no tienes permiso para ver el plano del proyecto") {
		return
	}
	projectID := r.PathValue("projectId")
	if !isValidUUID(projectID) {
		respondWithAPIError(w, http.StatusBadRequest, openapi.ApiErrorCodeBadRequest, "projectId inválido", nil)
		return
	}
	revisionID := strings.TrimSpace(r.URL.Query().Get("designRevisionId"))
	if r.URL.Query().Has("designRevisionId") && !isValidUUID(revisionID) {
		respondWithAPIError(w, http.StatusBadRequest, openapi.ApiErrorCodeBadRequest, "designRevisionId inválido", nil)
		return
	}
	source, err := s.Store.GetPlanSceneSource(r.Context(), projectID, revisionID)
	if err != nil {
		switch {
		case errors.Is(err, storage.ErrPlanSceneProjectNotFound):
			respondWithAPIError(w, http.StatusNotFound, openapi.ApiErrorCodeNotFound, "el proyecto no existe", nil)
		case errors.Is(err, domain.ErrDesignRevisionNotFound):
			respondWithAPIError(w, http.StatusNotFound, openapi.ApiErrorCodeNotFound, "la revisión de diseño no existe en este proyecto", nil)
		default:
			respondWithInternalError(w, err, "get plan scene")
		}
		return
	}
	scene, err := ProjectPlanScene(source)
	if err != nil {
		respondWithAPIError(w, http.StatusConflict, openapi.ApiErrorCodeConflict, err.Error(), nil)
		return
	}
	// The integrity guard (PS-1) runs before serving: a stored plan with a
	// broken reference is reported, never rendered silently.
	if issues := PlanSceneIssues(scene); len(issues) > 0 {
		slog.Warn("plan scene integrity", "project", projectID, "revision", revisionID, "issues", issues)
		// The codes ride details.planSceneIssues so clients name them without
		// parsing the message (PS-5).
		respondWithAPIError(w, http.StatusConflict, openapi.ApiErrorCodeConflict,
			"el plano guardado tiene datos inconsistentes ("+strings.Join(issues, ", ")+")",
			map[string]any{"planSceneIssues": issues})
		return
	}
	respondWithJSON(w, http.StatusOK, scene)
}
