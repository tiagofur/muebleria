package api

// Project grip API (#1532, ADR-0009 Amendment 1 A2.3/A5/A7): read and change
// the project's grip style, set/clear one or several furniture overrides in
// one operation, and the explicit «Actualizar a los valores actuales del
// taller». Every write takes the project's grip_version with If-Match and is
// audited in the same transaction. The GET also reports the A3 layout per
// furniture (the per-front measures the owner asked for): the stack rows the
// engine resolved plus the applied discounts of the frozen copy.

import (
	"errors"
	"math"
	"net/http"
	"regexp"
	"strings"

	openapi "github.com/tiagofur/muebles-backend/internal/api/openapi/generated"
	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/domain/engine"
	"github.com/tiagofur/muebles-backend/internal/storage"
)

// projectGripPayload is the grip state the GET and PUT return.
type projectGripPayload struct {
	ProjectID   string  `json:"projectId"`
	GripStyleID *string `json:"gripStyleId"`
	// #1784: the upper-zone (wall cabinets) style.
	UpperGripStyleID *string                      `json:"upperGripStyleId"`
	Snapshot         *domain.GripSnapshot         `json:"snapshot,omitempty"`
	GripVersion      int64                        `json:"gripVersion"`
	Overrides        []projectGripOverridePayload `json:"overrides"`
	Report           *projectGripReportPayload    `json:"report,omitempty"`
}

type projectGripOverridePayload struct {
	FurnitureInstanceID string               `json:"furnitureInstanceId"`
	Snapshot            *domain.GripSnapshot `json:"snapshot,omitempty"`
}

type projectGripReportPayload struct {
	Items []projectGripReportItem `json:"items"`
	// #1723: furniture without door or drawer fronts takes no grip, so no
	// surface offers it one. They carry no item.
	NotApplicableFurnitureInstanceIDs []string `json:"notApplicableFurnitureInstanceIds,omitempty"`
	// #1784: furniture with fronts but no grip yet. The type still decides
	// which zone's styles its exception may offer.
	WithoutGrip []projectGripReportFurniture `json:"withoutGrip,omitempty"`
}

type projectGripReportFurniture struct {
	FurnitureInstanceID string `json:"furnitureInstanceId"`
	FurnitureType       string `json:"furnitureType"`
}

type projectGripReportItem struct {
	FurnitureInstanceID string                       `json:"furnitureInstanceId"`
	FurnitureType       string                       `json:"furnitureType"`
	Source              string                       `json:"source"` // project | override
	RecipeMode          string                       `json:"recipeMode"`
	Applied             *engine.OpeningEdgeGrips     `json:"applied,omitempty"`
	Layout              *projectGripReportItemLayout `json:"layout,omitempty"`
}

type projectGripReportItemLayout struct {
	State        string                               `json:"state"` // resolved | blocked | unknown_dims
	Reason       string                               `json:"reason,omitempty"`
	TopEdgeMm    *float64                             `json:"topEdgeMm,omitempty"`
	BottomEdgeMm *float64                             `json:"bottomEdgeMm,omitempty"`
	Rows         []engine.OpeningEdgeStackResolvedRow `json:"rows,omitempty"`
	RemainderRow string                               `json:"remainderRowId,omitempty"`
	// #1706: the stack's resolved distribution — whether the top profile
	// mounts and which boundary carries the between profile (index r = the
	// edge below row r, top → bottom). Additive: lets the grip card show
	// the real distribution without recomputing it.
	TopGrip        *bool  `json:"topGrip,omitempty"`
	BetweenGripped []bool `json:"betweenGripped,omitempty"`
}

func gripStringPtr(value string) *string {
	if value == "" {
		return nil
	}
	return &value
}

// HandleProjectGrip serves GET and PUT /api/projects/{projectId}/grip.
func (s *Server) HandleProjectGrip(w http.ResponseWriter, r *http.Request) {
	claims := claimsFromRequest(r)
	if claims == nil {
		respondWithError(w, http.StatusUnauthorized, "invalid token")
		return
	}
	roles := actorRoles(claims)
	projectID := r.PathValue("projectId")
	if !isValidUUID(projectID) {
		respondWithAPIError(w, http.StatusBadRequest, openapi.ApiErrorCodeBadRequest, "projectId inválido", nil)
		return
	}

	switch r.Method {
	case http.MethodGet:
		if !requirePermission(w, domain.AnyRole(roles, domain.RoleCanAccessProjects), "no tienes permiso para ver el agarre del proyecto") {
			return
		}
		grip, err := s.Store.GetProjectGrip(r.Context(), projectID)
		if err != nil {
			if errors.Is(err, storage.ErrProjectGripNotFound) {
				respondWithAPIError(w, http.StatusNotFound, openapi.ApiErrorCodeNotFound, "el proyecto no existe", nil)
				return
			}
			respondWithInternalError(w, err, "get project grip")
			return
		}
		payload := projectGripPayloadFromStorage(grip)
		payload.Report = s.projectGripReport(r, projectID, grip)
		respondWithJSON(w, http.StatusOK, payload)

	case http.MethodPut:
		if !requirePermission(w, domain.AnyRole(roles, domain.RoleCanMutateProjects), "no tienes permiso para cambiar el agarre del proyecto") {
			return
		}
		expectedVersion, ok := RequireIfMatch(w, r)
		if !ok {
			return
		}
		var body struct {
			GripStyleID string `json:"gripStyleId"`
		}
		if !decodeJSONBody(w, r, &body) {
			return
		}
		styleID := strings.TrimSpace(body.GripStyleID)
		if styleID == "" || !isValidUUID(styleID) {
			respondWithAPIError(w, http.StatusBadRequest, openapi.ApiErrorCodeBadRequest, "gripStyleId inválido", nil)
			return
		}
		grip, err := s.Store.SetProjectGrip(r.Context(), projectID, styleID, expectedVersion, storage.ProjectGripWriteMeta{
			RequestID: RequestIDFromContext(r.Context()), IP: clientIP(r),
		})
		if err != nil {
			s.respondProjectGripError(w, err, "set project grip")
			return
		}
		w.Header().Set("ETag", FormatVersionETag(grip.Version))
		respondWithJSON(w, http.StatusOK, projectGripPayloadFromStorage(grip))

	default:
		respondWithError(w, http.StatusMethodNotAllowed, "method not allowed")
	}
}

// HandleProjectFurnitureGrip serves PUT /api/projects/{projectId}/grip/furniture:
// set or clear one or several furniture overrides in ONE operation.
func (s *Server) HandleProjectFurnitureGrip(w http.ResponseWriter, r *http.Request) {
	claims := claimsFromRequest(r)
	if claims == nil {
		respondWithError(w, http.StatusUnauthorized, "invalid token")
		return
	}
	roles := actorRoles(claims)
	projectID := r.PathValue("projectId")
	if !isValidUUID(projectID) {
		respondWithAPIError(w, http.StatusBadRequest, openapi.ApiErrorCodeBadRequest, "projectId inválido", nil)
		return
	}
	if r.Method != http.MethodPut {
		respondWithError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	if !requirePermission(w, domain.AnyRole(roles, domain.RoleCanMutateProjects), "no tienes permiso para cambiar la excepción de agarre de los muebles") {
		return
	}
	expectedVersion, ok := RequireIfMatch(w, r)
	if !ok {
		return
	}
	var body struct {
		Overrides []struct {
			FurnitureInstanceID string  `json:"furnitureInstanceId"`
			GripStyleID         *string `json:"gripStyleId"`
			// #1585: the furniture's own rebase, whole mm > 0.
			OverhangMm *float64 `json:"overhangMm"`
		} `json:"overrides"`
	}
	if !decodeJSONBody(w, r, &body) {
		return
	}
	if len(body.Overrides) == 0 {
		respondWithAPIError(w, http.StatusBadRequest, openapi.ApiErrorCodeBadRequest, "overrides es obligatorio y no puede estar vacío", nil)
		return
	}
	commands := make([]storage.FurnitureGripOverrideCommand, 0, len(body.Overrides))
	for _, entry := range body.Overrides {
		instanceID := strings.TrimSpace(entry.FurnitureInstanceID)
		if instanceID == "" || !isValidUUID(instanceID) {
			respondWithAPIError(w, http.StatusBadRequest, openapi.ApiErrorCodeBadRequest, "furnitureInstanceId inválido en una de las entradas", nil)
			return
		}
		command := storage.FurnitureGripOverrideCommand{FurnitureInstanceID: instanceID}
		if entry.GripStyleID != nil {
			styleID := strings.TrimSpace(*entry.GripStyleID)
			if styleID != "" && !isValidUUID(styleID) {
				respondWithAPIError(w, http.StatusBadRequest, openapi.ApiErrorCodeBadRequest, "gripStyleId inválido en una de las entradas", nil)
				return
			}
			if styleID != "" {
				command.StyleID = &styleID
			}
		}
		if entry.OverhangMm != nil {
			// Shape check up front (422, never a half-applied batch); the
			// «does this furniture use a rebase» check needs the snapshot and
			// runs in the store, in the same transaction.
			if *entry.OverhangMm <= 0 || *entry.OverhangMm != math.Trunc(*entry.OverhangMm) {
				respondWithAPIError(w, http.StatusUnprocessableEntity, openapi.ApiErrorCodeConflict,
					"el rebase propio necesita milímetros enteros mayores a 0", map[string]any{"reason": "GRIP_OVERHANG_INVALID"})
				return
			}
			value := *entry.OverhangMm
			command.OverhangMm = &value
		}
		commands = append(commands, command)
	}
	if err := s.Store.SetFurnitureGripOverrides(r.Context(), projectID, commands, expectedVersion, storage.ProjectGripWriteMeta{
		RequestID: RequestIDFromContext(r.Context()), IP: clientIP(r),
	}); err != nil {
		s.respondProjectGripError(w, err, "set furniture grip overrides")
		return
	}
	grip, err := s.Store.GetProjectGrip(r.Context(), projectID)
	if err != nil {
		respondWithInternalError(w, err, "get project grip after overrides")
		return
	}
	w.Header().Set("ETag", FormatVersionETag(grip.Version))
	respondWithJSON(w, http.StatusOK, projectGripPayloadFromStorage(grip))
}

// HandleProjectGripRefresh serves POST /api/projects/{projectId}/grip:refresh —
// the explicit «Actualizar a los valores actuales del taller» (A7): never
// automatic, always audited.
func (s *Server) HandleProjectGripRefresh(w http.ResponseWriter, r *http.Request) {
	claims := claimsFromRequest(r)
	if claims == nil {
		respondWithError(w, http.StatusUnauthorized, "invalid token")
		return
	}
	roles := actorRoles(claims)
	projectID := r.PathValue("projectId")
	if !isValidUUID(projectID) {
		respondWithAPIError(w, http.StatusBadRequest, openapi.ApiErrorCodeBadRequest, "projectId inválido", nil)
		return
	}
	if r.Method != http.MethodPost {
		respondWithError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	if !requirePermission(w, domain.AnyRole(roles, domain.RoleCanMutateProjects), "no tienes permiso para actualizar el agarre del proyecto") {
		return
	}
	expectedVersion, ok := RequireIfMatch(w, r)
	if !ok {
		return
	}
	var body struct {
		IncludeOverrides bool `json:"includeOverrides"`
	}
	if !decodeJSONBody(w, r, &body) {
		return
	}
	if err := s.Store.RefreshProjectGrip(r.Context(), projectID, body.IncludeOverrides, expectedVersion, storage.ProjectGripWriteMeta{
		RequestID: RequestIDFromContext(r.Context()), IP: clientIP(r),
	}); err != nil {
		s.respondProjectGripError(w, err, "refresh project grip")
		return
	}
	grip, err := s.Store.GetProjectGrip(r.Context(), projectID)
	if err != nil {
		respondWithInternalError(w, err, "get project grip after refresh")
		return
	}
	w.Header().Set("ETag", FormatVersionETag(grip.Version))
	respondWithJSON(w, http.StatusOK, projectGripPayloadFromStorage(grip))
}

// respondProjectGripError maps the grip storage errors onto the API surface.
func (s *Server) respondProjectGripError(w http.ResponseWriter, err error, op string) {
	var invalid *domain.GripSnapshotValidationError
	if errors.As(err, &invalid) {
		// #1535: the workshop-facing map in the plugin keys on the code —
		// the same `reason` detail the design-opening facade sends.
		respondWithAPIError(w, http.StatusUnprocessableEntity, openapi.ApiErrorCodeConflict,
			invalid.Message, map[string]any{"reason": invalid.Code})
		return
	}
	if errors.Is(err, storage.ErrVersionConflict) {
		respondWithAPIError(w, http.StatusPreconditionFailed, openapi.ApiErrorCodeVersionConflict,
			"la versión del agarre del proyecto cambió; vuelve a leerla y reintenta con el If-Match vigente", nil)
		return
	}
	if errors.Is(err, storage.ErrProjectGripNotFound) {
		respondWithAPIError(w, http.StatusNotFound, openapi.ApiErrorCodeNotFound, "el proyecto no existe", nil)
		return
	}
	respondWithInternalError(w, err, op)
}

func projectGripPayloadFromStorage(grip *storage.ProjectGrip) projectGripPayload {
	payload := projectGripPayload{
		ProjectID:        grip.ProjectID,
		GripStyleID:      gripStringPtr(grip.StyleID),
		UpperGripStyleID: gripStringPtr(grip.UpperStyleID),
		Snapshot:         grip.Snapshot,
		GripVersion:      grip.Version,
		Overrides:        make([]projectGripOverridePayload, 0, len(grip.Overrides)),
	}
	for _, override := range grip.Overrides {
		payload.Overrides = append(payload.Overrides, projectGripOverridePayload{
			FurnitureInstanceID: override.FurnitureInstanceID,
			Snapshot:            override.Snapshot,
		})
	}
	return payload
}

// projectGripReport resolves the A3 stack of every furniture with known
// dimensions: the per-front measures (rows) plus the applied discounts of
// the effective frozen recipe. A furniture without dimensions or a recipe
// the engine cannot resolve reports its honest state — the report never
// fails the whole GET.
func (s *Server) projectGripReport(r *http.Request, projectID string, grip *storage.ProjectGrip) *projectGripReportPayload {
	summaries, err := s.Store.ListFurnitureInstanceSummariesByProject(r.Context(), projectID, false)
	if err != nil {
		return nil
	}
	catalog, err := s.Store.GetFullCatalog(r.Context())
	if err != nil {
		return nil
	}
	// #1680: the design-lineage statements compose the choices of a furniture
	// the commercial truth does not cover yet (no quote line, no frozen
	// snapshot). A read error degrades to the pre-#1680 behavior — those
	// units keep reporting their honest blocked state, never a guessed map.
	lineage, levelChoices, lineageErr := s.Store.ProjectGripLineageChoices(r.Context(), projectID)
	if lineageErr != nil {
		lineage, levelChoices = nil, nil
	}
	report := &projectGripReportPayload{Items: make([]projectGripReportItem, 0, len(summaries))}
	for _, summary := range summaries {
		instance := summary.Instance
		if !gripAppliesToSummary(catalog, summary, lineage[instance.ID], levelChoices) {
			report.NotApplicableFurnitureInstanceIDs = append(report.NotApplicableFurnitureInstanceIDs, instance.ID)
			continue
		}
		snapshot := domain.EffectiveGripSnapshot(grip.OverrideFor(instance.ID), grip.Snapshot)
		ftype := "inferior"
		if module := catalogModuleByID(catalog, instance.FurnitureDefinitionID); module != nil && module.FurnitureType != "" {
			ftype = module.FurnitureType
		}
		if snapshot == nil {
			report.WithoutGrip = append(report.WithoutGrip, projectGripReportFurniture{FurnitureInstanceID: instance.ID, FurnitureType: ftype})
			continue
		}
		if err := domain.ValidateGripSnapshotShape(snapshot); err != nil {
			continue
		}
		recipe, recipeErr := snapshot.GripRecipeFor(ftype)
		if recipeErr != nil || recipe == nil {
			continue
		}
		item := projectGripReportItem{
			FurnitureInstanceID: instance.ID,
			FurnitureType:       ftype,
			RecipeMode:          recipe.Mode,
		}
		if grip.OverrideFor(instance.ID) != nil {
			item.Source = "override"
		} else {
			item.Source = "project"
		}
		grips, gripsErr := engine.ProjectGripEdgeGrips(recipe)
		if gripsErr != nil {
			item.Layout = &projectGripReportItemLayout{State: "blocked", Reason: gripsErr.Message}
			report.Items = append(report.Items, item)
			continue
		}
		if grips.TopDiscountMm != nil || grips.BetweenDiscountMm != nil || grips.BottomOverhangMm != nil || grips.BottomGola {
			item.Applied = &grips
		}
		if summary.DisplayDims == nil {
			item.Layout = &projectGripReportItemLayout{State: "unknown_dims"}
			report.Items = append(report.Items, item)
			continue
		}
		module := catalogModuleByID(catalog, instance.FurnitureDefinitionID)
		if module == nil {
			item.Layout = &projectGripReportItemLayout{State: "unknown_dims"}
			report.Items = append(report.Items, item)
			continue
		}
		// #1680: the frozen/live quote truth wins untouched (#821); only a
		// furniture the commercial truth does not cover composes its choices
		// from the design lineage — the same statements the render and a new
		// quote would resolve with, never an invented role.
		choices := summary.DisplayMaterialChoices
		if choices == nil {
			choices = composeGripLineageChoices(*module, catalog, lineage[instance.ID], levelChoices)
		}
		resolution, stackErr := engine.OpeningFrontStackReport(*module, catalog, engine.LayoutDims{
			WidthMm: summary.DisplayDims.WidthMm, HeightMm: summary.DisplayDims.HeightMm, DepthMm: summary.DisplayDims.DepthMm,
		}, choices, grips)
		layout := &projectGripReportItemLayout{}
		if stackErr != nil {
			layout.State = "blocked"
			layout.Reason = workshopBlockedReason(stackErr.Error())
		} else if resolution == nil {
			item.Applied = nil
			layout.State = "resolved"
			layout.Rows = []engine.OpeningEdgeStackResolvedRow{}
		} else {
			layout.State = "resolved"
			topEdge := resolution.TopEdgeMm
			bottomEdge := resolution.BottomEdgeMm
			layout.TopEdgeMm = &topEdge
			layout.BottomEdgeMm = &bottomEdge
			layout.Rows = resolution.Rows
			layout.RemainderRow = resolution.RemainderRow
			if !grips.BottomGola {
				// The distribution is the base cabinets' gola: a wall cabinet
				// mounts its only profile on the floor.
				placement := engine.OpeningGripPlacementFor(len(resolution.Rows))
				layout.TopGrip = &placement.TopGrip
				if len(placement.BetweenGripped) > 0 {
					layout.BetweenGripped = placement.BetweenGripped
				}
			}
		}
		item.Layout = layout
		report.Items = append(report.Items, item)
	}
	return report
}

// gripAppliesToSummary is engine.OpeningGripApplies over one unit of the
// report (#1723). What cannot be read stays applicable: the card is only
// withheld when the server knows the furniture has no front.
func gripAppliesToSummary(catalog domain.Catalog, summary storage.FurnitureInstanceSummary, lineage storage.GripLineageChoices, levelChoices map[string]string) bool {
	module := catalogModuleByID(catalog, summary.Instance.FurnitureDefinitionID)
	if module == nil {
		return true
	}
	dims := engine.LayoutDims{WidthMm: module.WidthMm, HeightMm: module.HeightMm, DepthMm: module.DepthMm}
	if d := summary.DisplayDims; d != nil {
		dims = engine.LayoutDims{WidthMm: d.WidthMm, HeightMm: d.HeightMm, DepthMm: d.DepthMm}
	}
	choices := summary.DisplayMaterialChoices
	if choices == nil {
		choices = composeGripLineageChoices(*module, catalog, lineage, levelChoices)
	}
	applies, err := engine.OpeningGripApplies(*module, catalog, dims, choices, lineage.Parameters)
	return err != nil || applies
}

// catalogModuleByID finds one catalog module (nil = unknown).
func catalogModuleByID(catalog domain.Catalog, definitionID string) *domain.Module {
	if definitionID == "" {
		return nil
	}
	for i := range catalog.Modules {
		if catalog.Modules[i].ID == definitionID {
			return &catalog.Modules[i]
		}
	}
	return nil
}

// composeGripLineageChoices (#1680) builds the choice map of a furniture the
// commercial truth does not cover: working-item override ‖ design default ‖
// project-level choice ‖ definition fallback — the exact composition the
// render serves (override ‖ design default ‖ first curated option,
// design_composition.go) with the quote's project-level seed (F029) layered
// under the design defaults. Roles the definition does not consume carry no
// statement; the engine's fail-closed semantics stay untouched.
func composeGripLineageChoices(module domain.Module, catalog domain.Catalog, lineage storage.GripLineageChoices, levelChoices map[string]string) map[string]string {
	roleSpecs := definitionRoleSpecs(
		buildMaterialRoles(module, catalog),
		buildHardwareRoles(module, catalog),
		buildAgregadoRoles(module, catalog),
	)
	mergedDefaults := make(map[string]string, len(levelChoices))
	for code, choiceID := range levelChoices {
		mergedDefaults[code] = choiceID
	}
	if lineage.Defaults.MaterialChoices != nil {
		// A design default is more specific than the project-level seed: it
		// wins for the roles it declares.
		for code, choiceID := range lineage.Defaults.MaterialChoices {
			mergedDefaults[code] = choiceID
		}
	}
	defaults := domain.DesignAuthoringDefaults{}.Normalize()
	defaults.MaterialChoices = mergedDefaults
	overrides := lineage.Overrides
	if overrides == nil {
		overrides = map[string]string{}
	}
	return domain.ComposeEffectiveDefinitionMaterials(module.ID, roleSpecs, defaults, overrides).MaterialChoices
}

// placementDetailRe matches the engine's host-id detail of a role-placement
// failure («(placement en <instance-id>)») — a wire identity the workshop
// copy never shows.
var placementDetailRe = regexp.MustCompile(`\s*\(placement en [^)]*\)`)

// workshopBlockedReason (#1680) strips engine internals from a blocked stack
// reason: the workshop copy names the missing group, never the placement's
// wire id. The engine's own error keeps the full detail for logs and admin
// surfaces — only the report's user-facing sentence is sanitized.
func workshopBlockedReason(raw string) string {
	return placementDetailRe.ReplaceAllString(raw, "")
}
