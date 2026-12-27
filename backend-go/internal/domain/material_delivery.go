package domain

import (
	"errors"
	"fmt"
	"math"
	"reflect"
	"slices"
	"time"
)

// #1895: a picking list is handed over whole, so "delivered" is a fact about
// the list, not a quantity: while the list of a kind is despachada, every
// requirement line of that kind already left the warehouse. The authority is
// project_picking; DispatchedKinds is its projection onto the planning.

var (
	ErrPickingLinesNotAccepted = errors.New("las cantidades de esta obra salen de su liberación: el despacho no acepta líneas")
	ErrPickingNothingRequired  = errors.New("la liberación de esta obra no pide material de esta lista")
)

// IsDispatched reports whether the picking list of a kind left the warehouse.
func (p *MaterialPlanning) IsDispatched(kind string) bool {
	return p != nil && slices.Contains(p.DispatchedKinds, kind)
}

// WithDispatchedKinds returns the planning carrying the current list states.
func (p *MaterialPlanning) WithDispatchedKinds(kinds []string) *MaterialPlanning {
	if p == nil {
		return nil
	}
	next := *p
	next.DispatchedKinds = kinds
	return &next
}

// holdsStock reports whether a reservation still occupies warehouse balance:
// it does until its list is dispatched, before and after the release. The
// `released` status exists in plannings released before #1895, whose material
// was never tracked past the release, and in cancelled works (#741); neither
// holds.
func (p *MaterialPlanning) holdsStock(r MaterialReservation) bool {
	return r.Status == MaterialReservationActive && !p.IsDispatched(r.Kind)
}

// ReservingReleaseID is the release whose requirements still hold reserved
// material; empty when nothing is held or no release is named.
func (p *MaterialPlanning) ReservingReleaseID() string {
	if p == nil || p.Requirements == nil {
		return ""
	}
	for _, r := range p.Reservations {
		if r.Status == MaterialReservationActive {
			return p.Requirements.ReleaseID
		}
	}
	return ""
}

// ReleaseActiveReservations frees every reservation still holding stock: the
// work it was for was cancelled (#741). On-hand stock does not move and the
// records stay as history.
func (p *MaterialPlanning) ReleaseActiveReservations(at time.Time) *MaterialPlanning {
	next := *p
	next.Reservations = append([]MaterialReservation(nil), p.Reservations...)
	for i := range next.Reservations {
		if r := &next.Reservations[i]; r.Status == MaterialReservationActive {
			r.Status = MaterialReservationReleased
			r.ReleasedAt = &at
		}
	}
	return &next
}

// reservedQuantities sums the reservations that cover a requirement line. A
// consumed one covers nothing by itself: either its list is dispatched, or it
// was unmarked and the material is back in the warehouse.
func (p *MaterialPlanning) reservedQuantities() map[string]float64 {
	out := map[string]float64{}
	if p == nil {
		return out
	}
	for _, r := range p.Reservations {
		if r.Status != MaterialReservationConsumed && !p.IsDispatched(r.Kind) {
			out[r.Kind+":"+r.MaterialID] += r.Quantity
		}
	}
	return out
}

// pendingQuantity is what a line still needs from the warehouse.
func (p *MaterialPlanning) pendingQuantity(line MaterialRequirementLine) float64 {
	if p.IsDispatched(line.Kind) {
		return 0
	}
	return math.Max(0, line.Quantity)
}

// ValidateCanonicalMaterialCommand binds a command to the exact release its
// requirements were derived from. Existing requirements own provenance;
// commands never infer a replacement release.
func ValidateCanonicalMaterialCommand(snap *MaterialPlanningSnapshot, projectID, releaseID string) error {
	if !snap.CanonicalReleaseExists {
		return nil
	}
	if releaseID == "" || snap.Planning == nil || snap.Planning.ProjectID != projectID || snap.Planning.Requirements == nil {
		return fmt.Errorf("CONFLICT:la planificación canónica requiere su production_release_id exacto")
	}
	req, release := snap.Planning.Requirements, snap.ProductionRelease
	if release == nil || req.ReleaseID != releaseID || req.SourceProductionReleaseID != releaseID || req.SourceProductionReleaseNumber != release.ReleaseNumber || req.SourceDesignRevisionNumber != release.DesignRevisionNumber || req.SourceDesignRevisionID != release.DesignRevisionID || req.SourceQuoteRevisionID != release.QuoteRevisionID || req.BomFingerprint != release.ManufacturingFingerprint || !reflect.DeepEqual(req.Lines, snap.CanonicalRequirements) {
		return fmt.Errorf("CONFLICT:la planificación no corresponde al requerimiento canónico congelado")
	}
	return nil
}

// ResolvePickingLines decides what a dispatch hands over. With a canonical
// release the frozen requirements are the only source; an obra without one
// keeps sending its list.
func ResolvePickingLines(snap *MaterialPlanningSnapshot, cmd PickingDispatchCommand) ([]PickingDispatchLine, error) {
	if !snap.CanonicalReleaseExists {
		return cmd.Lines, nil
	}
	if len(cmd.Lines) > 0 {
		return nil, ErrPickingLinesNotAccepted
	}
	if err := ValidateCanonicalMaterialCommand(snap, cmd.ProjectID, cmd.ProductionReleaseID); err != nil {
		return nil, err
	}
	var lines []PickingDispatchLine
	for _, line := range snap.Planning.Requirements.Lines {
		if line.Kind == string(cmd.Material) {
			lines = append(lines, PickingDispatchLine{MaterialID: line.MaterialID, Quantity: line.Quantity})
		}
	}
	if len(lines) == 0 {
		return nil, ErrPickingNothingRequired
	}
	return lines, nil
}

// ValidateRequirementsRebind refuses to move an obra to other requirements
// once material left for the current ones: those lists would count as
// delivered against quantities nobody handed over.
func ValidateRequirementsRebind(snap *MaterialPlanningSnapshot, releaseID string, lines []MaterialRequirementLine) error {
	if len(snap.DispatchedKinds) == 0 {
		return nil
	}
	if snap.Planning == nil || snap.Planning.Requirements == nil {
		if !snap.CanonicalReleaseExists {
			return nil
		}
	} else if req := snap.Planning.Requirements; req.ReleaseID == releaseID && (!snap.CanonicalReleaseExists || reflect.DeepEqual(req.Lines, lines)) {
		return nil
	}
	return fmt.Errorf("CONFLICT:esta obra ya tiene listas despachadas: desmarcalas en Almacén antes de derivar otros requerimientos")
}
