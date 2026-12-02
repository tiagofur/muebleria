package storage

// #1665 PS-2 (ADR-0011) — the inputs of a project's plan scene, read under
// the caller's RLS: the Proyectar plan (kitchen_layout), the physical units
// with their server-resolved boxes and, when a design revision is pinned, its
// exact items. The api layer projects them onto the generated PlanScene.

import (
	"context"
	"encoding/json"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/domain/engine"
)

// ErrPlanSceneProjectNotFound: the project does not exist or the caller's
// organization cannot see it (a cross-tenant read is indistinguishable).
var ErrPlanSceneProjectNotFound = errors.New("plan scene project not found")

// PlanSceneUnit is one physical furniture unit of the scene.
type PlanSceneUnit struct {
	FurnitureInstanceID string
	// QuoteLineID + InstanceIndex: the Proyectar placement key of a draft
	// unit (the line's current units ordered by link creation, the same
	// convention the design pricing uses).
	QuoteLineID    string
	InstanceIndex  int
	CommercialCode string
	Label          string
	FurnitureType  string
	WidthMm        int
	HeightMm       int
	DepthMm        int
	// Transform / RoomID: the pinned revision item's placement facts.
	Transform *domain.Transform3D
	RoomID    string
	// Fronts (#1671 PS-8): the unit's front leaves from the governed
	// definition-default resolve; FrontsUnresolved names why they could not
	// be resolved (then Fronts is nil and the plan warns — never a guess).
	Fronts           []engine.PlanFront
	FrontsUnresolved string
}

// planSceneUnitFronts resolves a unit's fronts with its exact dims, material
// choices and stored parameters.
func planSceneUnitFronts(unit *PlanSceneUnit, module *domain.Module, catalog *domain.Catalog, choices map[string]string, parameters map[string]any) {
	if module == nil {
		unit.FrontsUnresolved = "su definición no está en el catálogo"
		return
	}
	if unit.WidthMm <= 0 || unit.HeightMm <= 0 || unit.DepthMm <= 0 {
		return // unplaceable: the projection already warns
	}
	fronts, err := engine.ResolvePlanFronts(*module, *catalog, engine.LayoutDims{WidthMm: unit.WidthMm, HeightMm: unit.HeightMm, DepthMm: unit.DepthMm}, choices, parameters)
	if err != nil {
		unit.FrontsUnresolved = err.Error()
		return
	}
	unit.Fronts = fronts
}

// PlanSceneSource is everything the projection reads.
type PlanSceneSource struct {
	ProjectID string
	// DesignRevisionID is empty for a draft scene.
	DesignRevisionID string
	KitchenLayout    json.RawMessage
	// LayoutUpdatedAt is the project's last update — the newest moment the
	// stored Proyectar plan can date from (no per-plan timestamp exists).
	LayoutUpdatedAt     time.Time
	RevisionPublishedAt time.Time
	// RevisionRoomGeometry (#1669 PS-6): the walls SketchUp froze with the
	// pinned revision; nil = published without walls (Proyectar stays the room).
	RevisionRoomGeometry json.RawMessage
	Units                []PlanSceneUnit
	// SurveyUtilities (#1675 PS-12): the site survey's utility elements that
	// carry a wall placement (Proyectar or SketchUp wall), in survey order.
	SurveyUtilities []domain.SurveyElement
	// SurveyWallLengths (#1676 PS-13): field lengths of SketchUp walls from
	// survey spaces whose measures are approved or frozen for fabrication.
	SurveyWallLengths []PlanSurveyWallLength
}

// PlanSurveyWallLength is one reconcilable field measure with its intent.
type PlanSurveyWallLength struct {
	domain.SurveyWallLength
	Intent domain.MeasureIntent
}

func planSceneSurveyWallLengths(project *domain.Project) []PlanSurveyWallLength {
	if project.SiteSurvey == nil {
		return nil
	}
	out := []PlanSurveyWallLength{}
	for _, space := range project.SiteSurvey.Spaces {
		if space.Measures == nil ||
			(space.Intent != domain.MeasureIntentApproved && space.Intent != domain.MeasureIntentFabrication) {
			continue
		}
		for _, wl := range space.Measures.WallLengths {
			out = append(out, PlanSurveyWallLength{SurveyWallLength: wl, Intent: space.Intent})
		}
	}
	return out
}

func planSceneSurveyUtilities(project *domain.Project) []domain.SurveyElement {
	if project.SiteSurvey == nil {
		return nil
	}
	out := []domain.SurveyElement{}
	for _, space := range project.SiteSurvey.Spaces {
		for _, el := range space.Elements {
			if el.Kind == domain.SurveyElementUtility && el.Placement != nil {
				out = append(out, el)
			}
		}
	}
	return out
}

// GetPlanSceneSource loads a project's plan inputs. designRevisionID empty =
// the draft from the live Proyectar plan and quote lines; otherwise the
// exact revision, which must belong to the project (never latest, never a
// fallback): an unknown or foreign revision is domain.ErrDesignRevisionNotFound.
func (s *PostgresStore) GetPlanSceneSource(ctx context.Context, projectID, designRevisionID string) (*PlanSceneSource, error) {
	if !isValidUUID(projectID) {
		return nil, ErrPlanSceneProjectNotFound
	}
	project, err := s.GetProjectByID(ctx, projectID)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, ErrPlanSceneProjectNotFound
		}
		return nil, err
	}
	catalog, err := s.GetFullCatalog(ctx)
	if err != nil {
		return nil, err
	}
	modules := make(map[string]*domain.Module, len(catalog.Modules))
	for i := range catalog.Modules {
		modules[catalog.Modules[i].ID] = &catalog.Modules[i]
	}
	source := &PlanSceneSource{
		ProjectID:       project.ID,
		KitchenLayout:   project.KitchenLayout,
		LayoutUpdatedAt: project.UpdatedAt,
		SurveyUtilities: planSceneSurveyUtilities(project),
		// #1676 PS-13
		SurveyWallLengths: planSceneSurveyWallLengths(project),
	}
	if designRevisionID == "" {
		units, err := s.planSceneDraftUnits(ctx, project, modules, &catalog)
		if err != nil {
			return nil, err
		}
		source.Units = units
		return source, nil
	}

	if !isValidUUID(designRevisionID) {
		return nil, domain.ErrDesignRevisionNotFound
	}
	var designID string
	var roomGeometry json.RawMessage
	if err := s.db(ctx).QueryRow(ctx, `
		SELECT design_id::text, room_geometry FROM design_revisions WHERE id = $1 AND project_id = $2
	`, designRevisionID, project.ID).Scan(&designID, &roomGeometry); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, domain.ErrDesignRevisionNotFound
		}
		return nil, err
	}
	revision, err := s.GetDesignRevision(ctx, designID, designRevisionID)
	if err != nil {
		return nil, err
	}
	source.DesignRevisionID = revision.ID
	source.RevisionRoomGeometry = roomGeometry
	source.RevisionPublishedAt = revision.CreatedAt
	for _, item := range revision.Items {
		module := modules[item.FurnitureDefinitionID]
		unit := PlanSceneUnit{
			FurnitureInstanceID: item.FurnitureInstanceID,
			Transform:           item.Transform,
			RoomID:              item.RoomID,
		}
		if module != nil {
			unit.CommercialCode, unit.Label, unit.FurnitureType = module.Code, module.Name, module.FurnitureType
		}
		if dims := domain.CommercialDimsFromParameters(item.Parameters); dims != nil {
			unit.WidthMm, unit.HeightMm, unit.DepthMm = dims.WidthMm, dims.HeightMm, dims.DepthMm
		} else if w, h, d, ok := engine.PlanFootprintDims(module, &catalog, "", nil); ok {
			unit.WidthMm, unit.HeightMm, unit.DepthMm = w, h, d
		}
		planSceneUnitFronts(&unit, module, &catalog, item.MaterialChoices, item.Parameters)
		source.Units = append(source.Units, unit)
	}
	return source, nil
}

// planSceneDraftUnits maps every quote line's current physical units onto
// their Proyectar placement key (line + zero-based index in link order).
func (s *PostgresStore) planSceneDraftUnits(ctx context.Context, project *domain.Project, modules map[string]*domain.Module, catalog *domain.Catalog) ([]PlanSceneUnit, error) {
	rows, err := s.db(ctx).Query(ctx, `
		SELECT quote_line_id::text, furniture_instance_id::text
		FROM quote_line_furniture_instances
		WHERE project_id = $1 AND state = 'current'
		ORDER BY quote_line_id, created_at, furniture_instance_id
	`, project.ID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	unitsByLine := map[string][]string{}
	for rows.Next() {
		var lineID, instanceID string
		if err := rows.Scan(&lineID, &instanceID); err != nil {
			return nil, err
		}
		unitsByLine[lineID] = append(unitsByLine[lineID], instanceID)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	units := []PlanSceneUnit{}
	for _, item := range project.Items {
		module := modules[item.ModuleID]
		w, h, d, _ := engine.PlanFootprintDims(module, catalog, item.MeasurePresetID, item.CustomDims)
		instances := unitsByLine[item.ID]
		if len(instances) == 0 {
			continue
		}
		// One resolve per line: its units share definition, dims and choices.
		// A quote line stores no parameters: the definition defaults.
		lineFronts := PlanSceneUnit{WidthMm: w, HeightMm: h, DepthMm: d}
		planSceneUnitFronts(&lineFronts, module, catalog, item.OptionChoices, nil)
		for index, instanceID := range instances {
			unit := PlanSceneUnit{
				FurnitureInstanceID: instanceID, QuoteLineID: item.ID, InstanceIndex: index,
				WidthMm: w, HeightMm: h, DepthMm: d,
			}
			if module != nil {
				unit.CommercialCode, unit.Label, unit.FurnitureType = module.Code, module.Name, module.FurnitureType
			}
			unit.Fronts, unit.FrontsUnresolved = lineFronts.Fronts, lineFronts.FrontsUnresolved
			units = append(units, unit)
		}
	}
	return units, nil
}
