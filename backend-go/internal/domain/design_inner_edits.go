package domain

import (
	"fmt"
	"math"
	"reflect"
	"strings"
)

// Contrato (#1863): lo que la persona editó DENTRO de un mueble — internos
// movibles y herrajes manuales — y nada más. Lo guarda la working copy, lo
// congela la revisión; lo no editado siempre sale de la definición.

const (
	maxDesignInnerEditEntries  = 1000
	maxDesignInnerEditIDLength = 200
	maxDesignInnerEditMm       = 100000.0
)

// DesignInnerEdits is the minimal edit set of one furniture. Components maps
// a componentDefinitionId to its COMPLETE occurrence set: a present empty list
// means the designer removed every occurrence. Occurrence order is authored
// order and is preserved.
type DesignInnerEdits struct {
	Components map[string][]DesignInnerOccurrence   `json:"components,omitempty"`
	Hardware   map[string]DesignInnerHardwareChange `json:"hardware,omitempty"`
}

// DesignInnerOccurrence is one occurrence of a movable internal. A nil
// PositionMm takes the definition's slot; a nil coordinate follows the
// definition on that axis (it was not edited).
type DesignInnerOccurrence struct {
	ComponentInstanceID string       `json:"component_instance_id"`
	PositionMm          *[3]*float64 `json:"position_mm,omitempty"`
}

// DesignInnerHardwareChange overrides one manual hardware placement.
type DesignInnerHardwareChange struct {
	CatalogHardwareID string      `json:"catalog_hardware_id,omitempty"`
	OffsetMm          *[2]float64 `json:"offset_mm,omitempty"`
}

// IsEmpty reports whether the furniture carries no inner edits. Nil-safe.
func (e *DesignInnerEdits) IsEmpty() bool {
	return e == nil || (len(e.Components) == 0 && len(e.Hardware) == 0)
}

// Validate rejects a malformed edit set as an invalid design command; nothing
// is repaired or dropped. Whether an edit is POSSIBLE for the definition is
// decided by the authoring resolve, not here.
func (e *DesignInnerEdits) Validate() error {
	if e.IsEmpty() {
		return nil
	}
	invalid := func(format string, args ...any) error {
		return fmt.Errorf("%w: inner_edits: %s", ErrInvalidDesignCommand, fmt.Sprintf(format, args...))
	}
	validID := func(id string) bool {
		return strings.TrimSpace(id) == id && id != "" && len(id) <= maxDesignInnerEditIDLength
	}
	validMm := func(value float64) bool {
		return !math.IsNaN(value) && math.Abs(value) <= maxDesignInnerEditMm
	}
	entries := len(e.Hardware)
	seen := map[string]bool{}
	for definitionID, occurrences := range e.Components {
		if !validID(definitionID) {
			return invalid("invalid component definition id %q", definitionID)
		}
		entries += len(occurrences) + 1
		for _, occurrence := range occurrences {
			if !validID(occurrence.ComponentInstanceID) {
				return invalid("invalid component_instance_id %q", occurrence.ComponentInstanceID)
			}
			if seen[occurrence.ComponentInstanceID] {
				return invalid("component_instance_id %q appears more than once", occurrence.ComponentInstanceID)
			}
			seen[occurrence.ComponentInstanceID] = true
			if occurrence.PositionMm == nil {
				continue
			}
			for _, coordinate := range occurrence.PositionMm {
				if coordinate != nil && !validMm(*coordinate) {
					return invalid("position_mm of %q is out of range", occurrence.ComponentInstanceID)
				}
			}
		}
	}
	for placementID, change := range e.Hardware {
		if !validID(placementID) {
			return invalid("invalid hardware placement id %q", placementID)
		}
		if change.CatalogHardwareID == "" && change.OffsetMm == nil {
			return invalid("hardware %q states no change", placementID)
		}
		if change.CatalogHardwareID != "" && !validID(change.CatalogHardwareID) {
			return invalid("invalid catalog_hardware_id of %q", placementID)
		}
		if change.OffsetMm != nil && (!validMm(change.OffsetMm[0]) || !validMm(change.OffsetMm[1])) {
			return invalid("offset_mm of %q is out of range", placementID)
		}
	}
	if entries > maxDesignInnerEditEntries {
		return invalid("more than %d entries", maxDesignInnerEditEntries)
	}
	return nil
}

// Clone returns an independent copy; an empty set is nil.
func (e *DesignInnerEdits) Clone() *DesignInnerEdits {
	if e.IsEmpty() {
		return nil
	}
	clone := &DesignInnerEdits{}
	if len(e.Components) > 0 {
		clone.Components = make(map[string][]DesignInnerOccurrence, len(e.Components))
		for id, occurrences := range e.Components {
			copies := make([]DesignInnerOccurrence, len(occurrences))
			for i, occurrence := range occurrences {
				copies[i] = DesignInnerOccurrence{ComponentInstanceID: occurrence.ComponentInstanceID}
				if occurrence.PositionMm == nil {
					continue
				}
				position := [3]*float64{}
				for axis, value := range occurrence.PositionMm {
					if value != nil {
						coordinate := *value
						position[axis] = &coordinate
					}
				}
				copies[i].PositionMm = &position
			}
			clone.Components[id] = copies
		}
	}
	if len(e.Hardware) > 0 {
		clone.Hardware = make(map[string]DesignInnerHardwareChange, len(e.Hardware))
		for id, change := range e.Hardware {
			if change.OffsetMm != nil {
				offset := *change.OffsetMm
				change.OffsetMm = &offset
			}
			clone.Hardware[id] = change
		}
	}
	return clone
}

// Equal compares two edit sets; nil and empty are the same.
func (e *DesignInnerEdits) Equal(other *DesignInnerEdits) bool {
	return reflect.DeepEqual(e.Clone(), other.Clone())
}

// DesignInnerEditsEffect is the sold part of an edit set, resolved against the
// definition: occurrences added (+) or removed (-) per component, and the
// hardware each placement was swapped to.
type DesignInnerEditsEffect struct {
	Parts    map[string]int
	Hardware map[string]string
}
