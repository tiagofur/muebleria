package api

import (
	"errors"
	"net/http"

	openapi "github.com/tiagofur/muebles-backend/internal/api/openapi/generated"
	"github.com/tiagofur/muebles-backend/internal/storage"
)

// HandleProjectProductionReleaseHardware serves GET
// /api/projects/{projectId}/production-releases/{releaseId}/hardware (#1990):
// the frozen hardware of the exact release, without costs, for the roles and
// the organization that print its labels.
func (s *Server) HandleProjectProductionReleaseHardware(w http.ResponseWriter, r *http.Request) {
	if !requirePermission(w, canPrintReleaseLabels(actorRoles(claimsFromRequest(r))),
		"no tenés permiso para ver los herrajes de esta liberación") {
		return
	}
	projectID, releaseID, ok := releaseWorkTarget(w, r)
	if !ok {
		return
	}
	view, err := s.Store.GetReleaseHardware(r.Context(), projectID, releaseID)
	if errors.Is(err, storage.ErrReleaseSnapshotUnavailable) {
		respondWithAPIError(w, http.StatusConflict, openapi.ApiErrorCodeConflict,
			"Los herrajes de esta liberación no están disponibles. Volvé a liberar la obra para verlos",
			map[string]any{"blocker": "release_snapshot_unavailable"})
		return
	}
	if err != nil {
		respondWithEngineeringError(w, err)
		return
	}
	respondWithJSON(w, http.StatusOK, toReleaseHardwareDTO(view))
}

func toReleaseHardwareDTO(view *storage.ReleaseHardwareView) openapi.ReleaseHardware {
	dto := openapi.ReleaseHardware{
		ReleaseID: view.ReleaseID, ReleaseNumber: int64(view.ReleaseNumber),
		Units: make([]openapi.ReleaseHardwareUnit, 0, len(view.Units)), Purchase: toReleaseHardwareLines(view.Purchase),
	}
	for _, unit := range view.Units {
		dto.Units = append(dto.Units, openapi.ReleaseHardwareUnit{
			FurnitureInstanceID: unit.FurnitureInstanceID, ProjectItemID: optionalString(unit.ProjectItemID),
			Lines: toReleaseHardwareLines(unit.Lines),
		})
	}
	return dto
}

func toReleaseHardwareLines(lines []storage.ReleaseHardwareQuantity) []openapi.ReleaseHardwareLine {
	out := make([]openapi.ReleaseHardwareLine, 0, len(lines))
	for _, line := range lines {
		out = append(out, openapi.ReleaseHardwareLine{HardwareID: line.HardwareID, Quantity: line.Quantity})
	}
	return out
}
