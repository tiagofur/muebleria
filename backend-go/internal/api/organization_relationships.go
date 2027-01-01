package api

// Contrato: vínculos entre talleres (#453) — cada taller lee los suyos y su
// administrador los propone, acepta, suspende, reactiva o termina.

import (
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"

	openapi "github.com/tiagofur/muebles-backend/internal/api/openapi/generated"
	"github.com/tiagofur/muebles-backend/internal/application"
	"github.com/tiagofur/muebles-backend/internal/auth"
	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/storage"
)

const (
	relationshipPageDefault = 50
	relationshipPageMax     = 100
)

func registerRelationshipRoutes(server *Server, mux *http.ServeMux, authMW func(http.Handler) http.Handler) {
	// Every command opens or cuts what another organization can do here, so all
	// of them take a fresh organization_admin step-up.
	command := func(operation string, handler http.HandlerFunc) http.Handler {
		return authMW(server.RequireStepUp(domain.StepUpScopeOrganizationAdmin, server.RequireIdempotency(operation, handler)))
	}
	mux.Handle("GET /api/organization-relationships", authMW(http.HandlerFunc(server.HandleListOrganizationRelationships)))
	mux.Handle("GET /api/organization-relationships/{relationshipId}", authMW(http.HandlerFunc(server.HandleGetOrganizationRelationship)))
	mux.Handle("GET /api/manufacturers", authMW(http.HandlerFunc(server.HandleListManufacturers)))
	mux.Handle("GET /api/store-setups", authMW(http.HandlerFunc(server.HandleListStoreSetups)))
	mux.Handle("GET /api/sales-network", noStoreMiddleware(authMW(http.HandlerFunc(server.HandleGetSalesNetwork))))
	mux.Handle("POST /api/organization-relationships", command("relationships.propose", server.HandleProposeOrganizationRelationship))
	mux.Handle("POST /api/organization-relationships/{relationshipCommand}", relationshipCommandRouter(map[string]http.Handler{
		"accept":        command("relationships.accept", server.HandleAcceptOrganizationRelationship),
		"suspend":       command("relationships.suspend", server.HandleSuspendOrganizationRelationship),
		"reactivate":    command("relationships.reactivate", server.HandleReactivateOrganizationRelationship),
		"terminate":     command("relationships.terminate", server.HandleTerminateOrganizationRelationship),
		"update-terms":  command("relationships.update_terms", server.HandleUpdateOrganizationRelationshipTerms),
		"accept-terms":  command("relationships.accept_terms", server.HandleAcceptOrganizationRelationshipTerms),
		"decline-terms": command("relationships.decline_terms", server.HandleDeclineOrganizationRelationshipTerms),
	}))
}

func relationshipCommandRouter(commands map[string]http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		id, command, _ := strings.Cut(r.PathValue("relationshipCommand"), ":")
		handler, ok := commands[command]
		if !ok || !isValidUUID(id) {
			http.NotFound(w, r)
			return
		}
		r.SetPathValue("relationshipId", id)
		handler.ServeHTTP(w, r)
	})
}

func toRelationshipPartyDTO(p domain.RelationshipOrganization) openapi.OrganizationRelationshipParty {
	return openapi.OrganizationRelationshipParty{ID: p.ID, Name: p.Name, Slug: p.Slug, Type: openapi.OrganizationType(p.Type)}
}

func toRelationshipDTO(value domain.OrganizationRelationship, organizationID string) openapi.OrganizationRelationship {
	out := openapi.OrganizationRelationship{
		ID: value.ID, Type: openapi.OrganizationRelationshipType(value.Type), Status: openapi.OrganizationRelationshipStatus(value.Status),
		Source: toRelationshipPartyDTO(value.Source), Target: toRelationshipPartyDTO(value.Target), TermsVersion: int64(value.TermsVersion),
		Capabilities: make([]openapi.OrganizationRelationshipCapability, 0, len(value.Capabilities)),
		Actions:      []openapi.OrganizationRelationshipAction{},
		ValidFrom:    value.ValidFrom.UTC().Format(time.RFC3339Nano), Usable: value.UsableAt(time.Now()), OpenWorkCount: value.OpenWorkCount,
		CreatedAt: value.CreatedAt.UTC().Format(time.RFC3339Nano), UpdatedAt: value.UpdatedAt.UTC().Format(time.RFC3339Nano), Version: value.Version,
	}
	for _, capability := range value.Capabilities {
		out.Capabilities = append(out.Capabilities, openapi.OrganizationRelationshipCapability(capability))
	}
	if pending := value.PendingTerms; pending != nil {
		terms := openapi.OrganizationRelationshipPendingTerms{
			TermsVersion: int64(value.TermsVersion + 1), ProposedByOrganizationID: pending.ByOrganizationID,
			ProposedAt: pending.At.UTC().Format(time.RFC3339Nano), Capabilities: []openapi.OrganizationRelationshipCapability{},
		}
		for _, capability := range pending.Capabilities {
			terms.Capabilities = append(terms.Capabilities, openapi.OrganizationRelationshipCapability(capability))
		}
		if pending.ValidTo != nil {
			until := pending.ValidTo.UTC().Format(time.RFC3339Nano)
			terms.ValidTo = &until
		}
		out.PendingTerms = &terms
	}
	for _, action := range value.ActionsFor(organizationID) {
		out.Actions = append(out.Actions, openapi.OrganizationRelationshipAction(action))
	}
	if value.ValidTo != nil {
		until := value.ValidTo.UTC().Format(time.RFC3339Nano)
		out.ValidTo = &until
	}
	if value.StatusReason != "" {
		out.StatusReason = &value.StatusReason
	}
	return out
}

func respondWithRelationship(w http.ResponseWriter, status int, value domain.OrganizationRelationship, organizationID string) {
	w.Header().Set("ETag", FormatVersionETag(value.Version))
	respondWithJSON(w, status, toRelationshipDTO(value, organizationID))
}

// HandleListManufacturers answers which factories can manufacture for the
// workshop. Whoever creates projects needs it, without managing the network.
func (s *Server) HandleListManufacturers(w http.ResponseWriter, r *http.Request) {
	claims := claimsFromRequest(r)
	if claims == nil || claims.OrgID == "" || !domain.AnyRole(actorRoles(claims), domain.RoleCanMutateProjects) {
		respondWithAPIError(w, http.StatusForbidden, openapi.ApiErrorCodeForbidden, "no tenés permiso para crear cotizaciones", nil)
		return
	}
	store, ok := s.Store.(application.RelationshipStore)
	if !ok {
		respondWithError(w, http.StatusServiceUnavailable, "organization relationships are unavailable")
		return
	}
	relationships, err := application.NewRelationshipService(store).ManufacturerRelationships(r.Context(), claims.OrgID, "")
	if err != nil {
		respondWithInternalError(w, err, "list manufacturers")
		return
	}
	out := make([]openapi.Manufacturer, 0, len(relationships))
	for _, relationship := range relationships {
		factory := relationship.Counterparty(claims.OrgID)
		out = append(out, openapi.Manufacturer{ID: factory.ID, Name: factory.Name})
	}
	respondWithJSON(w, http.StatusOK, out)
}

func (s *Server) HandleListOrganizationRelationships(w http.ResponseWriter, r *http.Request) {
	claims, _, ok := s.requireOrgTeamCapability(w, r, domain.TeamCapabilityView)
	if !ok {
		return
	}
	values := r.URL.Query()
	q := storage.RelationshipQuery{
		Status: domain.RelationshipStatus(values.Get("status")), Type: domain.RelationshipType(values.Get("type")),
		Cursor: values.Get("cursor"), Limit: relationshipPageDefault,
	}
	invalid := ""
	if raw := values.Get("limit"); raw != "" {
		limit, err := strconv.Atoi(raw)
		if err != nil || limit < 1 || limit > relationshipPageMax {
			invalid = "limit"
		}
		q.Limit = limit
	}
	if q.Status != "" && !domain.IsValidRelationshipStatus(q.Status) {
		invalid = "status"
	}
	if q.Type != "" && !domain.IsValidRelationshipType(q.Type) {
		invalid = "type"
	}
	if invalid != "" {
		respondWithAPIError(w, http.StatusBadRequest, openapi.ApiErrorCodeBadRequest, "filtro inválido: "+invalid, nil)
		return
	}
	page, err := s.Store.ListOrganizationRelationships(r.Context(), q)
	if err != nil {
		respondWithRelationshipError(w, err)
		return
	}
	out := openapi.OrganizationRelationshipPage{Items: make([]openapi.OrganizationRelationship, 0, len(page.Items))}
	for _, item := range page.Items {
		out.Items = append(out.Items, toRelationshipDTO(item, claims.OrgID))
	}
	if page.NextCursor != "" {
		out.NextCursor = &page.NextCursor
	}
	respondWithJSON(w, http.StatusOK, out)
}

func (s *Server) HandleGetOrganizationRelationship(w http.ResponseWriter, r *http.Request) {
	claims, _, ok := s.requireOrgTeamCapability(w, r, domain.TeamCapabilityView)
	if !ok {
		return
	}
	id := r.PathValue("relationshipId")
	if !isValidUUID(id) {
		respondWithRelationshipError(w, storage.ErrRelationshipNotFound)
		return
	}
	value, err := s.Store.GetOrganizationRelationship(r.Context(), id)
	if err != nil {
		respondWithRelationshipError(w, err)
		return
	}
	respondWithRelationship(w, http.StatusOK, *value, claims.OrgID)
}

// requireRelationshipAdmin admits only the administrator of the active
// organization, in person: a support session reads relationships but does not
// commit the organization with another one.
func (s *Server) requireRelationshipAdmin(w http.ResponseWriter, r *http.Request) (*auth.Claims, *application.RelationshipService, bool) {
	claims, _, ok := s.requireOrgTeamCapability(w, r, domain.TeamCapabilityManageAll)
	if !ok {
		return nil, nil, false
	}
	store, ok := s.Store.(application.RelationshipStore)
	if !ok {
		respondWithError(w, http.StatusServiceUnavailable, "organization relationships are unavailable")
		return nil, nil, false
	}
	return claims, application.NewRelationshipService(store), true
}

func relationshipActor(r *http.Request, claims *auth.Claims) application.RelationshipActor {
	return application.RelationshipActor{
		UserID: claims.UserID, OrganizationID: claims.OrgID, MembershipID: claims.MembershipID,
		IP: clientIP(r), RequestID: RequestIDFromContext(r.Context()),
	}
}

func (s *Server) HandleProposeOrganizationRelationship(w http.ResponseWriter, r *http.Request) {
	claims, service, ok := s.requireRelationshipAdmin(w, r)
	if !ok {
		return
	}
	var body openapi.ProposeOrganizationRelationshipRequest
	if !decodeGeneratedJSONBody(w, r, &body) {
		return
	}
	cmd := application.ProposeRelationshipCommand{
		RelationshipActor: relationshipActor(r, claims), Type: domain.RelationshipType(body.Type),
		CounterpartySlug: strings.TrimSpace(body.CounterpartySlug),
	}
	for _, capability := range body.Capabilities {
		cmd.Capabilities = append(cmd.Capabilities, domain.RelationshipCapability(capability))
	}
	if body.ValidFrom != nil {
		from, err := time.Parse(time.RFC3339, *body.ValidFrom)
		if err != nil {
			respondWithError(w, http.StatusBadRequest, "valid_from inválido")
			return
		}
		cmd.ValidFrom = from
	}
	if body.ValidTo != nil {
		to, err := time.Parse(time.RFC3339, *body.ValidTo)
		if err != nil {
			respondWithError(w, http.StatusBadRequest, "valid_to inválido")
			return
		}
		cmd.ValidTo = &to
	}
	value, err := service.ProposeRelationship(r.Context(), cmd)
	if err != nil {
		respondWithRelationshipError(w, err)
		return
	}
	respondWithRelationship(w, http.StatusCreated, *value, claims.OrgID)
}

func (s *Server) HandleAcceptOrganizationRelationship(w http.ResponseWriter, r *http.Request) {
	s.relationshipCommand(w, r, func(service *application.RelationshipService, cmd application.RelationshipCommand) (*domain.OrganizationRelationship, bool, error) {
		var body openapi.AcceptOrganizationRelationshipRequest
		if !decodeGeneratedJSONBody(w, r, &body) {
			return nil, false, nil
		}
		cmd.TermsVersion = int(body.TermsVersion)
		value, err := service.AcceptRelationship(r.Context(), cmd)
		return value, true, err
	})
}

func (s *Server) HandleSuspendOrganizationRelationship(w http.ResponseWriter, r *http.Request) {
	s.relationshipCommand(w, r, func(service *application.RelationshipService, cmd application.RelationshipCommand) (*domain.OrganizationRelationship, bool, error) {
		var body openapi.SuspendOrganizationRelationshipRequest
		if !decodeGeneratedJSONBody(w, r, &body) {
			return nil, false, nil
		}
		cmd.Reason = body.Reason
		value, err := service.SuspendRelationship(r.Context(), cmd)
		return value, true, err
	})
}

func (s *Server) HandleReactivateOrganizationRelationship(w http.ResponseWriter, r *http.Request) {
	s.relationshipCommand(w, r, func(service *application.RelationshipService, cmd application.RelationshipCommand) (*domain.OrganizationRelationship, bool, error) {
		value, err := service.ReactivateRelationship(r.Context(), cmd)
		return value, true, err
	})
}

func (s *Server) HandleTerminateOrganizationRelationship(w http.ResponseWriter, r *http.Request) {
	s.relationshipCommand(w, r, func(service *application.RelationshipService, cmd application.RelationshipCommand) (*domain.OrganizationRelationship, bool, error) {
		var body openapi.TerminateOrganizationRelationshipRequest
		if !decodeGeneratedJSONBody(w, r, &body) {
			return nil, false, nil
		}
		cmd.Reason, cmd.OpenWorkCount = body.Reason, body.OpenWorkCount
		value, err := service.TerminateRelationship(r.Context(), cmd)
		return value, true, err
	})
}

func (s *Server) HandleUpdateOrganizationRelationshipTerms(w http.ResponseWriter, r *http.Request) {
	s.relationshipCommand(w, r, func(service *application.RelationshipService, cmd application.RelationshipCommand) (*domain.OrganizationRelationship, bool, error) {
		// An omitted valid_to is not the same as an explicit "no end".
		var body struct {
			openapi.UpdateOrganizationRelationshipTermsRequest
			ValidTo json.RawMessage `json:"valid_to"`
		}
		if !decodeGeneratedJSONBody(w, r, &body) {
			return nil, false, nil
		}
		var validTo *string
		if body.ValidTo == nil || json.Unmarshal(body.ValidTo, &validTo) != nil {
			respondWithError(w, http.StatusBadRequest, "valid_to inválido")
			return nil, false, nil
		}
		for _, capability := range body.Capabilities {
			cmd.Terms.Capabilities = append(cmd.Terms.Capabilities, domain.RelationshipCapability(capability))
		}
		if validTo != nil {
			until, err := time.Parse(time.RFC3339, *validTo)
			if err != nil {
				respondWithError(w, http.StatusBadRequest, "valid_to inválido")
				return nil, false, nil
			}
			// The precision the database keeps, so equal terms compare equal.
			until = until.Truncate(time.Microsecond)
			cmd.Terms.ValidTo = &until
		}
		value, err := service.UpdateRelationshipTerms(r.Context(), cmd)
		return value, true, err
	})
}

func (s *Server) HandleAcceptOrganizationRelationshipTerms(w http.ResponseWriter, r *http.Request) {
	s.relationshipCommand(w, r, func(service *application.RelationshipService, cmd application.RelationshipCommand) (*domain.OrganizationRelationship, bool, error) {
		var body openapi.AcceptOrganizationRelationshipRequest
		if !decodeGeneratedJSONBody(w, r, &body) {
			return nil, false, nil
		}
		cmd.TermsVersion = int(body.TermsVersion)
		value, err := service.AcceptRelationshipTerms(r.Context(), cmd)
		return value, true, err
	})
}

func (s *Server) HandleDeclineOrganizationRelationshipTerms(w http.ResponseWriter, r *http.Request) {
	s.relationshipCommand(w, r, func(service *application.RelationshipService, cmd application.RelationshipCommand) (*domain.OrganizationRelationship, bool, error) {
		value, err := service.DeclineRelationshipTerms(r.Context(), cmd)
		return value, true, err
	})
}

// relationshipCommand runs what the commands share. run reports false when it
// already answered.
func (s *Server) relationshipCommand(w http.ResponseWriter, r *http.Request,
	run func(*application.RelationshipService, application.RelationshipCommand) (*domain.OrganizationRelationship, bool, error),
) {
	claims, service, ok := s.requireRelationshipAdmin(w, r)
	if !ok {
		return
	}
	expectedVersion, ok := RequireIfMatch(w, r)
	if !ok {
		return
	}
	value, ok, err := run(service, application.RelationshipCommand{
		RelationshipActor: relationshipActor(r, claims), RelationshipID: r.PathValue("relationshipId"), ExpectedVersion: expectedVersion,
	})
	if !ok {
		return
	}
	if err != nil {
		respondWithRelationshipError(w, err)
		return
	}
	respondWithRelationship(w, http.StatusOK, *value, claims.OrgID)
}

func respondWithRelationshipError(w http.ResponseWriter, err error) {
	var openWork *application.RelationshipOpenWorkError
	switch {
	case errors.Is(err, application.ErrInvalidRelationshipCommand):
		respondWithAPIError(w, http.StatusBadRequest, openapi.ApiErrorCodeBadRequest, "Revisá el tipo, los permisos, las fechas y el motivo del vínculo", nil)
	case errors.Is(err, storage.ErrRelationshipCursorInvalid):
		respondWithAPIError(w, http.StatusBadRequest, openapi.ApiErrorCodeBadRequest, "filtro inválido: cursor", nil)
	case errors.Is(err, storage.ErrRelationshipNotFound):
		respondWithAPIError(w, http.StatusNotFound, openapi.ApiErrorCodeNotFound, "No encontramos ese vínculo", nil)
	case errors.Is(err, application.ErrRelationshipCounterpartyNotFound):
		respondWithAPIError(w, http.StatusNotFound, openapi.ApiErrorCodeNotFound, "No encontramos un taller con ese identificador que pueda tener este vínculo", nil)
	case errors.Is(err, storage.ErrRelationshipExists):
		respondWithAPIError(w, http.StatusConflict, openapi.ApiErrorCodeRelationshipAlreadyExists, "Ya hay un vínculo abierto entre estos talleres", nil)
	case errors.Is(err, storage.ErrVersionConflict):
		respondWithAPIError(w, http.StatusConflict, openapi.ApiErrorCodeVersionConflict, "El vínculo cambió; actualizá e intentá de nuevo", nil)
	case errors.Is(err, application.ErrRelationshipStatusConflict):
		respondWithAPIError(w, http.StatusConflict, openapi.ApiErrorCodeRelationshipStatusConflict, "Tu taller no puede hacer eso con el vínculo en su estado actual", nil)
	case errors.Is(err, application.ErrSalesNetworkNotAllowed):
		respondWithAPIError(w, http.StatusForbidden, openapi.ApiErrorCodeSalesNetworkNotAllowed, "Tu plan no permite sumar más talleres de venta", nil)
	case errors.As(err, &openWork):
		respondWithAPIError(w, http.StatusConflict, openapi.ApiErrorCodeRelationshipOpenWork, "Hay obras abiertas entre los talleres; confirmá cuántas son antes de terminar el vínculo",
			map[string]any{"open_work_count": openWork.Count})
	default:
		respondWithInternalError(w, err, "organization relationship")
	}
}
