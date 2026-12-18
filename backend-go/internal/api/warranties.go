package api

import (
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/storage"
)

// generateTicketNumber creates a readable ticket code like GAR-20260815-A1B2
func generateTicketNumber() string {
	b := make([]byte, 2)
	if _, err := rand.Read(b); err != nil {
		return fmt.Sprintf("GAR-%s-0001", time.Now().Format("20060102"))
	}
	return fmt.Sprintf("GAR-%s-%s", time.Now().Format("20060102"), strings.ToUpper(hex.EncodeToString(b)))
}

// warrantyTicketForActor loads a ticket and authorizes the caller on its
// project (role + exact project + portfolio). A ticket of a project outside
// the caller's portfolio answers 404, like the project itself.
func (s *Server) warrantyTicketForActor(w http.ResponseWriter, r *http.Request, ticketID string, can func(domain.UserRole) bool, denied string) (*domain.WarrantyTicket, bool) {
	if strings.TrimSpace(ticketID) == "" {
		respondWithError(w, http.StatusBadRequest, "falta el id del ticket")
		return nil, false
	}
	claims := claimsFromRequest(r)
	if claims == nil || claims.UserID == "" {
		respondWithError(w, http.StatusUnauthorized, "invalid token")
		return nil, false
	}
	if !requirePermission(w, domain.AnyRole(actorRoles(claims), can), denied) {
		return nil, false
	}
	ticket, err := s.Store.GetWarrantyTicketByID(r.Context(), ticketID)
	if err != nil || ticket == nil {
		if err != nil && !strings.Contains(err.Error(), "not found") {
			respondWithInternalError(w, err, "get warranty ticket")
			return nil, false
		}
		respondWithError(w, http.StatusNotFound, "ticket de garantía no encontrado")
		return nil, false
	}
	// Role already checked; this re-check only adds project + portfolio.
	if _, ok := s.loadProjectForActorQuiet(r, ticket.ProjectID); !ok {
		respondWithError(w, http.StatusNotFound, "ticket de garantía no encontrado")
		return nil, false
	}
	return ticket, true
}

// loadProjectForActorQuiet is loadProjectForActor's portfolio check without
// writing a response (callers answer with their own resource's 404).
func (s *Server) loadProjectForActorQuiet(r *http.Request, projectID string) (*domain.Project, bool) {
	claims := claimsFromRequest(r)
	if claims == nil || strings.TrimSpace(projectID) == "" {
		return nil, false
	}
	project, err := s.Store.GetProjectByID(r.Context(), projectID)
	if err != nil || project == nil || !domain.CanAccessOwnedResourceRoles(claims.UserID, actorRoles(claims), project.OwnerUserID) {
		return nil, false
	}
	return project, true
}

// HandleWarrantyTickets handles GET /api/warranties and POST /api/warranties
func (s *Server) HandleWarrantyTickets(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		claims := claimsFromRequest(r)
		roles := actorRoles(claims)
		if !requirePermission(w, domain.AnyRole(roles, domain.RoleCanAccessProjects), "no tenés permiso para ver garantías") {
			return
		}
		projectID := r.URL.Query().Get("project_id")
		customerID := r.URL.Query().Get("customer_id")
		status := r.URL.Query().Get("status")
		owner := ""
		if !domain.RolesSeesAllOwners(roles) {
			owner = actorID(claims)
			if owner == "" {
				respondWithError(w, http.StatusUnauthorized, "invalid token")
				return
			}
		}

		tickets, err := s.Store.ListWarrantyTickets(r.Context(), projectID, customerID, status, owner)
		if err != nil {
			respondWithInternalError(w, err, "list warranty tickets")
			return
		}
		respondWithJSON(w, http.StatusOK, tickets)

	case http.MethodPost:
		// id, ticket_number, status and customer_id are server-owned (#1831):
		// a client value is never stored.
		var req struct {
			ProjectID            string                              `json:"project_id"`
			Title                string                              `json:"title"`
			Description          string                              `json:"description"`
			Category             domain.WarrantyCategory             `json:"category"`
			Priority             domain.WarrantyPriority             `json:"priority"`
			AssignedTechnicianID *string                             `json:"assigned_technician_id,omitempty"`
			ScheduledDate        *string                             `json:"scheduled_date,omitempty"`
			RefabricationPieces  []domain.WarrantyRefabricationPiece `json:"refabrication_pieces,omitempty"`
		}
		if !decodeJSONBody(w, r, &req) {
			return
		}
		if strings.TrimSpace(req.ProjectID) == "" {
			respondWithError(w, http.StatusBadRequest, "project_id es requerido")
			return
		}
		project, ok := s.loadProjectForActor(w, r, req.ProjectID, domain.RoleCanOpenWarranty, "no tenés permiso para abrir garantías")
		if !ok {
			return
		}
		if strings.TrimSpace(req.Title) == "" {
			respondWithError(w, http.StatusBadRequest, "el título del ticket es requerido")
			return
		}
		cat := req.Category
		if cat == "" {
			cat = domain.WarrantyCategoryOther
		}
		prio := req.Priority
		if prio == "" {
			prio = domain.WarrantyPriorityNormal
		}
		if !domain.ValidWarrantyCategory(cat) || !domain.ValidWarrantyPriority(prio) {
			respondWithError(w, http.StatusBadRequest, "categoría o prioridad de garantía inválida")
			return
		}
		if !validOptionalDate(req.ScheduledDate) {
			respondWithError(w, http.StatusBadRequest, "fecha de visita inválida (AAAA-MM-DD)")
			return
		}
		ticketID, err := randomHex(16)
		if err != nil {
			respondWithInternalError(w, err, "warranty ticket id")
			return
		}
		var customerID *string
		if project.CustomerID != "" {
			cid := project.CustomerID
			customerID = &cid
		}
		ticket := domain.WarrantyTicket{
			ID:                   ticketID,
			TicketNumber:         generateTicketNumber(),
			ProjectID:            project.ID,
			CustomerID:           customerID,
			Title:                req.Title,
			Description:          req.Description,
			Category:             cat,
			Priority:             prio,
			Status:               domain.WarrantyStatusOpen,
			AssignedTechnicianID: req.AssignedTechnicianID,
			ScheduledDate:        req.ScheduledDate,
			RefabricationPieces:  req.RefabricationPieces,
		}
		if ticket.RefabricationPieces == nil {
			ticket.RefabricationPieces = []domain.WarrantyRefabricationPiece{}
		}
		if err := s.Store.CreateWarrantyTicket(r.Context(), &ticket); err != nil {
			respondWithInternalError(w, err, "create warranty ticket")
			return
		}
		respondWithJSON(w, http.StatusCreated, ticket)

	default:
		respondWithError(w, http.StatusMethodNotAllowed, "método no permitido")
	}
}

// validOptionalDate accepts nil, "" or a calendar date YYYY-MM-DD.
func validOptionalDate(v *string) bool {
	if v == nil || *v == "" {
		return true
	}
	_, err := time.Parse("2006-01-02", *v)
	return err == nil
}

// HandleWarrantyTicketByID handles GET, PATCH, and DELETE for /api/warranties/{id}
func (s *Server) HandleWarrantyTicketByID(w http.ResponseWriter, r *http.Request) {
	ticketID := r.PathValue("id")
	var can func(domain.UserRole) bool
	var denied string
	switch r.Method {
	case http.MethodGet:
		can, denied = domain.RoleCanAccessProjects, "no tenés permiso para ver garantías"
	case http.MethodPatch:
		can, denied = domain.RoleCanWorkWarranty, "no tenés permiso para editar garantías"
	case http.MethodDelete:
		can, denied = domain.RoleCanDeleteWarranty, "no tenés permiso para borrar garantías"
	default:
		respondWithError(w, http.StatusMethodNotAllowed, "método no permitido")
		return
	}
	ticket, ok := s.warrantyTicketForActor(w, r, ticketID, can, denied)
	if !ok {
		return
	}

	switch r.Method {
	case http.MethodGet:
		respondWithJSON(w, http.StatusOK, ticket)

	case http.MethodPatch:
		var req struct {
			Title                *string                              `json:"title,omitempty"`
			Description          *string                              `json:"description,omitempty"`
			Category             *domain.WarrantyCategory             `json:"category,omitempty"`
			Priority             *domain.WarrantyPriority             `json:"priority,omitempty"`
			Status               *domain.WarrantyStatus               `json:"status,omitempty"`
			AssignedTechnicianID *string                              `json:"assigned_technician_id,omitempty"`
			ScheduledDate        *string                              `json:"scheduled_date,omitempty"`
			ResolvedAt           *string                              `json:"resolved_at,omitempty"`
			ResolutionNotes      *string                              `json:"resolution_notes,omitempty"`
			RefabricationPieces  *[]domain.WarrantyRefabricationPiece `json:"refabrication_pieces,omitempty"`
		}
		if !decodeJSONBody(w, r, &req) {
			return
		}
		if (req.Category != nil && !domain.ValidWarrantyCategory(*req.Category)) ||
			(req.Priority != nil && !domain.ValidWarrantyPriority(*req.Priority)) ||
			(req.Status != nil && !domain.ValidWarrantyStatus(*req.Status)) {
			respondWithError(w, http.StatusBadRequest, "categoría, prioridad o estado de garantía inválido")
			return
		}
		if !validOptionalDate(req.ScheduledDate) {
			respondWithError(w, http.StatusBadRequest, "fecha de visita inválida (AAAA-MM-DD)")
			return
		}
		var resolvedAt *time.Time
		if req.ResolvedAt != nil && *req.ResolvedAt != "" {
			t, err := time.Parse(time.RFC3339, *req.ResolvedAt)
			if err != nil {
				respondWithError(w, http.StatusBadRequest, "fecha de resolución inválida (RFC 3339)")
				return
			}
			resolvedAt = &t
		}
		if req.Title != nil {
			ticket.Title = *req.Title
		}
		if req.Description != nil {
			ticket.Description = *req.Description
		}
		if req.Category != nil {
			ticket.Category = *req.Category
		}
		if req.Priority != nil {
			ticket.Priority = *req.Priority
		}
		if req.Status != nil {
			ticket.Status = *req.Status
			if *req.Status == domain.WarrantyStatusResolved && ticket.ResolvedAt == nil {
				now := time.Now().UTC()
				ticket.ResolvedAt = &now
			}
		}
		if req.AssignedTechnicianID != nil {
			ticket.AssignedTechnicianID = req.AssignedTechnicianID
		}
		if req.ScheduledDate != nil {
			ticket.ScheduledDate = req.ScheduledDate
		}
		if req.ResolvedAt != nil {
			ticket.ResolvedAt = resolvedAt
		}
		if req.ResolutionNotes != nil {
			ticket.ResolutionNotes = *req.ResolutionNotes
		}
		if req.RefabricationPieces != nil {
			ticket.RefabricationPieces = *req.RefabricationPieces
		}
		if err := s.Store.UpdateWarrantyTicket(r.Context(), ticket); err != nil {
			respondWithInternalError(w, err, "update warranty ticket")
			return
		}
		respondWithJSON(w, http.StatusOK, ticket)

	case http.MethodDelete:
		// Hard delete keeps a durable trace in the same transaction (#1831).
		claims := claimsFromRequest(r)
		if err := s.auditRequired(r.Context(), "warranty_ticket_deleted", actorID(claims), storage.OrgFromCtx(r.Context()), clientIP(r), map[string]interface{}{
			"ticket_id":     ticket.ID,
			"ticket_number": ticket.TicketNumber,
			"project_id":    ticket.ProjectID,
			"status":        string(ticket.Status),
			"title":         ticket.Title,
		}); err != nil {
			respondWithInternalError(w, err, "audit warranty ticket delete")
			return
		}
		if err := s.Store.DeleteWarrantyTicket(r.Context(), ticket.ID); err != nil {
			respondWithInternalError(w, err, "delete warranty ticket")
			return
		}
		respondWithJSON(w, http.StatusOK, map[string]string{"status": "deleted"})
	}
}

// HandleWarrantyTicketPhotos handles GET (list) and POST (upload photo) for /api/warranties/{id}/photos
func (s *Server) HandleWarrantyTicketPhotos(w http.ResponseWriter, r *http.Request) {
	ticketID := r.PathValue("id")
	switch r.Method {
	case http.MethodGet:
		if _, ok := s.warrantyTicketForActor(w, r, ticketID, domain.RoleCanAccessProjects, "no tenés permiso para ver garantías"); !ok {
			return
		}
		photos, err := s.Store.ListWarrantyTicketPhotos(r.Context(), ticketID)
		if err != nil {
			respondWithInternalError(w, err, "list warranty ticket photos")
			return
		}
		respondWithJSON(w, http.StatusOK, photos)

	case http.MethodPost:
		ticket, ok := s.warrantyTicketForActor(w, r, ticketID, domain.RoleCanWorkWarranty, "no tenés permiso para editar garantías")
		if !ok {
			return
		}
		contentType := r.Header.Get("Content-Type")
		photoID, err := randomHex(16)
		if err != nil {
			respondWithInternalError(w, err, "warranty photo id")
			return
		}

		// Case 1: JSON body — an external https image only (#1831).
		if strings.HasPrefix(contentType, "application/json") {
			var req struct {
				Kind         domain.WarrantyPhotoKind `json:"kind"`
				URL          string                   `json:"url"`
				ThumbnailURL string                   `json:"thumbnail_url,omitempty"`
				Caption      string                   `json:"caption,omitempty"`
			}
			if !decodeJSONBody(w, r, &req) {
				return
			}
			if !validExternalPhotoURL(req.URL) || (req.ThumbnailURL != "" && !validExternalPhotoURL(req.ThumbnailURL)) {
				respondWithError(w, http.StatusBadRequest, "la url debe ser una imagen externa https; las fotos propias se suben como archivo")
				return
			}
			kind := req.Kind
			if kind == "" {
				kind = domain.WarrantyPhotoIssueReport
			}
			if !domain.ValidWarrantyPhotoKind(kind) {
				respondWithError(w, http.StatusBadRequest, "tipo de foto inválido")
				return
			}
			thumb := strings.TrimSpace(req.ThumbnailURL)
			if thumb == "" {
				thumb = strings.TrimSpace(req.URL)
			}
			photo := domain.WarrantyTicketPhoto{
				ID:           photoID,
				TicketID:     ticket.ID,
				Kind:         kind,
				URL:          strings.TrimSpace(req.URL),
				ThumbnailURL: thumb,
				Caption:      req.Caption,
			}
			if err := s.Store.AddWarrantyTicketPhoto(r.Context(), &photo); err != nil {
				respondWithInternalError(w, err, "save warranty photo")
				return
			}
			respondWithJSON(w, http.StatusCreated, photo)
			return
		}

		// Case 2: Multipart form upload — server-named file, recorded as the
		// photo's own media_file.
		if strings.HasPrefix(contentType, "multipart/form-data") {
			filename, ok := s.saveMultipartPhoto(w, r)
			if !ok {
				return
			}
			kind := domain.WarrantyPhotoIssueReport
			if r.FormValue("kind") == string(domain.WarrantyPhotoResolutionProof) {
				kind = domain.WarrantyPhotoResolutionProof
			}
			fileURL := mediaURLPrefix + filename
			photo := domain.WarrantyTicketPhoto{
				ID:           photoID,
				TicketID:     ticket.ID,
				Kind:         kind,
				URL:          fileURL,
				ThumbnailURL: fileURL,
				Caption:      r.FormValue("caption"),
				MediaFile:    filename,
			}
			if err := s.Store.AddWarrantyTicketPhoto(r.Context(), &photo); err != nil {
				respondWithInternalError(w, err, "save warranty photo")
				return
			}
			respondWithJSON(w, http.StatusCreated, photo)
			return
		}
		respondWithError(w, http.StatusBadRequest, "Content-Type debe ser application/json o multipart/form-data")

	default:
		respondWithError(w, http.StatusMethodNotAllowed, "método no permitido")
	}
}

// HandleWarrantyTicketPhotoDelete handles DELETE /api/warranties/{id}/photos/{photoId}
func (s *Server) HandleWarrantyTicketPhotoDelete(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodDelete {
		respondWithError(w, http.StatusMethodNotAllowed, "método no permitido")
		return
	}
	ticketID := r.PathValue("id")
	photoID := r.PathValue("photoId")
	if ticketID == "" || photoID == "" {
		respondWithError(w, http.StatusBadRequest, "faltan parámetros de ruta")
		return
	}
	ticket, ok := s.warrantyTicketForActor(w, r, ticketID, domain.RoleCanWorkWarranty, "no tenés permiso para editar garantías")
	if !ok {
		return
	}
	mediaFile, err := s.Store.DeleteWarrantyTicketPhoto(r.Context(), ticket.ID, photoID)
	if err != nil {
		if strings.Contains(err.Error(), "not found") {
			respondWithError(w, http.StatusNotFound, "foto no encontrada")
			return
		}
		respondWithInternalError(w, err, "delete warranty photo")
		return
	}
	// Only the photo's own server-issued file, and only after commit.
	s.removeOwnedMediaFileOnCommit(r.Context(), mediaFile)
	respondWithJSON(w, http.StatusOK, map[string]string{"status": "deleted"})
}
