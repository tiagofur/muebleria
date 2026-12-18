package api

// Contrato (#1831): puerta común de los recursos colgados de una obra (fotos,
// garantías, mensajes internos, flujo técnico) — rol explícito + obra exacta +
// cartera — y la limpieza post-commit del archivo propio de una foto.
// Consumido por photos.go, warranties.go e internal_messages.go.

import (
	"context"
	"net/http"
	"net/url"
	"regexp"
	"strings"

	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/storage"
)

// loadProjectForActor authorizes the caller against one exact project:
// 401 without an actor, 403 when no role satisfies can, 404 when the project
// does not exist in the tenant or belongs to another seller's portfolio
// (existence is not revealed across portfolios).
func (s *Server) loadProjectForActor(w http.ResponseWriter, r *http.Request, projectID string, can func(domain.UserRole) bool, denied string) (*domain.Project, bool) {
	claims := claimsFromRequest(r)
	if claims == nil || claims.UserID == "" {
		respondWithError(w, http.StatusUnauthorized, "invalid token")
		return nil, false
	}
	roles := actorRoles(claims)
	if !requirePermission(w, domain.AnyRole(roles, can), denied) {
		return nil, false
	}
	if strings.TrimSpace(projectID) == "" {
		respondWithError(w, http.StatusBadRequest, "falta el id del proyecto")
		return nil, false
	}
	project, err := s.Store.GetProjectByID(r.Context(), projectID)
	if err != nil || project == nil || !domain.CanAccessOwnedResourceRoles(claims.UserID, roles, project.OwnerUserID) {
		respondWithError(w, http.StatusNotFound, "proyecto no encontrado")
		return nil, false
	}
	return project, true
}

// serverMediaFilePattern is the exact shape of a file the multipart photo
// upload writes (randomHex(16) + allowed extension). Mirrors the CHECK of
// migration 000204.
var serverMediaFilePattern = regexp.MustCompile(`^[0-9a-f]{32}\.(jpg|png|webp)$`)

// removeOwnedMediaFileOnCommit deletes the photo's own server-issued file once
// the request transaction commits. Nothing runs on rollback, and outside a
// commit scope nothing runs at all (conservative retention: an orphan on disk,
// never a destroyed file). The file name comes from the photo row's
// media_file column — never from a client-supplied URL.
func (s *Server) removeOwnedMediaFileOnCommit(ctx context.Context, mediaFile string) {
	if !serverMediaFilePattern.MatchString(mediaFile) || strings.TrimSpace(s.MediaDir) == "" {
		return
	}
	orgID := storage.OrgFromCtx(ctx)
	if strings.TrimSpace(orgID) == "" {
		return
	}
	mediaDir := s.MediaDir
	storage.OnCommit(ctx, func(context.Context) {
		removeProjectMediaPath(mediaDir, orgID, mediaFile)
	})
}

// validExternalPhotoURL accepts only an absolute https URL on another host
// for the JSON photo mode. Server media ('/api/media/...', relative or
// same-origin paths) is only ever attached through the multipart upload, so a
// JSON photo can never point at — and later delete — another resource's file.
func validExternalPhotoURL(raw string) bool {
	raw = strings.TrimSpace(raw)
	if raw == "" || len(raw) > 500 {
		return false
	}
	parsed, err := url.Parse(raw)
	if err != nil || parsed.Scheme != "https" || parsed.Host == "" || parsed.User != nil {
		return false
	}
	return !strings.HasPrefix(parsed.Path, mediaURLPrefix)
}
