package storage

import (
	"context"

	"github.com/tiagofur/muebles-backend/internal/domain"
)

// MarkDesignDimsAuthoritative (#1811) sets DimsAuthoritative on the quote
// lines whose every current physical unit was born in the design
// (origin=design), that carry no measure preset and whose custom dims are
// complete. Those lines are what the design-first Q1 creates: their exact
// placed dimensions are the pricing truth it froze (#974/#1311), so the live
// estimate must price them the same way instead of demanding a preset the
// line never had. Lines created or edited in the web (origin quote, or with a
// preset) keep the preset gate. Every line also receives the typed parameters
// (#1884) and inner edits (#1863) it was quoted with. Tenant-scoped through the RLS transaction.
func (s *PostgresStore) MarkDesignDimsAuthoritative(ctx context.Context, project *domain.Project) error {
	if project == nil || len(project.Items) == 0 {
		return nil
	}
	if err := s.attachQuotedParameters(ctx, project); err != nil {
		return err
	}
	rows, err := s.db(ctx).Query(ctx, `
		SELECT pi.id::text
		FROM project_items pi
		JOIN quote_line_furniture_instances q
		  ON q.quote_line_id = pi.id AND q.project_id = pi.project_id AND q.state = 'current'
		JOIN furniture_instances fi
		  ON fi.id = q.furniture_instance_id AND fi.project_id = pi.project_id
		WHERE pi.project_id = $1 AND pi.measure_preset_id IS NULL
		GROUP BY pi.id
		HAVING bool_and(fi.origin = $2)
	`, project.ID, string(domain.FurnitureInstanceOriginDesign))
	if err != nil {
		return err
	}
	defer rows.Close()
	designLines := map[string]bool{}
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return err
		}
		designLines[id] = true
	}
	if err := rows.Err(); err != nil {
		return err
	}
	rows.Close()
	if len(designLines) == 0 {
		return nil
	}
	for i := range project.Items {
		item := &project.Items[i]
		dims := item.CustomDims
		if designLines[item.ID] && dims != nil && dims.WidthMm > 0 && dims.HeightMm > 0 && dims.DepthMm > 0 {
			item.DimsAuthoritative = true
		}
	}
	return s.attachQuotedInnerEdits(ctx, project)
}
