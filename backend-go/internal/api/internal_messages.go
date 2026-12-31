package api

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/tiagofur/muebles-backend/internal/domain"
)

// HandleProjectInternalMessages handles GET (list messages) and POST (create
// message) for /api/projects/{id}/messages. Both require project access and
// the caller's portfolio (#1831); the sender is always the authenticated actor.
func (s *Server) HandleProjectInternalMessages(w http.ResponseWriter, r *http.Request) {
	projectID := r.PathValue("id")
	if r.Method != http.MethodGet && r.Method != http.MethodPost {
		respondWithError(w, http.StatusMethodNotAllowed, "método no permitido")
		return
	}
	if _, ok := s.loadProjectForActor(w, r, projectID, domain.RoleCanAccessProjects, "no tenés permiso para ver los mensajes de la obra"); !ok {
		return
	}

	switch r.Method {
	case http.MethodGet:
		messages, err := s.Store.ListProjectInternalMessages(r.Context(), projectID)
		if err != nil {
			respondWithInternalError(w, err, "list internal messages")
			return
		}
		respondWithJSON(w, http.StatusOK, messages)

	case http.MethodPost:
		var req struct {
			MessageType domain.ProjectInternalMessageType `json:"message_type"`
			Content     string                            `json:"content"`
			IsResolved  *bool                             `json:"is_resolved,omitempty"`
			Attachments json.RawMessage                   `json:"attachments,omitempty"`
		}
		if !decodeJSONBody(w, r, &req) {
			return
		}
		if strings.TrimSpace(req.Content) == "" {
			respondWithError(w, http.StatusBadRequest, "el contenido del mensaje no puede estar vacío")
			return
		}
		msgType := req.MessageType
		if msgType == "" {
			msgType = domain.InternalMsgComment
		}
		if !domain.ValidInternalMessageType(msgType) {
			respondWithError(w, http.StatusBadRequest, "tipo de mensaje inválido")
			return
		}
		isResolved := true
		if req.IsResolved != nil {
			isResolved = *req.IsResolved
		}
		senderID, senderName := messageSender(r)
		msg := domain.ProjectInternalMessage{
			ProjectID:   projectID,
			SenderID:    senderID,
			SenderName:  senderName,
			MessageType: msgType,
			Content:     strings.TrimSpace(req.Content),
			IsResolved:  isResolved,
			Attachments: req.Attachments,
		}
		if err := s.Store.CreateProjectInternalMessage(r.Context(), &msg); err != nil {
			respondWithInternalError(w, err, "create internal message")
			return
		}
		respondWithJSON(w, http.StatusCreated, msg)
	}
}

// messageSender: the sender of an internal message is the authenticated
// actor, never a client-supplied name (#1831).
func messageSender(r *http.Request) (id, name string) {
	claims := claimsFromRequest(r)
	if claims == nil {
		return "", "Usuario"
	}
	name = claims.Email
	if name == "" {
		name = "Usuario"
	}
	return claims.UserID, name
}

// HandleProjectTechnicalWorkflow handles PATCH /api/projects/{id}/technical-workflow.
// #1831: explicit role + portfolio, technical_status restricted to the
// available transitions (TS↔Go parity fixture), force_release only for floor
// supervisors, and survey_completed_at stamped by the server — a client value
// is only the intent "survey done now", never the timestamp.
func (s *Server) HandleProjectTechnicalWorkflow(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPatch {
		respondWithError(w, http.StatusMethodNotAllowed, "método no permitido")
		return
	}
	projectID := r.PathValue("id")
	project, ok := s.loadProjectForActor(w, r, projectID, domain.RoleCanUpdateTechnicalWorkflow, "no tenés permiso para cambiar el flujo técnico")
	if !ok {
		return
	}

	var req struct {
		AssignedEngineerID        *string `json:"assigned_engineer_id"`
		TechnicalStatus           *string `json:"technical_status"`
		SurveyCompletedAt         *string `json:"survey_completed_at"`
		InstallationScheduledDate *string `json:"installation_scheduled_date"`
		Comment                   string  `json:"comment,omitempty"`
		ForceRelease              bool    `json:"force_release,omitempty"`
	}
	if !decodeJSONBody(w, r, &req) {
		return
	}

	// Engineer: "" (or absent on a project without one) is "no engineer".
	var targetEngineerID *string
	if project.AssignedEngineerID != "" {
		current := project.AssignedEngineerID
		targetEngineerID = &current
	}
	if req.AssignedEngineerID != nil {
		targetEngineerID = nil
		if id := strings.TrimSpace(*req.AssignedEngineerID); id != "" {
			if !isValidUUID(id) {
				respondWithError(w, http.StatusBadRequest, "ingeniero asignado inválido")
				return
			}
			targetEngineerID = &id
		}
	}

	currentStatus := domain.TechnicalStatus(project.TechnicalStatus)
	if currentStatus == "" {
		currentStatus = domain.TechStatusPendingAssignment
	}
	targetStatus := currentStatus
	if req.TechnicalStatus != nil && strings.TrimSpace(*req.TechnicalStatus) != "" {
		targetStatus = domain.TechnicalStatus(strings.TrimSpace(*req.TechnicalStatus))
	}
	// #1966: with every physical unit on the truck, the workshop already proved
	// the steps in between; the current flow never records them by hand.
	unitsLoaded := targetStatus == domain.TechStatusReadyToInstall && len(project.ModuleUnits) > 0 && domain.AllModulesLoaded(project)
	if !unitsLoaded && !domain.TechnicalTransitionAllowed(currentStatus, targetStatus) {
		respondWithError(w, http.StatusBadRequest,
			fmt.Sprintf("transición técnica inválida: %s → %s", currentStatus, targetStatus))
		return
	}

	if req.ForceRelease && !domain.AnyRole(actorRoles(claimsFromRequest(r)), domain.RoleCanForceTechnicalRelease) {
		respondWithError(w, http.StatusForbidden, "solo un supervisor de planta puede liberar sin la carga completa")
		return
	}
	// Guard: ready_to_install and completed require every package loaded.
	if (targetStatus == domain.TechStatusReadyToInstall || targetStatus == domain.TechStatusCompleted) && targetStatus != currentStatus && len(project.Items) > 0 {
		progress := domain.CalculateLoadingProgress(project)
		if !progress.AllLoaded && !req.ForceRelease {
			missing := progress.TotalPackages - progress.LoadedPackages
			respondWithError(w, http.StatusBadRequest,
				fmt.Sprintf("No se puede liberar a despacho / entrega: faltan %d de %d muebles por escanear y cargar al transporte", missing, progress.TotalPackages))
			return
		}
	}

	var surveyStr *string
	if project.SurveyCompletedAt != nil {
		existing := project.SurveyCompletedAt.UTC().Format(time.RFC3339)
		surveyStr = &existing
	} else if req.SurveyCompletedAt != nil && strings.TrimSpace(*req.SurveyCompletedAt) != "" {
		now := time.Now().UTC().Format(time.RFC3339)
		surveyStr = &now
	}

	installDate := project.InstallationScheduledDate
	if req.InstallationScheduledDate != nil {
		if !validOptionalDate(req.InstallationScheduledDate) {
			respondWithError(w, http.StatusBadRequest, "fecha de instalación inválida (AAAA-MM-DD)")
			return
		}
		installDate = nil
		if *req.InstallationScheduledDate != "" {
			d := *req.InstallationScheduledDate
			installDate = &d
		}
	}

	if err := s.Store.UpdateProjectTechnicalWorkflow(
		r.Context(),
		projectID,
		targetEngineerID,
		string(targetStatus),
		surveyStr,
		installDate,
	); err != nil {
		respondWithInternalError(w, err, "update technical workflow")
		return
	}

	if strings.TrimSpace(req.Comment) != "" {
		senderID, senderName := messageSender(r)
		autoMsg := domain.ProjectInternalMessage{
			ProjectID:   projectID,
			SenderID:    senderID,
			SenderName:  senderName,
			MessageType: domain.InternalMsgGateApproval,
			Content:     strings.TrimSpace(req.Comment),
			IsResolved:  true,
		}
		if err := s.Store.CreateProjectInternalMessage(r.Context(), &autoMsg); err != nil {
			respondWithInternalError(w, err, "create technical workflow comment")
			return
		}
	}

	updatedProject, err := s.Store.GetProjectByID(r.Context(), projectID)
	if err != nil {
		respondWithInternalError(w, err, "fetch updated project")
		return
	}
	if !orgSeesManufacturing(claimsFromRequest(r), updatedProject) {
		domain.RedactProjectManufacturing(updatedProject)
	}
	if !s.actorCanViewCosts(r) {
		domain.RedactProjectCosts(updatedProject)
	}
	respondWithJSON(w, http.StatusOK, updatedProject)
}
