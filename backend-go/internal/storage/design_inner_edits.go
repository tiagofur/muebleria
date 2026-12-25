package storage

import (
	"context"
	"encoding/json"
	"fmt"

	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/domain/engine"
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

// frozenInnerEdits reads the edits each unit of a quote was priced with.
func frozenInnerEdits(snapshot *domain.QuoteCommercialSnapshot) map[string]*domain.DesignInnerEdits {
	edits := map[string]*domain.DesignInnerEdits{}
	for _, unit := range snapshot.Units {
		if unit.PricingContext != nil && !unit.PricingContext.InnerEdits.IsEmpty() {
			edits[unit.FurnitureInstanceID] = unit.PricingContext.InnerEdits
		}
	}
	return edits
}

// resolveInnerEditEffects resolves what the edits change of what is sold, on
// both sides and against the same catalog, only for the units whose edits
// differ. An effect that cannot be resolved stays absent: the comparison
// treats it as a commercial difference and the preflight names its cause.
func (s *PostgresStore) resolveInnerEditEffects(ctx context.Context, quoted []domain.CommercialItemSnapshot, designed []domain.DesignRevisionItem) (map[string]*domain.DesignInnerEditsEffect, error) {
	quotedByUnit := make(map[string]int, len(quoted))
	for i := range quoted {
		quotedByUnit[quoted[i].FurnitureInstanceID] = i
	}
	effects := map[string]*domain.DesignInnerEditsEffect{}
	var catalog *domain.Catalog
	for _, item := range designed {
		i, sold := quotedByUnit[item.FurnitureInstanceID]
		if !sold || item.InnerEdits.Equal(quoted[i].InnerEdits) {
			continue
		}
		if catalog == nil {
			loaded, err := s.GetFullCatalog(ctx)
			if err != nil {
				return nil, err
			}
			catalog = &loaded
		}
		if effect, err := engine.InnerEditsEffect(item, *catalog); err == nil {
			effects[item.FurnitureInstanceID] = effect
		}
		if effect, err := engine.InnerEditsEffect(domain.DesignRevisionItem{
			FurnitureInstanceID: quoted[i].FurnitureInstanceID, FurnitureDefinitionID: quoted[i].FurnitureDefinitionID,
			Parameters: quoted[i].Parameters, MaterialChoices: quoted[i].MaterialChoices, InnerEdits: quoted[i].InnerEdits,
		}, *catalog); err == nil {
			quoted[i].InnerEffect = effect
		}
	}
	return effects, nil
}

// attachQuotedInnerEdits gives the project's live quote lines the edits their
// latest quote revision priced, so the live estimate of a designed line keeps
// matching the quote it came from.
func (s *PostgresStore) attachQuotedInnerEdits(ctx context.Context, project *domain.Project) error {
	rows, err := s.db(ctx).Query(ctx, `
		SELECT unit->>'quoteLineId', unit->'pricingContext'->'innerEdits'
		FROM (
			SELECT commercial_snapshot FROM quote_revisions
			WHERE project_id = $1 ORDER BY revision_number DESC LIMIT 1
		) latest
		CROSS JOIN LATERAL jsonb_array_elements(latest.commercial_snapshot->'units') unit
		WHERE unit->'pricingContext' ? 'innerEdits'
	`, project.ID)
	if err != nil {
		return err
	}
	defer rows.Close()
	editsByLine := map[string]*domain.DesignInnerEdits{}
	for rows.Next() {
		var lineID string
		var raw []byte
		if err := rows.Scan(&lineID, &raw); err != nil {
			return err
		}
		edits, err := decodeInnerEdits(raw)
		if err != nil {
			return err
		}
		editsByLine[lineID] = edits
	}
	if err := rows.Err(); err != nil {
		return err
	}
	for i := range project.Items {
		if project.Items[i].DimsAuthoritative {
			project.Items[i].InnerEdits = editsByLine[project.Items[i].ID]
		}
	}
	return nil
}
