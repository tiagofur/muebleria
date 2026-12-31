package storage

import (
	"context"
	"sort"

	"github.com/tiagofur/muebles-backend/internal/domain"
)

// #1990: hardware of one exact ProductionRelease, as it was frozen: what each
// furniture mounts and what the obra buys. The current catalog, project and
// design are never consulted, so the workshop reads what was bought.

type ReleaseHardwareView struct {
	ReleaseID     string
	ReleaseNumber int
	Units         []ReleaseHardwareUnit
	// Purchase is what the warehouse was asked for, in whole packages.
	Purchase []ReleaseHardwareQuantity
}

type ReleaseHardwareUnit struct {
	FurnitureInstanceID string
	// ProjectItemID is the quote line the unit had when it was released.
	ProjectItemID string
	Lines         []ReleaseHardwareQuantity
}

type ReleaseHardwareQuantity struct {
	HardwareID string
	Quantity   float64
}

// GetReleaseHardware reads it as the organization that manufactures the obra;
// for any other one the release does not exist.
func (s *PostgresStore) GetReleaseHardware(ctx context.Context, projectID, releaseID string) (*ReleaseHardwareView, error) {
	if _, _, _, err := s.releaseLabelStanding(ctx, projectID, releaseID); err != nil {
		return nil, err
	}
	snapshot, err := s.releaseLabelSnapshot(ctx, projectID, releaseID)
	if err != nil {
		return nil, err
	}
	items, err := s.releaseUnitItems(ctx, projectID, releaseID)
	if err != nil {
		return nil, err
	}
	return releaseHardware(snapshot, items), nil
}

func releaseHardware(snapshot *ReleaseManufacturingSnapshot, items map[string]string) *ReleaseHardwareView {
	view := &ReleaseHardwareView{
		ReleaseID: snapshot.Release.ID, ReleaseNumber: snapshot.Release.ReleaseNumber,
		Units: make([]ReleaseHardwareUnit, 0, len(snapshot.Units)), Purchase: []ReleaseHardwareQuantity{},
	}
	for _, unit := range snapshot.Units {
		id, totals := unit.Resolved.FurnitureInstanceID, map[string]float64{}
		for _, line := range unit.Resolved.BOM.HardwareLines {
			totals[line.HardwareID] += line.Quantity
		}
		// The gola and the technical profiles are frozen apart from the recipe.
		for _, line := range unit.HardwareProfileDemand {
			totals[line.HardwareID] += line.Quantity
		}
		itemID := items[id]
		if snapshot.Labels != nil {
			itemID = snapshot.Labels.Units[id].ProjectItemID
		}
		view.Units = append(view.Units, ReleaseHardwareUnit{FurnitureInstanceID: id, ProjectItemID: itemID, Lines: sortedHardware(totals)})
	}
	for _, line := range snapshot.Requirements {
		if line.Kind == string(domain.StockKindHerrajes) {
			view.Purchase = append(view.Purchase, ReleaseHardwareQuantity{HardwareID: line.MaterialID, Quantity: line.Quantity})
		}
	}
	return view
}

func sortedHardware(totals map[string]float64) []ReleaseHardwareQuantity {
	lines := make([]ReleaseHardwareQuantity, 0, len(totals))
	for id, quantity := range totals {
		lines = append(lines, ReleaseHardwareQuantity{HardwareID: id, Quantity: quantity})
	}
	sort.Slice(lines, func(i, j int) bool { return lines[i].HardwareID < lines[j].HardwareID })
	return lines
}
