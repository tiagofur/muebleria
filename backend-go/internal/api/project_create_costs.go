package api

// Contrato (#1831): costos de una cotización nueva cuando el actor no puede
// verlos (COST-01/02). Consumido por el POST de projects_handlers.go.

import (
	"net/http"
	"strings"

	"github.com/tiagofur/muebles-backend/internal/domain"
)

// applyServerOwnedCreateCosts makes margin_factor and labor_fixed_cost
// server-owned on create for an actor that cannot see costs: their template
// and project reads are redacted, so whatever they send is not a real cost.
// With source_template_id the template's values are copied (create from
// template); otherwise the workshop defaults apply. Actors who see costs keep
// sending their own values. Responds and returns false on failure.
func (s *Server) applyServerOwnedCreateCosts(w http.ResponseWriter, r *http.Request, p *domain.Project, sourceTemplateID string) bool {
	if s.actorCanViewCosts(r) {
		return true
	}
	if id := strings.TrimSpace(sourceTemplateID); id != "" {
		tpl, err := s.Store.GetProjectTemplateByID(r.Context(), id)
		if err != nil || tpl == nil {
			respondWithError(w, http.StatusBadRequest, "plantilla de origen no encontrada")
			return false
		}
		p.MarginFactor = tpl.MarginFactor
		p.LaborFixedCost = tpl.LaborFixedCost
		return true
	}
	ws, err := s.Store.GetWorkshopSettings(r.Context())
	if err != nil {
		respondWithInternalError(w, err, "workshop settings for project costs")
		return false
	}
	if ws.DefaultMarginFactor > 0 {
		p.MarginFactor = ws.DefaultMarginFactor
		p.LaborFixedCost = ws.DefaultLaborFixedCost
	}
	return true
}
