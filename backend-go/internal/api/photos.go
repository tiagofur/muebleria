package api

import (
	"database/sql"
	"errors"
	"net/http"
	"strings"

	"github.com/tiagofur/muebles-backend/internal/domain"
)

// HandleShowcasePhotos handles GET /api/showcase/photos. The portfolio shows
// every installed/showcase photo of the tenant, but a seller without
// all-owners visibility only sees the customer name of their own projects
// (#1831): other customers stay anonymous.
func (s *Server) HandleShowcasePhotos(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		respondWithError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	claims := claimsFromRequest(r)
	roles := actorRoles(claims)
	if !requirePermission(w, domain.AnyRole(roles, domain.RoleCanAccessProjects), "no tenés permiso para ver las fotos de obra") {
		return
	}
	onlyShowcase := r.URL.Query().Get("only_showcase") == "true"
	items, err := s.Store.ListShowcasePhotos(r.Context(), onlyShowcase)
	if err != nil {
		respondWithInternalError(w, err, "list showcase photos")
		return
	}
	if !domain.RolesSeesAllOwners(roles) {
		uid := actorID(claims)
		for i := range items {
			if items[i].OwnerUserID == "" || items[i].OwnerUserID != uid {
				items[i].CustomerName = ""
			}
		}
	}
	respondWithJSON(w, http.StatusOK, items)
}

// HandleProjectPhotos handles GET (list) and POST (upload photo) for /api/projects/{id}/photos
func (s *Server) HandleProjectPhotos(w http.ResponseWriter, r *http.Request) {
	projectID := r.PathValue("id")

	switch r.Method {
	case http.MethodGet:
		if _, ok := s.loadProjectForActor(w, r, projectID, domain.RoleCanAccessProjects, "no tenés permiso para ver las fotos de obra"); !ok {
			return
		}
		photos, err := s.Store.ListProjectPhotos(r.Context(), projectID)
		if err != nil {
			respondWithInternalError(w, err, "list project photos")
			return
		}
		respondWithJSON(w, http.StatusOK, photos)

	case http.MethodPost:
		project, ok := s.loadProjectForActor(w, r, projectID, domain.RoleCanMutateProjects, "no tenés permiso para subir fotos de obra")
		if !ok {
			return
		}
		userID := actorID(claimsFromRequest(r))
		contentType := r.Header.Get("Content-Type")

		// Case 1: JSON payload — an external https image only (#1831). Server
		// media is attached exclusively through the multipart upload below.
		if strings.HasPrefix(contentType, "application/json") {
			var req struct {
				Stage        domain.ProjectPhotoStage `json:"stage"`
				URL          string                   `json:"url"`
				ThumbnailURL string                   `json:"thumbnail_url,omitempty"`
				Caption      string                   `json:"caption,omitempty"`
				IsShowcase   bool                     `json:"is_showcase"`
			}
			if !decodeJSONBody(w, r, &req) {
				return
			}
			if !validExternalPhotoURL(req.URL) || (req.ThumbnailURL != "" && !validExternalPhotoURL(req.ThumbnailURL)) {
				respondWithError(w, http.StatusBadRequest, "la url debe ser una imagen externa https; las fotos propias se suben como archivo")
				return
			}
			if req.Stage == "" {
				req.Stage = domain.ProjectPhotoStageInstalled
			}
			if !domain.ValidProjectPhotoStage(req.Stage) {
				respondWithError(w, http.StatusBadRequest, "etapa de foto inválida")
				return
			}
			photo := domain.ProjectPhoto{
				ProjectID:    project.ID,
				Stage:        req.Stage,
				URL:          strings.TrimSpace(req.URL),
				ThumbnailURL: strings.TrimSpace(req.ThumbnailURL),
				Caption:      req.Caption,
				IsShowcase:   req.IsShowcase,
				CreatedBy:    userID,
			}
			if err := s.Store.CreateProjectPhoto(r.Context(), &photo); err != nil {
				respondWithInternalError(w, err, "create project photo")
				return
			}
			respondWithJSON(w, http.StatusCreated, photo)
			return
		}

		// Case 2: Multipart form file upload — the server names the file and
		// records it as the photo's own media_file.
		filename, ok := s.saveMultipartPhoto(w, r)
		if !ok {
			return
		}
		stage := domain.ProjectPhotoStage(r.FormValue("stage"))
		if stage == "" {
			stage = domain.ProjectPhotoStageInstalled
		}
		if !domain.ValidProjectPhotoStage(stage) {
			respondWithError(w, http.StatusBadRequest, "etapa de foto inválida")
			return
		}
		isShowcase := r.FormValue("is_showcase") == "true" || r.FormValue("is_showcase") == "1"
		photo := domain.ProjectPhoto{
			ProjectID:  project.ID,
			Stage:      stage,
			URL:        mediaURLPrefix + filename,
			Caption:    r.FormValue("caption"),
			IsShowcase: isShowcase,
			CreatedBy:  userID,
			MediaFile:  filename,
		}
		if err := s.Store.CreateProjectPhoto(r.Context(), &photo); err != nil {
			respondWithInternalError(w, err, "create project photo")
			return
		}
		respondWithJSON(w, http.StatusCreated, photo)

	default:
		respondWithError(w, http.StatusMethodNotAllowed, "method not allowed")
	}
}

// HandleProjectPhotoByID handles PATCH (update metadata) and DELETE for
// /api/projects/{id}/photos/{photoId}. The photo must belong to {id} (#1831).
func (s *Server) HandleProjectPhotoByID(w http.ResponseWriter, r *http.Request) {
	projectID := r.PathValue("id")
	photoID := r.PathValue("photoId")
	if photoID == "" {
		respondWithError(w, http.StatusBadRequest, "falta el id de la foto")
		return
	}
	if r.Method != http.MethodPatch && r.Method != http.MethodDelete {
		respondWithError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	project, ok := s.loadProjectForActor(w, r, projectID, domain.RoleCanMutateProjects, "no tenés permiso para editar fotos de obra")
	if !ok {
		return
	}
	existing, err := s.Store.GetProjectPhotoByID(r.Context(), photoID)
	if err != nil || existing == nil || existing.ProjectID != project.ID {
		respondWithError(w, http.StatusNotFound, "foto no encontrada")
		return
	}

	switch r.Method {
	case http.MethodPatch:
		var req struct {
			Stage      *domain.ProjectPhotoStage `json:"stage,omitempty"`
			Caption    *string                   `json:"caption,omitempty"`
			IsShowcase *bool                     `json:"is_showcase,omitempty"`
		}
		if !decodeJSONBody(w, r, &req) {
			return
		}
		stage := existing.Stage
		if req.Stage != nil && *req.Stage != "" {
			if !domain.ValidProjectPhotoStage(*req.Stage) {
				respondWithError(w, http.StatusBadRequest, "etapa de foto inválida")
				return
			}
			stage = *req.Stage
		}
		caption := existing.Caption
		if req.Caption != nil {
			caption = *req.Caption
		}
		isShowcase := existing.IsShowcase
		if req.IsShowcase != nil {
			isShowcase = *req.IsShowcase
		}
		updated, err := s.Store.UpdateProjectPhoto(r.Context(), project.ID, photoID, caption, isShowcase, stage)
		if err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				respondWithError(w, http.StatusNotFound, "foto no encontrada")
				return
			}
			respondWithInternalError(w, err, "update project photo")
			return
		}
		respondWithJSON(w, http.StatusOK, updated)

	case http.MethodDelete:
		mediaFile, err := s.Store.DeleteProjectPhoto(r.Context(), project.ID, photoID)
		if err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				respondWithError(w, http.StatusNotFound, "foto no encontrada")
				return
			}
			respondWithInternalError(w, err, "delete project photo")
			return
		}
		// Only the photo's own server-issued file, and only after commit.
		s.removeOwnedMediaFileOnCommit(r.Context(), mediaFile)
		respondWithJSON(w, http.StatusOK, map[string]string{"status": "deleted"})
	}
}
