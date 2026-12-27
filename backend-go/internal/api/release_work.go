package api

import (
	"errors"
	"net/http"
	"strings"
	"time"

	openapi "github.com/tiagofur/muebles-backend/internal/api/openapi/generated"
	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/storage"
)

// Suspend, resume and cancel the work of one exact release (#741).
//
// Actor, name and timestamp are the server's. The handler only shapes the
// command: transitions, current conditions and open commitments are decided
// in storage under the project row lock.

func toReleaseWorkCommitmentDTOs(commitments []domain.ReleaseWorkCommitment) []openapi.ReleaseWorkCommitment {
	out := make([]openapi.ReleaseWorkCommitment, 0, len(commitments))
	for _, c := range commitments {
		out = append(out, openapi.ReleaseWorkCommitment{
			Kind: string(c.Kind), Count: int64(c.Count), ReleaseLinked: c.ReleaseLinked,
		})
	}
	return out
}

func toReleaseWorkDTO(view *storage.ReleaseWorkView) openapi.ReleaseWork {
	history := make([]openapi.ReleaseWorkDecision, 0, len(view.History))
	for _, d := range view.History {
		history = append(history, openapi.ReleaseWorkDecision{
			Action: string(d.Action), Version: int64(d.Version), Reason: d.Reason,
			DecidedBy: d.DecidedBy, DecidedByName: d.DecidedByName,
			DecidedAt:   d.DecidedAt.UTC().Format(time.RFC3339Nano),
			Commitments: toReleaseWorkCommitmentDTOs(d.Commitments),
		})
	}
	return openapi.ReleaseWork{
		ReleaseID:     view.State.ReleaseID,
		ReleaseNumber: int64(view.State.ReleaseNumber),
		Status:        string(view.State.Status),
		Version:       int64(view.State.Version),
		Commitments:   toReleaseWorkCommitmentDTOs(view.Commitments),
		History:       history,
	}
}

func respondWithReleaseWorkError(w http.ResponseWriter, err error) {
	conflict := func(message, blocker string) {
		respondWithAPIError(w, http.StatusConflict, openapi.ApiErrorCodeConflict, message, map[string]any{"blocker": blocker})
	}
	var commitments *storage.ReleaseWorkCommitmentsError
	switch {
	case errors.As(err, &commitments):
		respondWithAPIError(w, http.StatusConflict, openapi.ApiErrorCodeConflict, err.Error(), map[string]any{
			"blocker":     "open_commitments",
			"commitments": toReleaseWorkCommitmentDTOs(commitments.Commitments),
		})
	case errors.Is(err, storage.ErrVersionConflict):
		conflict("El estado del trabajo cambió: revisalo y volvé a intentar", "version_conflict")
	case errors.Is(err, domain.ErrReleaseWorkNotSuspended), errors.Is(err, domain.ErrReleaseWorkAbsent),
		errors.Is(err, domain.ErrReleaseWorkDealCancelled), errors.Is(err, domain.ErrReleaseWorkReservations), domain.IsPhysicalWorkBlocker(err):
		conflict(err.Error(), "work_state")
	case errors.Is(err, domain.ErrInvalidReleaseCommand):
		respondWithAPIError(w, http.StatusBadRequest, openapi.ApiErrorCodeBadRequest,
			"Decisión inválida: indicá la acción y el motivo", nil)
	default:
		respondWithEngineeringError(w, err)
	}
}

// releaseWorkTarget validates the exact project/release pair of the path.
func releaseWorkTarget(w http.ResponseWriter, r *http.Request) (projectID, releaseID string, ok bool) {
	projectID, releaseID = r.PathValue("projectId"), r.PathValue("releaseId")
	if !isValidUUID(projectID) || !isValidUUID(releaseID) {
		respondWithAPIError(w, http.StatusBadRequest, openapi.ApiErrorCodeBadRequest, "IDs inválidos", nil)
		return "", "", false
	}
	return projectID, releaseID, true
}

// HandleProjectProductionReleaseWork serves GET
// /api/projects/{projectId}/production-releases/{releaseId}/work.
func (s *Server) HandleProjectProductionReleaseWork(w http.ResponseWriter, r *http.Request) {
	claims := claimsFromRequest(r)
	if !requirePermission(w, domain.AnyRole(actorRoles(claims), domain.RoleCanReleaseProduction),
		"no tenés permiso para ver el control del trabajo de esta liberación") {
		return
	}
	projectID, releaseID, ok := releaseWorkTarget(w, r)
	if !ok {
		return
	}
	view, err := s.Store.GetReleaseWork(r.Context(), projectID, releaseID)
	if err != nil {
		respondWithReleaseWorkError(w, err)
		return
	}
	respondWithJSON(w, http.StatusOK, toReleaseWorkDTO(view))
}

// HandleProjectProductionReleaseWorkDecide serves POST
// /api/projects/{projectId}/production-releases/{releaseId}/work/decisions.
func (s *Server) HandleProjectProductionReleaseWorkDecide(w http.ResponseWriter, r *http.Request) {
	claims := claimsFromRequest(r)
	roles := actorRoles(claims)
	if !requirePermission(w, domain.AnyRole(roles, domain.RoleCanReleaseProduction),
		"no tenés permiso para suspender o reanudar el trabajo de esta liberación") {
		return
	}
	projectID, releaseID, ok := releaseWorkTarget(w, r)
	if !ok {
		return
	}
	expectedVersion, ok := RequireIfMatch(w, r)
	if !ok {
		return
	}
	var body openapi.DecideReleaseWorkRequest
	if !decodeJSONBody(w, r, &body) {
		return
	}
	action := domain.ReleaseWorkAction(body.Action)
	if action == domain.ReleaseWorkCancel && !requirePermission(w, domain.AnyRole(roles, domain.RoleCanCancelReleaseWork),
		"sólo administración o gerencia de producción pueden cancelar el trabajo") {
		return
	}
	_, name := s.stockActor(r.Context(), claims)
	view, err := s.Store.DecideReleaseWork(r.Context(), storage.DecideReleaseWorkCommand{
		ProjectID:              projectID,
		ReleaseID:              releaseID,
		Action:                 action,
		Reason:                 strings.TrimSpace(valueOrEmpty(body.Reason)),
		ExpectedVersion:        int(expectedVersion),
		AcknowledgeCommitments: body.AcknowledgeCommitments != nil && *body.AcknowledgeCommitments,
		ActorUserID:            actorID(claims),
		ActorName:              valueOrEmpty(name),
		IP:                     clientIP(r),
		RequestID:              RequestIDFromContext(r.Context()),
	})
	if err != nil {
		respondWithReleaseWorkError(w, err)
		return
	}
	respondWithJSON(w, http.StatusOK, toReleaseWorkDTO(view))
}
