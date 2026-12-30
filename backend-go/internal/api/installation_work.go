package api

import (
	"errors"
	"net/http"

	openapi "github.com/tiagofur/muebles-backend/internal/api/openapi/generated"
	"github.com/tiagofur/muebles-backend/internal/application"
	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/storage"
)

// Contrato: el taller a cargo trabaja la instalación por su asignación (#457),
// con las mismas reglas que en la obra y sin leerla.

// workOrder resolves the order of the path for a person that works it.
func (s *Server) workOrder(w http.ResponseWriter, r *http.Request, write bool) (*application.InstallationOrderService, application.InstallationOrderActor, string, bool) {
	service, actor, ok := s.installationOrderService(w, r, write)
	if !ok {
		return nil, actor, "", false
	}
	id := r.PathValue("orderId")
	if !isValidUUID(id) {
		respondWithInstallationOrderError(w, domain.ErrInstallationOrderNotFound)
		return nil, actor, "", false
	}
	return service, actor, id, true
}

func (s *Server) HandleGetInstallationWork(w http.ResponseWriter, r *http.Request) {
	service, actor, id, ok := s.workOrder(w, r, false)
	if !ok {
		return
	}
	work, err := service.ReadWork(r.Context(), actor, id)
	respondWithInstallationWork(w, work, actor, err)
}

func (s *Server) HandlePutInstallationWork(w http.ResponseWriter, r *http.Request) {
	service, actor, id, ok := s.workOrder(w, r, true)
	if !ok {
		return
	}
	var next domain.InstallationJob
	if !decodeJSONBody(w, r, &next) {
		return
	}
	order, err := service.Get(r.Context(), actor, id)
	if err != nil {
		respondWithInstallationOrderError(w, err)
		return
	}
	next.ProjectID = order.ProjectID
	work, err := service.ChangeWork(r.Context(), actor, id, replaceInstallationJob(actor.Roles, claimsFromRequest(r), &next))
	respondWithInstallationWork(w, work, actor, err)
}

func (s *Server) HandleInstallationWorkCloseout(w http.ResponseWriter, r *http.Request) {
	service, actor, id, ok := s.workOrder(w, r, true)
	if !ok {
		return
	}
	var body openapi.InstallationWorkCloseoutRequest
	if !decodeGeneratedJSONBody(w, r, &body) {
		return
	}
	if body.Action != "complete_installation" && body.Action != "sign_off" {
		respondWithAPIError(w, http.StatusBadRequest, openapi.ApiErrorCodeBadRequest, "action debe ser complete_installation o sign_off", nil)
		return
	}
	if !domain.AnyRole(actor.Roles, func(role domain.UserRole) bool {
		return domain.RoleCanAppendProjectEvent(role, installationCloseoutEvents[string(body.Action)])
	}) {
		respondWithInstallationOrderError(w, domain.ErrInstallationOrderDenied)
		return
	}
	request := installationCloseoutRequest{Action: string(body.Action), SignedOffBy: valueOrZero(body.SignedOffBy), Notes: valueOrZero(body.Notes)}
	order, err := service.Get(r.Context(), actor, id)
	if err != nil {
		respondWithInstallationOrderError(w, err)
		return
	}
	work, err := service.ChangeWork(r.Context(), actor, id, installationCloseout(request, order.ProjectID, claimsFromRequest(r)))
	respondWithInstallationWork(w, work, actor, err)
}

func (s *Server) HandleInstallUnits(w http.ResponseWriter, r *http.Request) {
	service, actor, id, ok := s.workOrder(w, r, true)
	if !ok {
		return
	}
	var body openapi.InstallUnitsRequest
	if !decodeGeneratedJSONBody(w, r, &body) {
		return
	}
	if len(body.UnitIds) == 0 || len(body.UnitIds) > 500 {
		respondWithAPIError(w, http.StatusBadRequest, openapi.ApiErrorCodeBadRequest, "Elegí entre 1 y 500 muebles", nil)
		return
	}
	work, err := service.InstallUnits(r.Context(), actor, id, body.UnitIds)
	respondWithInstallationWork(w, work, actor, err)
}

// installationWorkResponse has the shape of openapi.InstallationWork; the job
// keeps the one it is stored with.
type installationWorkResponse struct {
	Order          openapi.InstallationOrder    `json:"order"`
	CustomerName   string                       `json:"customer_name,omitempty"`
	CustomerPhone  string                       `json:"customer_phone,omitempty"`
	SiteAddress    string                       `json:"site_address,omitempty"`
	Units          []openapi.InstallationUnit   `json:"units"`
	Installation   *domain.InstallationJob      `json:"installation,omitempty"`
	JobStatus      domain.InstallationJobStatus `json:"job_status"`
	CloseoutChecks []domain.CloseoutCheck       `json:"closeout_checks"`
	CloseoutReady  bool                         `json:"closeout_ready"`
}

func respondWithInstallationWork(w http.ResponseWriter, work *domain.InstallationWork, actor application.InstallationOrderActor, err error) {
	if err != nil {
		var gate *closeoutGateError
		if errors.As(err, &gate) || !installationOrderFailure(err) {
			respondWithInstallationError(w, err)
			return
		}
		respondWithInstallationOrderError(w, err)
		return
	}
	snap := work.Snapshot
	out := installationWorkResponse{Order: toInstallationOrderDTO(work.Order, actor), CustomerName: work.CustomerName, CustomerPhone: work.CustomerPhone,
		SiteAddress: work.SiteAddress, Units: []openapi.InstallationUnit{}, Installation: snap.Job,
		JobStatus: domain.DeriveInstallationJobStatus(snap.Job, snap.HasInstallationCompletedEvent), CloseoutChecks: []domain.CloseoutCheck{}}
	for _, unit := range work.Units {
		// How far it is on the floor of the factory is not of the installer.
		state := "not_ready"
		if unit.Status == "loaded" {
			state = "ready"
		} else if unit.Status == "installed" {
			state = "installed"
		}
		out.Units = append(out.Units, openapi.InstallationUnit{ID: unit.ID, Name: unit.Name, Quantity: int64(unit.Quantity), State: state})
	}
	checks, ready := domain.EvaluateCloseoutReadiness(snap.Units, snap.Items, snap.Job, false)
	out.CloseoutChecks = append(out.CloseoutChecks, checks...)
	out.CloseoutReady = ready
	respondWithJSON(w, http.StatusOK, out)
}

// installationOrderFailure tells the refusals of the assignment from the ones of
// the job, which answer like in the project.
func installationOrderFailure(err error) bool {
	for _, known := range []error{domain.ErrInstallationOrderNotFound, domain.ErrInstallationOrderDenied, domain.ErrInstallationByAnother,
		domain.ErrInstallationUnitsNotReady, domain.ErrInstallationWorkClosed, application.ErrRelationshipActorDenied, storage.ErrVersionConflict} {
		if errors.Is(err, known) {
			return true
		}
	}
	return false
}
