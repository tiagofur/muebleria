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

// Labels and QR of one exact release (#682). Reading and reprinting stay
// available for replaced and stopped releases; the standing travels with the
// answer so no surface can present an old label as the valid one. They belong to
// the organization that manufactures the obra: for any other one the storage
// answers as if the release did not exist (#327).

// releaseLabelPrintMaxBytes fits ReleaseLabelMaxPerPrint identities.
const releaseLabelPrintMaxBytes = 4 << 20

// canPrintReleaseLabels keeps the roles that already printed workshop labels.
// The labels carry the despiece they print, nothing of its cost.
func canPrintReleaseLabels(roles []domain.UserRole) bool {
	return domain.AnyRole(roles, domain.RoleCanExportProduction) || domain.AnyRole(roles, domain.RoleCanReleaseProduction)
}

func toReleaseLabelPrintDTO(p storage.ReleaseLabelPrint) openapi.ReleaseLabelPrint {
	return openapi.ReleaseLabelPrint{
		PrintNumber: int64(p.PrintNumber), Kind: string(p.Kind), Format: string(p.Format),
		LabelCount: int64(p.LabelCount), ReprintedCount: int64(p.ReprintedCount),
		ContentSha256: p.ContentSHA256, State: string(p.State),
		PrintedByName: p.PrintedByName, PrintedAt: p.PrintedAt.UTC().Format(time.RFC3339Nano),
	}
}

func toReleaseLabelsDTO(view *storage.ReleaseLabelsView) openapi.ReleaseLabels {
	content := view.Content
	dto := openapi.ReleaseLabels{
		LabelSchemaVersion: int64(content.LabelSchemaVersion), ContentSha256: view.ContentSHA256,
		State: string(view.State), CurrentReleaseNumber: int64(view.CurrentReleaseNumber), WorkStatus: string(view.WorkStatus),
		ProjectName: optionalString(content.ProjectName), CustomerName: optionalString(content.CustomerName),
		Demand:   toReleaseCuttingDemandDTO(&content.Demand),
		Units:    make([]openapi.ReleaseLabelUnit, 0, len(content.Units)),
		Releases: make([]openapi.ReleaseLabelRef, 0, len(view.Releases)),
		Prints:   make([]openapi.ReleaseLabelPrint, 0, len(view.Prints)),
	}
	for _, unit := range content.Units {
		unitDTO := openapi.ReleaseLabelUnit{
			FurnitureInstanceID: unit.FurnitureInstanceID, UnitID: unit.UnitID, HardwareCount: unit.HardwareCount,
			ProjectItemID: optionalString(unit.Context.ProjectItemID),
			SpaceName:     optionalString(unit.Context.SpaceName), WallName: optionalString(unit.Context.WallName),
			Pieces: make([]openapi.ReleaseLabelPiece, 0, len(unit.Pieces)),
		}
		for _, piece := range unit.Pieces {
			pieceDTO := openapi.ReleaseLabelPiece{
				PartID: piece.PartID, PartInstanceIds: piece.PartInstanceIDs, CncRequired: piece.CncRequired,
				MaterialName: optionalString(piece.MaterialName), EdgeBandName: optionalString(piece.EdgeBand.Name),
			}
			if piece.EdgeBand.Name != "" {
				thickness := piece.EdgeBand.ThicknessMm
				pieceDTO.EdgeBandThicknessMm = &thickness
			}
			unitDTO.Pieces = append(unitDTO.Pieces, pieceDTO)
		}
		dto.Units = append(dto.Units, unitDTO)
	}
	for _, ref := range view.Releases {
		dto.Releases = append(dto.Releases, openapi.ReleaseLabelRef{ReleaseID: ref.ReleaseID, ReleaseNumber: int64(ref.ReleaseNumber)})
	}
	for _, p := range view.Prints {
		dto.Prints = append(dto.Prints, toReleaseLabelPrintDTO(p))
	}
	return dto
}

func respondWithReleaseLabelError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, storage.ErrReleaseSnapshotUnavailable), errors.Is(err, storage.ErrReleaseRoutingUnavailable):
		respondWithAPIError(w, http.StatusConflict, openapi.ApiErrorCodeConflict,
			"Las etiquetas de esta liberación no están disponibles: no conserva el despiece exacto. Volvé a liberar la obra para imprimirlas",
			map[string]any{"blocker": "release_labels_unavailable"})
	case errors.Is(err, domain.ErrInvalidReleaseCommand):
		respondWithAPIError(w, http.StatusBadRequest, openapi.ApiErrorCodeBadRequest,
			"Las etiquetas indicadas no son de esta liberación", nil)
	default:
		respondWithEngineeringError(w, err)
	}
}

// HandleProjectProductionReleaseLabels serves GET
// /api/projects/{projectId}/production-releases/{releaseId}/labels.
func (s *Server) HandleProjectProductionReleaseLabels(w http.ResponseWriter, r *http.Request) {
	if !requirePermission(w, canPrintReleaseLabels(actorRoles(claimsFromRequest(r))),
		"no tenés permiso para ver las etiquetas de esta liberación") {
		return
	}
	projectID, releaseID, ok := releaseWorkTarget(w, r)
	if !ok {
		return
	}
	view, err := s.Store.GetReleaseLabels(r.Context(), projectID, releaseID)
	if err != nil {
		respondWithReleaseLabelError(w, err)
		return
	}
	respondWithJSON(w, http.StatusOK, toReleaseLabelsDTO(view))
}

// HandleProjectProductionReleaseLabelPrint serves POST
// /api/projects/{projectId}/production-releases/{releaseId}/labels/prints.
func (s *Server) HandleProjectProductionReleaseLabelPrint(w http.ResponseWriter, r *http.Request) {
	claims := claimsFromRequest(r)
	if !requirePermission(w, canPrintReleaseLabels(actorRoles(claims)),
		"no tenés permiso para imprimir las etiquetas de esta liberación") {
		return
	}
	projectID, releaseID, ok := releaseWorkTarget(w, r)
	if !ok {
		return
	}
	var body openapi.RecordReleaseLabelPrintRequest
	if !decodeJSONBodyLimited(w, r, &body, false, releaseLabelPrintMaxBytes) {
		return
	}
	_, name := s.stockActor(r.Context(), claims)
	receipt, err := s.Store.RecordReleaseLabelPrint(r.Context(), storage.RecordReleaseLabelPrintCommand{
		ProjectID: projectID, ReleaseID: releaseID,
		Kind: domain.ReleaseLabelKind(body.Kind), Format: domain.ReleaseLabelFormat(body.Format), LabelIDs: body.LabelIds,
		ActorUserID: actorID(claims), ActorName: valueOrEmpty(name),
	})
	if err != nil {
		respondWithReleaseLabelError(w, err)
		return
	}
	respondWithJSON(w, http.StatusOK, toReleaseLabelPrintDTO(*receipt))
}

// HandleProjectLabelScan serves GET /api/projects/{projectId}/label-scan/{labelId}.
// Read-only: it identifies the label and never advances anything.
func (s *Server) HandleProjectLabelScan(w http.ResponseWriter, r *http.Request) {
	roles := actorRoles(claimsFromRequest(r))
	if !requirePermission(w, canPrintReleaseLabels(roles) || domain.AnyRole(roles, domain.RoleCanMarkProduced) ||
		domain.AnyRole(roles, domain.RoleCanClaimProductionJob),
		"no tenés permiso para consultar etiquetas de taller") {
		return
	}
	scan, err := s.Store.ResolveReleaseLabel(r.Context(), r.PathValue("projectId"), r.PathValue("labelId"))
	if err != nil {
		if errors.Is(err, domain.ErrReleaseNotFound) {
			respondWithAPIError(w, http.StatusNotFound, openapi.ApiErrorCodeNotFound,
				"Esta etiqueta no corresponde a ninguna liberación de la obra", nil)
			return
		}
		respondWithReleaseLabelError(w, err)
		return
	}
	respondWithJSON(w, http.StatusOK, openapi.ReleaseLabelScan{
		LabelID: scan.LabelID, Kind: string(scan.Kind), ReleaseID: scan.ReleaseID,
		ReleaseNumber: int64(scan.ReleaseNumber), DesignRevisionNumber: int64(scan.DesignRevisionNumber),
		State: string(scan.State), CurrentReleaseNumber: int64(scan.CurrentReleaseNumber), WorkStatus: string(scan.WorkStatus),
		Description: scan.Description, ExecutionStatus: optionalString(scan.ExecutionStatus), Notice: optionalString(scan.Notice),
	})
}

// respondWithScannedLabelError explains a refused advance when the identity is
// a label of a replaced release or of one without executions yet; any other
// refusal keeps its own answer.
func (s *Server) respondWithScannedLabelError(w http.ResponseWriter, r *http.Request, projectID, labelID string, scanned bool, err error) {
	missing := strings.HasPrefix(err.Error(), "NOT_FOUND:")
	if missing || (scanned && domain.IsPhysicalWorkBlocker(err)) {
		scan, scanErr := s.Store.ResolveReleaseLabel(r.Context(), projectID, labelID)
		if scanErr == nil && scan.Notice != "" && (missing || scan.ExecutionStatus == "" || scan.State == domain.ReleaseLabelSuperseded) {
			respondWithError(w, http.StatusConflict, scan.Notice)
			return
		}
	}
	respondWithMutationError(w, err)
}
