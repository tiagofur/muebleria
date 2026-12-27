package api

/**
 * Compras/Almacén picking (Fase 3) — persistence for the warehouse picking
 * lists. One row per project × material (herrajes/tableros/cintillas) with a
 * pendiente/despachado status. A list changes state only through its dispatch
 * and revert commands (#680), which move the stock in the same transaction; the
 * server stamps who/when from the JWT actor (marked_at / marked_by).
 */

import (
	"errors"
	"net/http"
	"strings"
	"time"

	openapi "github.com/tiagofur/muebles-backend/internal/api/openapi/generated"
	"github.com/tiagofur/muebles-backend/internal/domain"
)

// HandlePickingList handles GET /api/picking — every project × material
// picking state. Visible to admin / gerente_produccion / almacen (the same
// roles that open the Compras/Almacén workspace).
func (s *Server) HandlePickingList(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		respondWithError(w, http.StatusMethodNotAllowed, "método no permitido")
		return
	}
	if !requirePermission(w, domain.AnyRole(actorRoles(claimsFromRequest(r)), domain.RoleCanAccessPurchasingNav),
		"no tenés permiso para ver las listas de picking") {
		return
	}
	picks, err := s.Store.ListAllPicking(r.Context())
	if err != nil {
		respondWithError(w, http.StatusInternalServerError, "no se pudieron leer los estados de picking")
		return
	}
	respondWithJSON(w, http.StatusOK, picks)
}

type pickingCommandRequest struct {
	ProjectID string `json:"project_id"`
	Material  string `json:"material"`
}

// Lines belong to an obra without canonical release; with one, the exact
// ProductionReleaseID replaces them and the quantities are the frozen ones.
type pickingDispatchRequest = openapi.PickingDispatchRequest

// target validates the project × material pair shared by both commands.
func (body pickingCommandRequest) target(w http.ResponseWriter) (string, domain.StockMaterialKind, bool) {
	projectID := strings.TrimSpace(body.ProjectID)
	material := strings.TrimSpace(body.Material)
	if projectID == "" {
		respondWithError(w, http.StatusBadRequest, "falta project_id")
		return "", "", false
	}
	if !domain.ValidStockMaterialKind(material) {
		respondWithError(w, http.StatusBadRequest, "material inválido (herrajes | tableros | cintillas)")
		return "", "", false
	}
	if !isValidUUID(projectID) {
		respondWithError(w, http.StatusNotFound, "obra no encontrada")
		return "", "", false
	}
	return projectID, domain.StockMaterialKind(material), true
}

// HandlePickingDispatch handles POST /api/picking/dispatch (#680) — debits the
// stock of the whole list, consumes the project's reservations and marks it
// despachado in one transaction. Only admin / almacen dispatch
// (gerente_produccion is read-only in the workspace — Fase 3 parity).
func (s *Server) HandlePickingDispatch(w http.ResponseWriter, r *http.Request) {
	claims := claimsFromRequest(r)
	if !requirePermission(w, domain.AnyRole(actorRoles(claims), domain.RoleCanMarkPicking),
		"no tenés permiso para marcar despachos") {
		return
	}
	var body pickingDispatchRequest
	if !decodeJSONBody(w, r, &body) {
		return
	}
	projectID, material, ok := pickingCommandRequest{ProjectID: body.ProjectID, Material: body.Material}.target(w)
	if !ok {
		return
	}
	lines := make([]domain.PickingDispatchLine, 0, len(body.Lines))
	for _, line := range body.Lines {
		materialID := strings.TrimSpace(line.MaterialID)
		if materialID == "" || line.Quantity <= 0 {
			respondWithError(w, http.StatusBadRequest, "cada línea necesita material_id y una cantidad mayor a cero")
			return
		}
		lines = append(lines, domain.PickingDispatchLine{MaterialID: materialID, Quantity: line.Quantity})
	}
	userID, name := s.stockActor(r.Context(), claims)
	result, err := s.Store.DispatchPicking(r.Context(), domain.PickingDispatchCommand{
		ProjectID: projectID, Material: material, Lines: lines,
		ProductionReleaseID: strings.TrimSpace(valueOrEmpty(body.ProductionReleaseID)),
		ByUserID:            userID, ByName: name, At: time.Now().UTC(),
	})
	respondWithPickingResult(w, result, err)
}

// HandlePickingRevert handles POST /api/picking/revert (#680) — credits back
// the exact movements of a dispatched list and returns it to pendiente.
func (s *Server) HandlePickingRevert(w http.ResponseWriter, r *http.Request) {
	claims := claimsFromRequest(r)
	if !requirePermission(w, domain.AnyRole(actorRoles(claims), domain.RoleCanMarkPicking),
		"no tenés permiso para marcar despachos") {
		return
	}
	var body pickingCommandRequest
	if !decodeJSONBody(w, r, &body) {
		return
	}
	projectID, material, ok := body.target(w)
	if !ok {
		return
	}
	userID, name := s.stockActor(r.Context(), claims)
	result, err := s.Store.RevertPicking(r.Context(), domain.PickingRevertCommand{
		ProjectID: projectID, Material: material, ByUserID: userID, ByName: name,
	})
	respondWithPickingResult(w, result, err)
}

func respondWithPickingResult(w http.ResponseWriter, result *domain.PickingCommandResult, err error) {
	switch {
	case err == nil:
		respondWithJSON(w, http.StatusOK, result)
	case errors.Is(err, domain.ErrPickingProjectNotFound):
		respondWithError(w, http.StatusNotFound, err.Error())
	case errors.Is(err, domain.ErrPickingLinesNotAccepted):
		respondWithError(w, http.StatusBadRequest, err.Error())
	case strings.HasPrefix(err.Error(), "CONFLICT:"), domain.IsPhysicalWorkBlocker(err):
		respondWithMutationError(w, err)
	case errors.Is(err, domain.ErrPickingAlreadyDispatched), errors.Is(err, domain.ErrPickingNotDispatched),
		errors.Is(err, domain.ErrPickingNothingRequired),
		errors.Is(err, domain.ErrStockInsufficient):
		respondWithError(w, http.StatusConflict, err.Error())
	default:
		respondWithInternalError(w, err, "picking command")
	}
}
