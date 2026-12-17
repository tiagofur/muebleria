// Platform-provisioning step-up gate for POST /api/organizations (#1830 A2).
// Consumed by routes_platform.go, ahead of the idempotency wrapper.
package api

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"net/http"

	openapi "github.com/tiagofur/muebles-backend/internal/api/openapi/generated"
	"github.com/tiagofur/muebles-backend/internal/auth"
	"github.com/tiagofur/muebles-backend/internal/domain"
)

// isPlatformProvisioning is the single predicate that separates platform
// provisioning (a platform admin creating any organization, choosing its
// bootstrap admin, entitlements or a catalog to clone) from the narrower
// factory self-service contract on the same route.
func isPlatformProvisioning(claims *auth.Claims, body openapi.ProvisionOrganizationRequest) bool {
	return claims.PlatformAdmin && (claims.OrgID == "" || body.BootstrapAdminUserID != nil || body.Entitlements != nil || body.CloneCatalogFrom != nil)
}

// RequirePlatformProvisioningStepUp demands a fresh platform_admin step-up
// for platform provisioning, like every other platform mutation; factory
// self-service on the same route is untouched. It runs BEFORE
// RequireIdempotency so a step-up challenge never becomes the stored receipt
// of the Idempotency-Key the client reuses on its retry. A platform-admin
// body that does not parse cleanly is treated as provisioning (fail closed);
// the handler still rejects it afterwards.
func (s *Server) RequirePlatformProvisioningStepUp(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		claims := claimsFromRequest(r)
		if claims == nil || !claims.PlatformAdmin {
			next.ServeHTTP(w, r)
			return
		}
		raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxJSONBodyBytes))
		if err != nil {
			var maxErr *http.MaxBytesError
			if errors.As(err, &maxErr) {
				respondWithError(w, http.StatusRequestEntityTooLarge, "request body too large")
				return
			}
			respondWithError(w, http.StatusBadRequest, "invalid request body")
			return
		}
		r.Body = io.NopCloser(bytes.NewReader(raw))
		var body openapi.ProvisionOrganizationRequest
		if json.Unmarshal(raw, &body) == nil && !isPlatformProvisioning(claims, body) {
			next.ServeHTTP(w, r)
			return
		}
		if !s.enforceStepUp(w, r, domain.StepUpScopePlatformAdmin) {
			return
		}
		next.ServeHTTP(w, r)
	})
}
