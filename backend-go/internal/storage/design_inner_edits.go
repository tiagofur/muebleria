package storage

import (
	"encoding/json"
	"fmt"

	"github.com/tiagofur/muebles-backend/internal/domain"
)

// Contrato (#1863): ida y vuelta de la columna inner_edits ('{}' = sin
// ediciones ⇔ nil) y la regla de conservación de la working copy.

// storedInnerEdits is what a working item carried before an update.
type storedInnerEdits struct {
	definitionID string
	edits        *domain.DesignInnerEdits
}

// effectiveInnerEdits decides what an updated item keeps. A writer that omits
// the edits (a web save) keeps the stored ones. They name parts of ONE
// definition, so a furniture that changes definition starts without them.
func effectiveInnerEdits(item UpdateDesignWorkingCopyItemCommand, stored storedInnerEdits) (*domain.DesignInnerEdits, error) {
	if item.InnerEdits == nil {
		if item.FurnitureDefinitionID != stored.definitionID {
			return nil, nil
		}
		return stored.edits, nil
	}
	if err := item.InnerEdits.Validate(); err != nil {
		return nil, fmt.Errorf("%w: item %s", err, item.FurnitureInstanceID)
	}
	return item.InnerEdits, nil
}

func encodeInnerEdits(edits *domain.DesignInnerEdits) ([]byte, error) {
	if edits.IsEmpty() {
		return []byte("{}"), nil
	}
	raw, err := json.Marshal(edits)
	if err != nil {
		return nil, fmt.Errorf("%w: inner_edits: %v", domain.ErrSerializationFailed, err)
	}
	return raw, nil
}

func decodeInnerEdits(raw []byte) (*domain.DesignInnerEdits, error) {
	if len(raw) == 0 {
		return nil, nil
	}
	var edits domain.DesignInnerEdits
	if err := json.Unmarshal(raw, &edits); err != nil {
		return nil, fmt.Errorf("%w: read back inner_edits: %v", domain.ErrSerializationFailed, err)
	}
	if edits.IsEmpty() {
		return nil, nil
	}
	return &edits, nil
}
