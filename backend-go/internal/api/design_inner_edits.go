package api

import (
	"fmt"

	openapi "github.com/tiagofur/muebles-backend/internal/api/openapi/generated"
	"github.com/tiagofur/muebles-backend/internal/domain"
)

// Contrato (#1863): traducción de inner_edits entre el DTO generado y el
// dominio. Lo usan la working copy, las revisiones y el snapshot #977.

// designInnerEditsFromDTO maps nil to nil (the writer omitted the edits) and
// rejects a malformed set; a wrong coordinate count is never padded.
func designInnerEditsFromDTO(dto *openapi.DesignInnerEdits) (*domain.DesignInnerEdits, error) {
	if dto == nil {
		return nil, nil
	}
	edits := &domain.DesignInnerEdits{
		Components: make(map[string][]domain.DesignInnerOccurrence, len(dto.Components)),
		Hardware:   make(map[string]domain.DesignInnerHardwareChange, len(dto.Hardware)),
	}
	for definitionID, occurrences := range dto.Components {
		mapped := make([]domain.DesignInnerOccurrence, 0, len(occurrences))
		for _, occurrence := range occurrences {
			entry := domain.DesignInnerOccurrence{ComponentInstanceID: occurrence.ComponentInstanceID}
			if occurrence.PositionMm != nil {
				if len(occurrence.PositionMm) != 3 {
					return nil, fmt.Errorf("%w: inner_edits: position_mm necesita tres valores", domain.ErrInvalidDesignCommand)
				}
				entry.PositionMm = &[3]*float64{occurrence.PositionMm[0], occurrence.PositionMm[1], occurrence.PositionMm[2]}
			}
			mapped = append(mapped, entry)
		}
		edits.Components[definitionID] = mapped
	}
	for placementID, change := range dto.Hardware {
		entry := domain.DesignInnerHardwareChange{}
		if change.CatalogHardwareID != nil {
			entry.CatalogHardwareID = *change.CatalogHardwareID
		}
		if change.OffsetMm != nil {
			if len(change.OffsetMm) != 2 {
				return nil, fmt.Errorf("%w: inner_edits: offset_mm necesita dos valores", domain.ErrInvalidDesignCommand)
			}
			entry.OffsetMm = &[2]float64{change.OffsetMm[0], change.OffsetMm[1]}
		}
		edits.Hardware[placementID] = entry
	}
	if err := edits.Validate(); err != nil {
		return nil, err
	}
	return edits, nil
}

// toDesignInnerEditsDTO returns nil when the furniture carries no edits.
func toDesignInnerEditsDTO(edits *domain.DesignInnerEdits) *openapi.DesignInnerEdits {
	if edits.IsEmpty() {
		return nil
	}
	dto := &openapi.DesignInnerEdits{
		Components: make(map[string][]openapi.DesignInnerOccurrence, len(edits.Components)),
		Hardware:   make(map[string]openapi.DesignInnerHardwareChange, len(edits.Hardware)),
	}
	for definitionID, occurrences := range edits.Components {
		mapped := make([]openapi.DesignInnerOccurrence, 0, len(occurrences))
		for _, occurrence := range occurrences {
			entry := openapi.DesignInnerOccurrence{ComponentInstanceID: occurrence.ComponentInstanceID}
			if occurrence.PositionMm != nil {
				entry.PositionMm = append([]*float64{}, occurrence.PositionMm[:]...)
			}
			mapped = append(mapped, entry)
		}
		dto.Components[definitionID] = mapped
	}
	for placementID, change := range edits.Hardware {
		entry := openapi.DesignInnerHardwareChange{}
		if change.CatalogHardwareID != "" {
			hardwareID := change.CatalogHardwareID
			entry.CatalogHardwareID = &hardwareID
		}
		if change.OffsetMm != nil {
			entry.OffsetMm = append([]float64{}, change.OffsetMm[:]...)
		}
		dto.Hardware[placementID] = entry
	}
	return dto
}
