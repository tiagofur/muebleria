package api

import (
	"errors"
	"net/http"

	openapi "github.com/tiagofur/muebles-backend/internal/api/openapi/generated"
	"github.com/tiagofur/muebles-backend/internal/application"
	"github.com/tiagofur/muebles-backend/internal/auth"
	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/storage"
)

func claimsFromRequest(r *http.Request) *auth.Claims {
	claims, ok := r.Context().Value(UserContextKey).(*auth.Claims)
	if !ok || claims == nil {
		return nil
	}
	return claims
}

// actorRoles resolves the actor's effective role set with union semantics
// (ADR-0005): the live membership roles from the token; single-role tokens
// (and legacy tests that only set Role) fall back to that one role.
func actorRoles(claims *auth.Claims) []domain.UserRole {
	if claims == nil {
		return nil
	}
	if len(claims.Roles) > 0 {
		out := make([]domain.UserRole, len(claims.Roles))
		for i, r := range claims.Roles {
			out[i] = domain.UserRole(r)
		}
		return out
	}
	if claims.Role != "" {
		return []domain.UserRole{domain.UserRole(claims.Role)}
	}
	return nil
}

func actorID(claims *auth.Claims) string {
	if claims == nil {
		return ""
	}
	return claims.UserID
}

// requirePermission responds 403 and returns false when ok is false.
func requirePermission(w http.ResponseWriter, ok bool, message string) bool {
	if ok {
		return true
	}
	if message == "" {
		message = "no tenés permiso para esta acción"
	}
	respondWithError(w, http.StatusForbidden, message)
	return false
}

func filterCustomersByOwner(list []domain.Customer, actorID string, roles []domain.UserRole) []domain.Customer {
	if domain.RolesSeesAllOwners(roles) {
		return list
	}
	out := make([]domain.Customer, 0, len(list))
	for _, c := range list {
		if c.OwnerUserID == actorID {
			out = append(out, c)
		}
	}
	return out
}

func filterProjectsByOwner(list []domain.Project, actorID string, roles []domain.UserRole) []domain.Project {
	if domain.RolesSeesAllOwners(roles) {
		return list
	}
	out := make([]domain.Project, 0, len(list))
	for _, p := range list {
		if p.OwnerUserID == actorID {
			out = append(out, p)
		}
	}
	return out
}

// authorizeProjectOrgOwnership decides on create which organizations take part.
// The selling one may only be another when the caller belongs to it (#327). The
// manufacturing one, when it is not the caller's, comes from an active
// relationship and never from belonging to the factory's team (#453): the
// caller names a factory or, with only one available, gets it by default.
func (s *Server) authorizeProjectOrgOwnership(w http.ResponseWriter, r *http.Request, p *domain.Project) bool {
	claims := claimsFromRequest(r)
	if claims == nil || claims.OrgID == "" {
		return true
	}
	if p.SalesOrganizationID != "" && p.SalesOrganizationID != claims.OrgID {
		m, err := s.Store.GetActiveMembership(r.Context(), claims.UserID, p.SalesOrganizationID)
		if err != nil || m == nil || m.Status != domain.MembershipStatusActive || m.Organization.Status != domain.OrganizationStatusActive {
			respondWithError(w, http.StatusForbidden, "no podés asignar una organización a la que no pertenecés")
			return false
		}
	}
	organization, err := s.Store.GetOrganizationByID(r.Context(), claims.OrgID)
	if err != nil || organization == nil {
		respondWithInternalError(w, err, "project organization")
		return false
	}
	factoryID := p.ManufacturingOrganizationID
	if factoryID == claims.OrgID {
		factoryID = ""
	}
	if factoryID == "" && organization.Type == domain.OrganizationTypeFactory {
		return true
	}
	if factoryID != "" && !isValidUUID(factoryID) {
		respondWithFactoryError(w, application.ErrFactoryNotAuthorized)
		return false
	}
	store, ok := s.Store.(application.RelationshipStore)
	if !ok {
		respondWithError(w, http.StatusServiceUnavailable, "organization relationships are unavailable")
		return false
	}
	relationship, err := application.NewRelationshipService(store).ResolveManufacturer(r.Context(), relationshipActor(r, claims), factoryID)
	if err != nil {
		respondWithFactoryError(w, err)
		return false
	}
	p.ManufacturingOrganizationID, p.ManufacturingRelationshipID = relationship.Manufacturer(), relationship.ID
	return true
}

func respondWithFactoryError(w http.ResponseWriter, err error) {
	var choice *application.FactoryChoiceError
	switch {
	case errors.As(err, &choice):
		factories := make([]map[string]string, 0, len(choice.Factories))
		for _, factory := range choice.Factories {
			factories = append(factories, map[string]string{"id": factory.ID, "name": factory.Name})
		}
		respondWithAPIError(w, http.StatusUnprocessableEntity, openapi.ApiErrorCodeFactoryChoiceRequired,
			"Elegí qué fábrica va a fabricar la obra", map[string]any{"factories": factories})
	case errors.Is(err, application.ErrFactoryNotAuthorized), errors.Is(err, application.ErrRelationshipNotActive),
		errors.Is(err, application.ErrRelationshipCapabilityDenied), errors.Is(err, application.ErrRelationshipActorDenied),
		errors.Is(err, storage.ErrRelationshipNotFound), errors.Is(err, storage.ErrProjectManufacturerDenied):
		respondWithAPIError(w, http.StatusForbidden, openapi.ApiErrorCodeFactoryNotAuthorized,
			"Tu taller no tiene un vínculo activo con una fábrica que pueda fabricar esta obra", nil)
	default:
		respondWithInternalError(w, err, "project manufacturer")
	}
}

// orgSeesManufacturing reports whether the caller's organization scope may see
// the project's manufacturing-internal payload: the manufacturing organization
// always can; pilot rows where both orgs coincide (or the scope is unknown)
// keep full visibility (#327).
func orgSeesManufacturing(claims *auth.Claims, p *domain.Project) bool {
	if p == nil || p.ManufacturingOrganizationID == "" || claims == nil || claims.OrgID == "" {
		return true
	}
	return claims.OrgID == p.ManufacturingOrganizationID
}

// manufacturingOnly wraps manufacturing subresource handlers (#327): only
// the manufacturing organization may reach physical execution, MRP, quality,
// installation and job costing. The sales organization gets the same 404 as
// a missing project — cross-org access never confirms existence.
func (s *Server) manufacturingOnly(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		claims := claimsFromRequest(r)
		if claims != nil && claims.OrgID != "" {
			p, err := s.Store.GetProjectByID(r.Context(), r.PathValue("id"))
			if err != nil || p == nil {
				respondWithError(w, http.StatusNotFound, "obra no encontrada")
				return
			}
			if !orgSeesManufacturing(claims, p) {
				respondWithError(w, http.StatusNotFound, "obra no encontrada")
				return
			}
		}
		next(w, r)
	}
}

// installationParties wraps the installation of a project (#457). Its
// manufacturer reaches it as before; its seller, only once it said who installs.
// Which of them may write is decided by the store, with the project locked. A
// workshop from outside the project works through /api/installation-orders.
func (s *Server) installationParties(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		claims := claimsFromRequest(r)
		if claims != nil && claims.OrgID != "" {
			p, err := s.Store.GetProjectByID(r.Context(), r.PathValue("id"))
			if err != nil || p == nil || (!orgSeesManufacturing(claims, p) && !s.assignedInstallation(r, p.ID)) {
				respondWithError(w, http.StatusNotFound, "obra no encontrada")
				return
			}
		}
		next(w, r)
	}
}

// assignedInstallation fails closed: without an answer there is no assignment.
func (s *Server) assignedInstallation(r *http.Request, projectID string) bool {
	store, ok := s.Store.(application.InstallationOrderStore)
	if !ok {
		return false
	}
	page, err := store.ListInstallationOrders(r.Context(), storage.InstallationOrderQuery{ProjectID: projectID, State: "open", Limit: 1})
	return err == nil && len(page.Items) > 0
}

// redactProjectsForCaller applies the sales/manufacturing split (#327) to a
// project list in place: rows manufactured by another organization lose their
// manufacturing-internal fields.
func redactProjectsForCaller(claims *auth.Claims, list []domain.Project) {
	for i := range list {
		if !orgSeesManufacturing(claims, &list[i]) {
			domain.RedactProjectManufacturing(&list[i])
		}
	}
}
