package api

import (
	"errors"
	"net/http"
	"strings"
	"time"

	openapi "github.com/tiagofur/muebles-backend/internal/api/openapi/generated"
	"github.com/tiagofur/muebles-backend/internal/auth"
	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/storage"
)

// #387 / DT-3: Design aggregate and immutable DesignRevision snapshots API (ADR-0003).

func toDesignDTO(d domain.Design) openapi.Design {
	dto := openapi.Design{
		ID:        d.ID,
		ProjectID: d.ProjectID,
		Name:      d.Name,
		Status:    openapi.DesignStatus(d.Status),
		CreatedAt: d.CreatedAt.UTC().Format(time.RFC3339Nano),
		UpdatedAt: d.UpdatedAt.UTC().Format(time.RFC3339Nano),
	}
	if d.SourceQuoteRevisionID != "" {
		dto.SourceQuoteRevisionID = &d.SourceQuoteRevisionID
	}
	if d.CreatedBy != "" {
		dto.CreatedBy = &d.CreatedBy
	}
	return dto
}

func toDesignRevisionItemDTO(item domain.DesignRevisionItem) openapi.DesignRevisionItem {
	dto := openapi.DesignRevisionItem{
		ID:                  item.ID,
		DesignRevisionID:    item.DesignRevisionID,
		FurnitureInstanceID: item.FurnitureInstanceID,
		Parameters:          item.Parameters,
		MaterialChoices:     item.MaterialChoices,
		CreatedAt:           item.CreatedAt.UTC().Format(time.RFC3339Nano),
		DescriptorState:     openapi.DesignRevisionDescriptorState(domain.DesignRevisionDescriptorStateFor(item.PresentationSnapshot)),
	}
	if item.MaterialChoiceModes != nil {
		modes := toDesignMaterialChoiceModesDTO(item.MaterialChoiceModes)
		dto.MaterialChoiceModes = &modes
	}
	if item.PresentationSnapshot != nil {
		dto.PresentationSnapshot = toDesignRevisionPresentationDTO(*item.PresentationSnapshot)
	}
	if item.Parameters == nil {
		dto.Parameters = map[string]any{}
	}
	if item.MaterialChoices == nil {
		dto.MaterialChoices = map[string]string{}
	}
	if item.FurnitureDefinitionID != "" {
		dto.FurnitureDefinitionID = &item.FurnitureDefinitionID
	}
	if item.DefinitionVersion != nil {
		v := int64(*item.DefinitionVersion)
		dto.DefinitionVersion = &v
	}
	if item.Transform != nil {
		dto.Transform = &openapi.Transform3D{
			TranslationMm: item.Transform.TranslationMm[:],
			RotationDeg:   item.Transform.RotationDeg[:],
		}
	}
	if item.RoomID != "" {
		dto.RoomID = &item.RoomID
	}
	dto.InnerEdits = toDesignInnerEditsDTO(item.InnerEdits)
	if len(item.GripRunBreaks) > 0 {
		dto.GripRunBreaks = append([]string(nil), item.GripRunBreaks...)
	}
	if item.TechnicalClientLocator != nil {
		dto.TechnicalClientLocator = &openapi.TechnicalClientLocator{
			Kind:  item.TechnicalClientLocator.Kind,
			Value: item.TechnicalClientLocator.Value,
		}
	}
	return dto
}

func toDesignRevisionDTO(rev domain.DesignRevision) openapi.DesignRevision {
	dto := openapi.DesignRevision{
		ID:             rev.ID,
		DesignID:       rev.DesignID,
		RevisionNumber: int64(rev.RevisionNumber),
		SourceType:     openapi.DesignRevisionSourceType(rev.SourceType),
		Status:         openapi.DesignRevisionStatus(rev.Status),
		CreatedAt:      rev.CreatedAt.UTC().Format(time.RFC3339Nano),
		Items:          make([]openapi.DesignRevisionItem, 0, len(rev.Items)),
	}
	if rev.ParentRevisionID != "" {
		dto.ParentRevisionID = &rev.ParentRevisionID
	}
	if rev.CreatedBy != "" {
		dto.CreatedBy = &rev.CreatedBy
	}
	if rev.CreatedByDisplayName != "" {
		dto.CreatedByDisplayName = &rev.CreatedByDisplayName
	}
	// #395: approval metadata (absent while the revision is only published).
	if rev.ApprovedBy != "" {
		dto.ApprovedBy = &rev.ApprovedBy
	}
	if rev.ApprovedByDisplayName != "" {
		dto.ApprovedByDisplayName = &rev.ApprovedByDisplayName
	}
	if rev.ApprovedAt != nil {
		approvedAt := rev.ApprovedAt.UTC().Format(time.RFC3339Nano)
		dto.ApprovedAt = &approvedAt
	}
	for _, item := range rev.Items {
		dto.Items = append(dto.Items, toDesignRevisionItemDTO(item))
	}
	// #784: frozen publish-moment authoring defaults; nil on legacy revisions.
	if rev.AuthoringDefaultsSnapshot != nil {
		defaults := toDesignAuthoringDefaultsDTO(*rev.AuthoringDefaultsSnapshot)
		dto.AuthoringDefaultsSnapshot = &defaults
	}
	// #392: published artifact metadata (nil = legacy artifact-less publish).
	if rev.Artifacts != nil {
		dto.Artifacts = make([]openapi.DesignRevisionArtifact, 0, len(rev.Artifacts))
		for _, a := range rev.Artifacts {
			dto.Artifacts = append(dto.Artifacts, toDesignRevisionArtifactDTO(a))
		}
	}
	return dto
}

func toDesignRevisionPresentationDTO(snapshot domain.DesignRevisionPresentationSnapshot) *openapi.DesignRevisionPresentationSnapshot {
	index, total := int64(snapshot.Unit.Index), int64(snapshot.Unit.Total)
	dto := &openapi.DesignRevisionPresentationSnapshot{
		SchemaVersion: int64(snapshot.SchemaVersion),
		Unit:          openapi.DesignRevisionUnitDescriptor{Label: snapshot.Unit.Label, Index: &index, Total: &total},
		Definition:    openapi.DesignRevisionDefinitionDescriptor{Code: optionalString(snapshot.Definition.Code), Name: optionalString(snapshot.Definition.Name)},
		Parameters:    make([]openapi.DesignRevisionParameterDescriptor, 0, len(snapshot.Parameters)),
		Materials:     make([]openapi.DesignRevisionMaterialDescriptor, 0, len(snapshot.Materials)),
		Room:          openapi.DesignRevisionRoomDescriptor{Label: optionalString(snapshot.Room.Label), State: snapshot.Room.State},
	}
	for _, parameter := range snapshot.Parameters {
		dto.Parameters = append(dto.Parameters, openapi.DesignRevisionParameterDescriptor{
			Key: parameter.Key, Label: optionalString(parameter.Label), Type: optionalString(parameter.Type),
			Value: parameter.Value, Unit: optionalString(parameter.Unit), State: parameter.State,
		})
	}
	for _, material := range snapshot.Materials {
		dto.Materials = append(dto.Materials, openapi.DesignRevisionMaterialDescriptor{
			Role: material.Role, RoleLabel: optionalString(material.RoleLabel), MaterialID: optionalString(material.MaterialID),
			Code: optionalString(material.Code), Name: optionalString(material.Name), EffectiveThicknessMm: material.EffectiveThicknessMM,
			Provenance: openapi.DesignMaterialProvenance(material.Provenance),
		})
	}
	return dto
}

func optionalString(value string) *string {
	if value == "" {
		return nil
	}
	return &value
}

func toDesignAuthoringDefaultsDTO(defaults domain.DesignAuthoringDefaults) openapi.DesignAuthoringDefaults {
	normalized := defaults.Normalize()
	return openapi.DesignAuthoringDefaults{
		MaterialChoices: normalized.MaterialChoices,
		// #1330: the durable opening selection travels with its frozen pin —
		// the web's read-only procedencia surface consumes exactly what the
		// design opening GET serializes, never a re-derivation.
		Opening: toDesignOpeningSelectionDTO(normalized.Opening),
	}
}

func toDesignOpeningSelectionDTO(selection *domain.DesignOpeningSelection) *openapi.DesignOpeningSelection {
	if selection == nil {
		return nil
	}
	dto := &openapi.DesignOpeningSelection{System: selection.System}
	if selection.ProfileID != "" {
		profileID := selection.ProfileID
		dto.ProfileId = &profileID
	}
	if len(selection.Placements) > 0 {
		dto.Placements = append([]string(nil), selection.Placements...)
	}
	dto.ProfilePin = toDesignOpeningProfilePinDTO(selection.ProfilePin)
	return dto
}

func toDesignOpeningProfilePinDTO(pin *domain.DesignOpeningProfilePin) *openapi.DesignOpeningProfilePin {
	if pin == nil {
		return nil
	}
	dto := &openapi.DesignOpeningProfilePin{
		ProfileCode:          pin.ProfileCode,
		FrontReductionMm:     int64(pin.FrontReductionMm),
		GripClearanceMm:      int64(pin.GripClearanceMm),
		DoorReductionMm:      optionalInt64(pin.DoorReductionMm),
		DatasheetStatus:      pin.DatasheetStatus,
		CompatiblePlacements: append([]string(nil), pin.CompatiblePlacements...),
	}
	// 0 is the truthful "pin authored before the envelope existed" absence.
	if pin.ProfileHeightMm != 0 {
		height := pin.ProfileHeightMm
		dto.ProfileHeightMm = &height
	}
	if pin.ProfileDepthMm != 0 {
		depth := pin.ProfileDepthMm
		dto.ProfileDepthMm = &depth
	}
	if len(pin.BodyModifiers) > 0 {
		dto.BodyModifiers = make([]openapi.OpeningProfileBodyModifier, 0, len(pin.BodyModifiers))
		for _, modifier := range pin.BodyModifiers {
			dto.BodyModifiers = append(dto.BodyModifiers, toOpeningProfileBodyModifierDTO(modifier))
		}
	}
	if pin.BOM != nil {
		members := make(map[string]openapi.OpeningProfileBOMMember, len(pin.BOM.Members))
		for key, member := range pin.BOM.Members {
			members[key] = toOpeningProfileBOMMemberDTO(member)
		}
		dto.Bom = &openapi.DesignOpeningProfilePinBOM{
			ProfileVersion: pin.BOM.ProfileVersion,
			Members:        members,
		}
	}
	return dto
}

func toOpeningProfileBodyModifierDTO(modifier domain.OpeningBodyModifier) openapi.OpeningProfileBodyModifier {
	dto := openapi.OpeningProfileBodyModifier{Role: modifier.Role}
	if modifier.Effect != "" {
		effect := modifier.Effect
		dto.Effect = &effect
	}
	if modifier.DepthReductionMm != nil {
		depth := int64(*modifier.DepthReductionMm)
		dto.DepthReductionMm = &depth
	}
	dto.NotchHeightMm = optionalFloat64(modifier.NotchHeightMm)
	dto.NotchDepthMm = optionalFloat64(modifier.NotchDepthMm)
	if modifier.NotchAt != "" {
		notchAt := modifier.NotchAt
		dto.NotchAt = &notchAt
	}
	dto.BevelAngleDeg = optionalFloat64(modifier.BevelAngleDeg)
	dto.BevelSizeMm = optionalFloat64(modifier.BevelSizeMm)
	if modifier.BevelAt != "" {
		bevelAt := modifier.BevelAt
		dto.BevelAt = &bevelAt
	}
	return dto
}

func toOpeningProfileBOMMemberDTO(member domain.OpeningBOMMember) openapi.OpeningProfileBOMMember {
	dto := openapi.OpeningProfileBOMMember{HardwareID: member.HardwareID, Rule: member.Rule}
	if member.ComponentID != "" {
		componentID := member.ComponentID
		dto.ComponentID = &componentID
	}
	if member.Unit != "" {
		unit := member.Unit
		dto.Unit = &unit
	}
	if member.SpacingMm != nil {
		spacing := int64(*member.SpacingMm)
		dto.SpacingMm = &spacing
	}
	if member.BarLengthMm != nil {
		bar := int64(*member.BarLengthMm)
		dto.BarLengthMm = &bar
	}
	if member.DimensionsMm != nil {
		dto.DimensionsMm = append([]float64(nil), member.DimensionsMm[:]...)
	}
	return dto
}

func optionalInt64(value *int) *int64 {
	if value == nil {
		return nil
	}
	converted := int64(*value)
	return &converted
}

func optionalFloat64(value *float64) *float64 {
	if value == nil {
		return nil
	}
	converted := *value
	return &converted
}

func toDesignMaterialChoiceModesDTO(modes map[string]domain.DesignMaterialChoiceMode) map[string]openapi.DesignMaterialChoiceMode {
	out := make(map[string]openapi.DesignMaterialChoiceMode, len(modes))
	for role, mode := range modes {
		out[role] = openapi.DesignMaterialChoiceMode(mode)
	}
	return out
}

func toDesignWorkingCopyItemDTO(item domain.DesignWorkingItem) openapi.DesignWorkingCopyItem {
	dto := openapi.DesignWorkingCopyItem{
		ID:                  item.ID,
		DesignID:            item.DesignID,
		FurnitureInstanceID: item.FurnitureInstanceID,
		Parameters:          item.Parameters,
		MaterialChoices:     item.MaterialChoices,
		MaterialChoiceModes: toDesignMaterialChoiceModesDTO(item.MaterialChoiceModes),
		CreatedAt:           item.CreatedAt.UTC().Format(time.RFC3339Nano),
		UpdatedAt:           item.UpdatedAt.UTC().Format(time.RFC3339Nano),
	}
	if item.Parameters == nil {
		dto.Parameters = map[string]any{}
	}
	if item.MaterialChoices == nil {
		dto.MaterialChoices = map[string]string{}
	}
	if item.FurnitureDefinitionID != "" {
		dto.FurnitureDefinitionID = &item.FurnitureDefinitionID
	}
	if item.DefinitionVersion != nil {
		v := int64(*item.DefinitionVersion)
		dto.DefinitionVersion = &v
	}
	if item.Transform != nil {
		dto.Transform = &openapi.Transform3D{
			TranslationMm: item.Transform.TranslationMm[:],
			RotationDeg:   item.Transform.RotationDeg[:],
		}
	}
	if item.RoomID != "" {
		dto.RoomID = &item.RoomID
	}
	dto.InnerEdits = toDesignInnerEditsDTO(item.InnerEdits)
	if len(item.GripRunBreaks) > 0 {
		dto.GripRunBreaks = append([]string(nil), item.GripRunBreaks...)
	}
	if item.TechnicalClientLocator != nil {
		dto.TechnicalClientLocator = &openapi.TechnicalClientLocator{
			Kind:  item.TechnicalClientLocator.Kind,
			Value: item.TechnicalClientLocator.Value,
		}
	}
	return dto
}

func toDesignWorkingCopyDTO(wc domain.DesignWorkingCopy) openapi.DesignWorkingCopy {
	dto := openapi.DesignWorkingCopy{
		DesignID:          wc.DesignID,
		ProjectID:         wc.ProjectID,
		SourceType:        openapi.DesignRevisionSourceType(wc.SourceType),
		AuthoringDefaults: toDesignAuthoringDefaultsDTO(wc.AuthoringDefaults),
		UpdatedAt:         wc.UpdatedAt.UTC().Format(time.RFC3339Nano),
		Items:             make([]openapi.DesignWorkingCopyItem, 0, len(wc.Items)),
	}
	if wc.BaseRevisionID != nil && *wc.BaseRevisionID != "" {
		dto.BaseRevisionID = wc.BaseRevisionID
	}
	if wc.UpdatedBy != "" {
		dto.UpdatedBy = &wc.UpdatedBy
	}
	for _, item := range wc.Items {
		dto.Items = append(dto.Items, toDesignWorkingCopyItemDTO(item))
	}
	return dto
}

func respondWithDesignError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, domain.ErrDesignNotFound):
		respondWithAPIError(w, http.StatusNotFound, openapi.ApiErrorCodeNotFound, "El diseño no existe", nil)
	case errors.Is(err, domain.ErrDesignRevisionNotFound):
		respondWithAPIError(w, http.StatusNotFound, openapi.ApiErrorCodeNotFound, "La revisión de diseño no existe", nil)
	case errors.Is(err, domain.ErrDesignNotActive):
		respondWithAPIError(w, http.StatusConflict, openapi.ApiErrorCodeConflict, "El diseño no está activo", nil)
	case errors.Is(err, domain.ErrDesignRevisionConflict):
		respondWithAPIError(w, http.StatusConflict, openapi.ApiErrorCodeConflict, err.Error(), nil)
	case errors.Is(err, domain.ErrInvalidParentRevision):
		respondWithAPIError(w, http.StatusBadRequest, openapi.ApiErrorCodeBadRequest, "La revisión padre es inválida o no pertenece a este diseño", nil)
	case errors.Is(err, domain.ErrInvalidDesignCommand):
		respondWithAPIError(w, http.StatusBadRequest, openapi.ApiErrorCodeBadRequest, err.Error(), nil)
	case errors.Is(err, domain.ErrInvalidMaterialChoiceModes):
		respondWithAPIError(w, http.StatusBadRequest, openapi.ApiErrorCodeBadRequest, err.Error(), nil)
	case errors.Is(err, domain.ErrDuplicateFurnitureInstanceInRevision):
		respondWithAPIError(w, http.StatusBadRequest, openapi.ApiErrorCodeBadRequest, "Una unidad física (FurnitureInstance) no puede aparecer más de una vez en la misma revisión", nil)
	case errors.Is(err, domain.ErrCrossProjectFurnitureInstance):
		respondWithAPIError(w, http.StatusBadRequest, openapi.ApiErrorCodeBadRequest, "Todos los muebles de la revisión deben pertenecer al mismo proyecto", nil)
	case errors.Is(err, domain.ErrFurnitureInstanceLifecycleConflict):
		respondWithAPIError(w, http.StatusConflict, openapi.ApiErrorCodeConflict, "El mueble referenciado ya no está activo en el proyecto", nil)
	case errors.Is(err, storage.ErrFurnitureInstanceNotFound):
		respondWithAPIError(w, http.StatusBadRequest, openapi.ApiErrorCodeBadRequest, "Mueble referenciado no encontrado", nil)
	case errors.Is(err, domain.ErrWorkingCopyNotFound):
		respondWithAPIError(w, http.StatusNotFound, openapi.ApiErrorCodeNotFound, "El borrador de trabajo no existe", nil)
	case errors.Is(err, domain.ErrWorkingItemNotFound):
		respondWithAPIError(w, http.StatusNotFound, openapi.ApiErrorCodeNotFound, "La unidad no forma parte del borrador de trabajo de este diseño", nil)
	case errors.Is(err, storage.ErrWorkingCopyVersionConflict):
		respondWithAPIError(w, http.StatusConflict, openapi.ApiErrorCodeVersionConflict, "El borrador de trabajo cambió; volvé a leer su estado antes de escribir", nil)
	case errors.Is(err, storage.ErrWorkingCopyPreconditionRequired):
		respondWithAPIError(w, http.StatusPreconditionRequired, openapi.ApiErrorCodePreconditionRequired, "expected_working_version es obligatorio: leé el WorkingCopy actual antes de escribir", nil)
	case errors.Is(err, storage.ErrDraftUnitPreparationConflict):
		respondWithAPIError(w, http.StatusConflict, openapi.ApiErrorCodeConflict, "El borrador del proyecto está cambiando; volvé a intentar", nil)
	case errors.Is(err, storage.ErrVersionConflict):
		respondWithAPIError(w, http.StatusConflict, openapi.ApiErrorCodeConflict, "El borrador de trabajo cambió; volvé a leer su estado antes de reconciliar", nil)
	case errors.Is(err, domain.ErrSerializationFailed):
		respondWithAPIError(w, http.StatusBadRequest, openapi.ApiErrorCodeBadRequest, "Error de serialización del diseño", nil)
	case errors.Is(err, domain.ErrFurnitureInstanceProjectNotWritable):
		respondWithAPIError(w, http.StatusForbidden, openapi.ApiErrorCodeForbidden, "No tenés permiso para modificar el diseño de este proyecto", nil)
	case errors.Is(err, domain.ErrFurnitureInstanceDurableHistory):
		respondWithAPIError(w, http.StatusConflict, openapi.ApiErrorCodeConflict, "Una unidad con historial durable no puede retirarse", nil)
	default:
		respondWithInternalError(w, err, "design operation")
	}
}

// HandlePrepareDesignDraftUnits converges an existing Design's draft units at
// the explicit handoff boundary. Reads never trigger this mutation.
func (s *Server) HandlePrepareDesignDraftUnits(w http.ResponseWriter, r *http.Request) {
	claims := claimsFromRequest(r)
	if claims == nil {
		respondWithError(w, http.StatusUnauthorized, "invalid token")
		return
	}
	if !requirePermission(w, domain.AnyRole(actorRoles(claims), domain.RoleCanMutateProjects), "no tenés permiso para preparar las unidades del diseño") {
		return
	}
	projectID, designID := r.PathValue("projectId"), r.PathValue("designId")
	if !isValidUUID(projectID) || !isValidUUID(designID) {
		respondWithAPIError(w, http.StatusBadRequest, openapi.ApiErrorCodeBadRequest, "projectId o designId inválido", nil)
		return
	}
	if err := s.Store.PrepareDesignDraftUnits(r.Context(), storage.PrepareDesignDraftUnitsCommand{
		ProjectID: projectID, DesignID: designID, ActorUserID: claims.UserID,
		IP: clientIP(r), RequestID: RequestIDFromContext(r.Context()),
	}); err != nil {
		respondWithDesignError(w, err)
		return
	}
	design, err := s.Store.GetDesignByID(r.Context(), designID)
	if err != nil {
		respondWithDesignError(w, err)
		return
	}
	respondWithJSON(w, http.StatusOK, toDesignDTO(*design))
}

// HandleProjectDesigns serves GET (list) and POST (create) for /api/projects/{projectId}/designs.
func (s *Server) HandleProjectDesigns(w http.ResponseWriter, r *http.Request) {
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
		if !requirePermission(w, domain.AnyRole(roles, domain.RoleCanAccessProjects), "no tenés permiso para ver los diseños del proyecto") {
			return
		}
		designs, err := s.Store.ListDesignsByProject(r.Context(), projectID)
		if err != nil {
			if errors.Is(err, domain.ErrDesignNotFound) {
				// The store answers it for a project that is gone or belongs to
				// another organization.
				respondWithAPIError(w, http.StatusNotFound, openapi.ApiErrorCodeNotFound, "El proyecto no existe", nil)
				return
			}
			respondWithInternalError(w, err, "list designs")
			return
		}
		dtos := make([]openapi.Design, 0, len(designs))
		for _, design := range designs {
			dtos = append(dtos, toDesignDTO(design))
		}
		respondWithJSON(w, http.StatusOK, dtos)

	case http.MethodPost:
		if !requirePermission(w, domain.AnyRole(roles, domain.RoleCanMutateProjects), "no tenés permiso para crear diseños en el proyecto") {
			return
		}
		var body openapi.CreateDesignRequest
		if !decodeGeneratedJSONBody(w, r, &body) {
			return
		}
		name := strings.TrimSpace(body.Name)
		if name == "" {
			respondWithAPIError(w, http.StatusBadRequest, openapi.ApiErrorCodeBadRequest, "El nombre del diseño es requerido", nil)
			return
		}
		sourceQuoteRevID := ""
		if body.SourceQuoteRevisionID != nil {
			sourceQuoteRevID = strings.TrimSpace(*body.SourceQuoteRevisionID)
			if sourceQuoteRevID != "" && !isValidUUID(sourceQuoteRevID) {
				respondWithAPIError(w, http.StatusBadRequest, openapi.ApiErrorCodeBadRequest, "source_quote_revision_id inválido", nil)
				return
			}
		}

		design, err := s.Store.CreateDesign(r.Context(), storage.CreateDesignCommand{
			ProjectID:             projectID,
			Name:                  name,
			SourceQuoteRevisionID: sourceQuoteRevID,
			ActorUserID:           claims.UserID,
			IP:                    clientIP(r),
			RequestID:             RequestIDFromContext(r.Context()),
		})
		if err != nil {
			respondWithDesignError(w, err)
			return
		}
		respondWithJSON(w, http.StatusCreated, toDesignDTO(*design))

	default:
		respondWithError(w, http.StatusMethodNotAllowed, "method not allowed")
	}
}

// #1375: checkDesignAuthoringSurfaceGate verifies that the calling client is
// permitted to mutate the design. If the project's authoring surface is
// Proyectar, SketchUp (ExtensionClient) operates strictly in viewer mode and cannot
// mutate working copy, opening, or publish revisions. Fail-closed.
func (s *Server) checkDesignAuthoringSurfaceGate(w http.ResponseWriter, r *http.Request, designID string) bool {
	claims := claimsFromRequest(r)
	if claims == nil || claims.Client != auth.ExtensionClient {
		return true
	}
	design, err := s.Store.GetDesignByID(r.Context(), designID)
	if err != nil {
		respondWithDesignError(w, err)
		return false
	}
	project, err := s.Store.GetProjectByID(r.Context(), design.ProjectID)
	if err != nil {
		respondWithError(w, http.StatusNotFound, "project not found")
		return false
	}
	if project.AuthoringSurface == domain.AuthoringSurfaceProyectar {
		respondWithAPIError(w, http.StatusForbidden, openapi.ApiErrorCodeForbidden, "la superficie de autoría de este proyecto es Proyectar; SketchUp está en modo visor de sólo lectura", nil)
		return false
	}
	return true
}

// HandleDesign serves GET for /api/designs/{designId}.
func (s *Server) HandleDesign(w http.ResponseWriter, r *http.Request) {
	claims := claimsFromRequest(r)
	if claims == nil {
		respondWithError(w, http.StatusUnauthorized, "invalid token")
		return
	}
	roles := actorRoles(claims)
	designID := r.PathValue("designId")
	if !isValidUUID(designID) {
		respondWithAPIError(w, http.StatusBadRequest, openapi.ApiErrorCodeBadRequest, "designId inválido", nil)
		return
	}

	if !requirePermission(w, domain.AnyRole(roles, domain.RoleCanAccessProjects), "no tenés permiso para ver el diseño") {
		return
	}

	design, err := s.Store.GetDesignByID(r.Context(), designID)
	if err != nil {
		respondWithDesignError(w, err)
		return
	}
	respondWithJSON(w, http.StatusOK, toDesignDTO(*design))
}

// HandleDesignRevisions serves GET (list) and POST (publish) for /api/designs/{designId}/revisions.
func (s *Server) HandleDesignRevisions(w http.ResponseWriter, r *http.Request) {
	claims := claimsFromRequest(r)
	if claims == nil {
		respondWithError(w, http.StatusUnauthorized, "invalid token")
		return
	}
	roles := actorRoles(claims)
	designID := r.PathValue("designId")
	if !isValidUUID(designID) {
		respondWithAPIError(w, http.StatusBadRequest, openapi.ApiErrorCodeBadRequest, "designId inválido", nil)
		return
	}

	switch r.Method {
	case http.MethodGet:
		if !requirePermission(w, domain.AnyRole(roles, domain.RoleCanAccessProjects), "no tenés permiso para ver las revisiones del diseño") {
			return
		}
		revs, err := s.Store.ListDesignRevisions(r.Context(), designID)
		if err != nil {
			respondWithDesignError(w, err)
			return
		}
		dtos := make([]openapi.DesignRevision, 0, len(revs))
		for _, rev := range revs {
			dtos = append(dtos, toDesignRevisionDTO(rev))
		}
		respondWithJSON(w, http.StatusOK, dtos)

	case http.MethodPost:
		if !requirePermission(w, domain.AnyRole(roles, domain.RoleCanMutateProjects), "no tenés permiso para publicar revisiones de diseño") {
			return
		}
		if !s.checkDesignAuthoringSurfaceGate(w, r, designID) {
			return
		}
		var body openapi.PublishDesignRevisionRequest
		if !decodeGeneratedJSONBody(w, r, &body) {
			return
		}

		baseRevID := ""
		if body.BaseRevisionID != nil {
			baseRevID = strings.TrimSpace(*body.BaseRevisionID)
			if baseRevID != "" && !isValidUUID(baseRevID) {
				respondWithAPIError(w, http.StatusBadRequest, openapi.ApiErrorCodeBadRequest, "base_revision_id inválido", nil)
				return
			}
		}

		rev, err := s.Store.PublishDesignRevision(r.Context(), storage.PublishDesignRevisionCommand{
			DesignID:       designID,
			BaseRevisionID: baseRevID,
			SourceType:     domain.DesignRevisionSourceType(body.SourceType),
			ActorUserID:    claims.UserID,
			IP:             clientIP(r),
			RequestID:      RequestIDFromContext(r.Context()),
		})
		if err != nil {
			respondWithDesignError(w, err)
			return
		}
		respondWithJSON(w, http.StatusCreated, toDesignRevisionDTO(*rev))

	default:
		respondWithError(w, http.StatusMethodNotAllowed, "method not allowed")
	}
}

// HandleDesignRevision serves GET for /api/designs/{designId}/revisions/{revisionId}.
func (s *Server) HandleDesignRevision(w http.ResponseWriter, r *http.Request) {
	claims := claimsFromRequest(r)
	if claims == nil {
		respondWithError(w, http.StatusUnauthorized, "invalid token")
		return
	}
	roles := actorRoles(claims)
	designID := r.PathValue("designId")
	revisionID := r.PathValue("revisionId")
	if !isValidUUID(designID) || !isValidUUID(revisionID) {
		respondWithAPIError(w, http.StatusBadRequest, openapi.ApiErrorCodeBadRequest, "IDs inválidos", nil)
		return
	}

	if !requirePermission(w, domain.AnyRole(roles, domain.RoleCanAccessProjects), "no tenés permiso para ver la revisión de diseño") {
		return
	}

	rev, err := s.Store.GetDesignRevision(r.Context(), designID, revisionID)
	if err != nil {
		respondWithDesignError(w, err)
		return
	}
	// #640: the inspector's authoritative snapshot embeds per-artifact health
	// observed from storage, never inferred from metadata presence.
	respondWithJSON(w, http.StatusOK, s.toDesignRevisionDTOWithArtifactHealth(r.Context(), *rev))
}

// HandleDesignWorkingCopy serves GET (read) and PUT (save/replace draft items) for /api/designs/{designId}/working-copy.
func (s *Server) HandleDesignWorkingCopy(w http.ResponseWriter, r *http.Request) {
	claims := claimsFromRequest(r)
	if claims == nil {
		respondWithError(w, http.StatusUnauthorized, "invalid token")
		return
	}
	roles := actorRoles(claims)
	designID := r.PathValue("designId")
	if !isValidUUID(designID) {
		respondWithAPIError(w, http.StatusBadRequest, openapi.ApiErrorCodeBadRequest, "designId inválido", nil)
		return
	}

	switch r.Method {
	case http.MethodGet:
		if !requirePermission(w, domain.AnyRole(roles, domain.RoleCanAccessProjects), "no tenés permiso para ver el diseño") {
			return
		}
		wc, err := s.Store.GetDesignWorkingCopy(r.Context(), designID)
		if err != nil {
			respondWithDesignError(w, err)
			return
		}
		respondWithJSON(w, http.StatusOK, toDesignWorkingCopyDTO(*wc))

	case http.MethodPut:
		if !requirePermission(w, domain.AnyRole(roles, domain.RoleCanAccessProjects), "no tenés permiso para editar el diseño") {
			return
		}
		if !s.checkDesignAuthoringSurfaceGate(w, r, designID) {
			return
		}
		var body openapi.UpdateDesignWorkingCopyRequest
		if !decodeJSONBody(w, r, &body) {
			return
		}

		expectedWorkingVersion, ok := parseExpectedWorkingVersion(w, body.ExpectedWorkingVersion)
		if !ok {
			return
		}

		var baseRevID *string
		if body.BaseRevisionID != nil {
			trimmed := strings.TrimSpace(*body.BaseRevisionID)
			if trimmed != "" {
				if !isValidUUID(trimmed) {
					respondWithAPIError(w, http.StatusBadRequest, openapi.ApiErrorCodeBadRequest, "base_revision_id inválido", nil)
					return
				}
				baseRevID = &trimmed
			}
		}

		var sourceType domain.DesignRevisionSourceType
		if body.SourceType != nil {
			sourceType = domain.DesignRevisionSourceType(*body.SourceType)
			if !domain.IsValidDesignRevisionSourceType(sourceType) {
				respondWithAPIError(w, http.StatusBadRequest, openapi.ApiErrorCodeBadRequest, "source_type inválido", nil)
				return
			}
		}

		items := make([]storage.UpdateDesignWorkingCopyItemCommand, 0, len(body.Items))
		for _, item := range body.Items {
			fiID := strings.TrimSpace(item.FurnitureInstanceID)
			if !isValidUUID(fiID) {
				respondWithAPIError(w, http.StatusBadRequest, openapi.ApiErrorCodeBadRequest, "furniture_instance_id inválido en uno de los items", nil)
				return
			}
			// #784 wire policy at the boundary: a PRESENT modes statement is
			// validated strictly (unknown modes, modes without a materialized
			// choice and PARTIAL statements reject with 400 before reaching
			// the store). An ABSENT field is the legacy writer shape — it
			// stays nil here and the storage layer preserves persisted
			// lineage for unchanged values (owner decision 2026-09-28).
			var modes map[string]domain.DesignMaterialChoiceMode
			if item.MaterialChoiceModes != nil {
				modes = make(map[string]domain.DesignMaterialChoiceMode, len(item.MaterialChoiceModes))
				for role, mode := range item.MaterialChoiceModes {
					modes[role] = domain.DesignMaterialChoiceMode(mode)
				}
				if err := domain.ValidatePresentMaterialChoiceModes(item.MaterialChoices, modes); err != nil {
					respondWithAPIError(w, http.StatusBadRequest, openapi.ApiErrorCodeBadRequest, err.Error(), nil)
					return
				}
			}
			// #1209 wire policy at the boundary: a PRESENT finishes statement
			// is validated strictly (unknown preset ids reject with 400, like
			// #784 modes). An ABSENT field is the legacy writer shape — it
			// stays nil and never fabricates choices.
			var finishes map[string]string
			if item.OptionFinishes != nil {
				finishes = make(map[string]string, len(*item.OptionFinishes))
				for role, finishID := range *item.OptionFinishes {
					if !domain.HardwareFinishIDValid(finishID) {
						respondWithAPIError(w, http.StatusBadRequest, openapi.ApiErrorCodeBadRequest, "acabado "+finishID+" inválido en el grupo "+role, nil)
						return
					}
					finishes[role] = finishID
				}
			}
			cmdItem := storage.UpdateDesignWorkingCopyItemCommand{
				FurnitureInstanceID: fiID,
				Parameters:          item.Parameters,
				MaterialChoices:     item.MaterialChoices,
				OptionFinishes:      finishes,
				MaterialChoiceModes: modes,
			}
			if item.FurnitureDefinitionID != nil {
				defID := strings.TrimSpace(*item.FurnitureDefinitionID)
				if defID != "" && !isValidUUID(defID) {
					respondWithAPIError(w, http.StatusBadRequest, openapi.ApiErrorCodeBadRequest, "furniture_definition_id inválido en uno de los items", nil)
					return
				}
				cmdItem.FurnitureDefinitionID = defID
			}
			if item.DefinitionVersion != nil {
				v := int(*item.DefinitionVersion)
				cmdItem.DefinitionVersion = &v
			}
			if item.Transform != nil {
				var t3d domain.Transform3D
				if len(item.Transform.TranslationMm) == 3 {
					copy(t3d.TranslationMm[:], item.Transform.TranslationMm)
				}
				if len(item.Transform.RotationDeg) == 3 {
					copy(t3d.RotationDeg[:], item.Transform.RotationDeg)
				}
				cmdItem.Transform = t3d
			}
			if item.RoomID != nil {
				cmdItem.RoomID = strings.TrimSpace(*item.RoomID)
			}
			if item.GripRunBreaks != nil {
				// #1584 §15.4: absent keeps the stored breaks; [] clears them.
				breaks := append([]string{}, item.GripRunBreaks...)
				cmdItem.GripRunBreaks = &breaks
			}
			// #1863: absent keeps the stored edits; {} clears them.
			innerEdits, err := designInnerEditsFromDTO(item.InnerEdits)
			if err != nil {
				respondWithAPIError(w, http.StatusBadRequest, openapi.ApiErrorCodeBadRequest, err.Error(), nil)
				return
			}
			cmdItem.InnerEdits = innerEdits
			if item.TechnicalClientLocator != nil {
				cmdItem.TechnicalClientLocator = &domain.TechnicalClientLocator{
					Kind:  item.TechnicalClientLocator.Kind,
					Value: item.TechnicalClientLocator.Value,
				}
			}
			items = append(items, cmdItem)
		}

		// #784: omitted authoring_defaults preserve the stored Design
		// defaults (nil-keeps frontier); provided replaces them wholesale.
		// #1137: the generated DTO cannot carry the opening selection, so a
		// defaults write carries the stored one forward — a generic working
		// copy save never silently erases the design's opening intent.
		var authoringDefaults *domain.DesignAuthoringDefaults
		if body.AuthoringDefaults != nil {
			defaults := domain.DesignAuthoringDefaults{
				MaterialChoices: body.AuthoringDefaults.MaterialChoices,
			}
			wc, wcErr := s.Store.GetDesignWorkingCopy(r.Context(), designID)
			if wcErr != nil {
				// The opening preservation needs the current defaults; a
				// failing read must fail the save instead of silently
				// erasing the design's persisted opening.
				respondWithDesignError(w, wcErr)
				return
			}
			defaults.Opening = wc.AuthoringDefaults.Opening
			authoringDefaults = &defaults
		}

		wc, err := s.Store.UpdateDesignWorkingCopy(r.Context(), storage.UpdateDesignWorkingCopyCommand{
			DesignID:               designID,
			BaseRevisionID:         baseRevID,
			ExpectedWorkingVersion: expectedWorkingVersion,
			SourceType:             sourceType,
			AuthoringDefaults:      authoringDefaults,
			Items:                  items,
			ActorUserID:            claims.UserID,
		})
		if err != nil {
			respondWithDesignError(w, err)
			return
		}
		if err := s.markProjectDevModeIfRequested(r, wc.ProjectID); err != nil {
			respondWithInternalError(w, err, "mark project dev mode")
			return
		}
		respondWithJSON(w, http.StatusOK, toDesignWorkingCopyDTO(*wc))

	default:
		respondWithError(w, http.StatusMethodNotAllowed, "method not allowed")
	}
}

// parseExpectedWorkingVersion decodes the #810 canonical workingVersion
// precondition: the exact working-copy updated_at of the caller's last
// authoritative read (the zero timestamp of an absent working copy is a valid
// value). The field is required — 428 when absent, 400 when unparsable.
func parseExpectedWorkingVersion(w http.ResponseWriter, raw string) (*time.Time, bool) {
	if strings.TrimSpace(raw) == "" {
		respondWithAPIError(w, http.StatusPreconditionRequired, openapi.ApiErrorCodePreconditionRequired,
			"expected_working_version es obligatorio: leé el WorkingCopy actual antes de escribir", nil)
		return nil, false
	}
	parsed, err := time.Parse(time.RFC3339Nano, strings.TrimSpace(raw))
	if err != nil {
		respondWithAPIError(w, http.StatusBadRequest, openapi.ApiErrorCodeBadRequest, "expected_working_version inválido", nil)
		return nil, false
	}
	return &parsed, true
}

// HandleDesignWorkingCopyReset serves POST for /api/designs/{designId}/working-copy:reset.
func (s *Server) HandleDesignWorkingCopyReset(w http.ResponseWriter, r *http.Request) {
	claims := claimsFromRequest(r)
	if claims == nil {
		respondWithError(w, http.StatusUnauthorized, "invalid token")
		return
	}
	roles := actorRoles(claims)
	designID := r.PathValue("designId")
	if !isValidUUID(designID) {
		respondWithAPIError(w, http.StatusBadRequest, openapi.ApiErrorCodeBadRequest, "designId inválido", nil)
		return
	}

	if r.Method != http.MethodPost {
		respondWithError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	if !requirePermission(w, domain.AnyRole(roles, domain.RoleCanAccessProjects), "no tenés permiso para resetear el diseño") {
		return
	}
	if !s.checkDesignAuthoringSurfaceGate(w, r, designID) {
		return
	}

	var body openapi.ResetDesignWorkingCopyRequest
	if !decodeJSONBody(w, r, &body) {
		return
	}
	revID := strings.TrimSpace(body.RevisionID)
	if !isValidUUID(revID) {
		respondWithAPIError(w, http.StatusBadRequest, openapi.ApiErrorCodeBadRequest, "revision_id inválido", nil)
		return
	}

	expectedWorkingVersion, ok := parseExpectedWorkingVersion(w, body.ExpectedWorkingVersion)
	if !ok {
		return
	}

	wc, err := s.Store.ResetDesignWorkingCopy(r.Context(), storage.ResetDesignWorkingCopyCommand{
		DesignID:               designID,
		RevisionID:             revID,
		ExpectedWorkingVersion: expectedWorkingVersion,
		ActorUserID:            claims.UserID,
	})
	if err != nil {
		respondWithDesignError(w, err)
		return
	}
	respondWithJSON(w, http.StatusOK, toDesignWorkingCopyDTO(*wc))
}
