package api

import (
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/domain/engine"
)

// Contrato (#1832): qué campos del agregado de proyecto escribe el cliente y
// cuáles fija el servidor, en el alta (POST) y en el guardado (PUT).
//
// El PUT reescribe el agregado entero que manda el cliente; todo lo que tiene
// su propio comando (estado comercial, flujo técnico, instalación, piso de un
// proyecto liberado, costos que el actor no ve) se restaura desde la fila
// guardada, leída bajo el lock de LockProjectAggregate.

// clearServerOwnedCreateFields (A10) resets everything a create must not take
// from the client. A new quote starts with no commercial outcome, no
// engineering/production history and a pending technical workflow; those
// states are reached only through their gated commands.
func clearServerOwnedCreateFields(p *domain.Project) {
	p.CommercialStatus = nil
	p.Approvals = nil
	p.ProductionRelease = nil
	p.ResolvedProductionRelease = nil
	p.PartInstances = nil
	p.ModuleUnits = nil
	p.DesignRevisions = nil
	p.EngineeringLog = nil
	p.MaterialsRelease = nil
	// CutPlan / NestingImport stay: they are optimizer output the client
	// authors (the same roles write them through PUT), not a state reached
	// through a gated command.
	p.ChangeOrders = nil
	p.PlanEditSession = nil
	p.InstallationChecklist = nil
	p.Installation = nil
	p.FloorEvents = nil
	p.TechnicalStatus = ""
	p.SurveyCompletedAt = nil
	p.PriceSnapshot = nil
	p.DevModeMarkedAt = nil
	p.AggregateRevision = 0
	for i := range p.Items {
		p.Items[i].FloorStatus = ""
	}
}

// authorizeCreateTechnicalFields (#1832) lets the project form set the
// engineer and the installation date on create, under the same rule as the
// save: only roles that run the technical workflow, with valid values.
func authorizeCreateTechnicalFields(w http.ResponseWriter, roles []domain.UserRole, p *domain.Project) bool {
	p.AssignedEngineerID = strings.TrimSpace(p.AssignedEngineerID)
	if p.InstallationScheduledDate != nil && *p.InstallationScheduledDate == "" {
		p.InstallationScheduledDate = nil
	}
	if p.AssignedEngineerID == "" && p.InstallationScheduledDate == nil {
		return true
	}
	return validateTechnicalFieldEdit(w, roles, p)
}

func validateTechnicalFieldEdit(w http.ResponseWriter, roles []domain.UserRole, p *domain.Project) bool {
	if !requirePermission(w, domain.AnyRole(roles, domain.RoleCanUpdateTechnicalWorkflow), "sólo ingeniería, producción o gerencia cambian el responsable técnico o la fecha de instalación") {
		return false
	}
	p.AssignedEngineerID = strings.TrimSpace(p.AssignedEngineerID)
	if p.AssignedEngineerID != "" && !isValidUUID(p.AssignedEngineerID) {
		respondWithError(w, http.StatusBadRequest, "responsable técnico inválido")
		return false
	}
	if p.InstallationScheduledDate != nil && *p.InstallationScheduledDate == "" {
		p.InstallationScheduledDate = nil
	}
	if !validOptionalDate(p.InstallationScheduledDate) {
		respondWithError(w, http.StatusBadRequest, "fecha de instalación inválida (AAAA-MM-DD)")
		return false
	}
	return true
}

// restoreServerOwnedTechnicalFields (#1832, with #1831) keeps the technical
// workflow under its own command. Status and survey date only move through
// PATCH /technical-workflow (transitions, loading guard, server stamp). The
// engineer and the installation date stay editable from the project form,
// but only for the roles that run the technical workflow; anyone else gets
// an explicit 403 instead of a silently dropped edit.
func restoreServerOwnedTechnicalFields(w http.ResponseWriter, roles []domain.UserRole, p *domain.Project, existing *domain.Project) bool {
	p.TechnicalStatus = existing.TechnicalStatus
	p.SurveyCompletedAt = existing.SurveyCompletedAt

	engineerChanged := strings.TrimSpace(p.AssignedEngineerID) != existing.AssignedEngineerID
	dateChanged := derefString(p.InstallationScheduledDate) != derefString(existing.InstallationScheduledDate)
	if !engineerChanged && !dateChanged {
		p.AssignedEngineerID = existing.AssignedEngineerID
		p.InstallationScheduledDate = existing.InstallationScheduledDate
		return true
	}
	return validateTechnicalFieldEdit(w, roles, p)
}

// restoreCostsForCostBlindActor (A3) is the inverse of RedactProjectCosts on
// the write path. A caller that cannot view costs received margin, fixed
// labor and the snapshot breakdown as zeros; whatever it sends back is not a
// decision it could have made. The stored values stay authoritative.
func restoreCostsForCostBlindActor(p *domain.Project, existing *domain.Project) {
	p.MarginFactor = existing.MarginFactor
	p.LaborFixedCost = existing.LaborFixedCost
}

// serverOwnedSnapshot (A3) decides the price snapshot of a
// cost-blind save. A closed quote keeps its stored snapshot; a quote that
// closes in this save is frozen by the server from the stored costs and the
// live catalog (the client's copy was built from redacted numbers); a draft
// has none. It also decides for a store that sells at retail prices (#455),
// whoever saves. Returns false after answering the request.
func (s *Server) serverOwnedSnapshot(w http.ResponseWriter, r *http.Request, p *domain.Project, existing *domain.Project) bool {
	if p.Status == "" {
		p.Status = existing.Status
	}
	if !engine.IsProjectClosed(p.Status) {
		p.PriceSnapshot = nil
		return true
	}
	if engine.IsProjectClosed(existing.Status) && existing.PriceSnapshot != nil {
		p.PriceSnapshot = existing.PriceSnapshot
		return true
	}
	catalog, err := s.Store.GetFullCatalog(r.Context())
	if err != nil {
		respondWithInternalError(w, err, "handler: load catalog for price snapshot")
		return false
	}
	return s.freezeProjectPrice(w, r, p, catalog)
}

// missingRetailPrice is why a project without a retail price has none at all:
// the store does not have the costs of its factory (#455). With costs the
// calculated price stands and there is no reason.
func (s *Server) missingRetailPrice(r *http.Request, sale *domain.ProjectRetailSale) (reason, err error) {
	withheld, err := s.Store.CatalogCostsWithheld(r.Context())
	if err != nil || !withheld {
		return nil, err
	}
	if sale != nil && sale.Missing != nil {
		return sale.Missing, nil
	}
	return domain.MissingRetailPrices(nil, "", ""), nil
}

// freezeProjectPrice captures the price snapshot with the same inputs as the
// live estimate (HandleProjectCalculate): design-authoritative dims and the
// governed profile hardware demand (#1852). Returns false after answering.
func (s *Server) freezeProjectPrice(w http.ResponseWriter, r *http.Request, p *domain.Project, catalog domain.Catalog) bool {
	if err := s.Store.MarkDesignDimsAuthoritative(r.Context(), p); err != nil {
		var unpriceable *engine.UnitParametersError
		if errors.As(err, &unpriceable) {
			respondWithError(w, http.StatusUnprocessableEntity, "no se pudo congelar el precio: "+unpriceable.Error())
			return false
		}
		respondWithInternalError(w, err, "handler: design dims authority for price snapshot")
		return false
	}
	priced, profileDemand, err := s.Store.PrepareLivePricing(r.Context(), p, catalog)
	if err != nil {
		respondWithError(w, http.StatusUnprocessableEntity, "no se pudo congelar el precio: "+err.Error())
		return false
	}
	snap, err := engine.CaptureQuoteSnapshot(priced, catalog, profileDemand, time.Now().UTC())
	if err != nil {
		respondWithError(w, http.StatusUnprocessableEntity, "no se pudo congelar el precio: "+err.Error())
		return false
	}
	// #455: what a store closes is what its quote charges.
	sale, err := s.Store.PriceProjectAtRetail(r.Context(), *p, catalog)
	if err != nil {
		respondWithInternalError(w, err, "handler: retail prices for price snapshot")
		return false
	}
	if sale != nil && sale.Total != nil {
		snap.Breakdown.SalePrice = *sale.Total
	} else if missing, err := s.missingRetailPrice(r, sale); err != nil {
		respondWithInternalError(w, err, "handler: costs of the catalog for price snapshot")
		return false
	} else if missing != nil {
		respondWithError(w, http.StatusUnprocessableEntity, "no se pudo congelar el precio: "+missing.Error())
		return false
	}
	p.PriceSnapshot = &snap
	return true
}
