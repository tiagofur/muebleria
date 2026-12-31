package api

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"mime"
	"net/http"
	"sort"
	"strings"
	"time"

	"github.com/google/uuid"

	"github.com/tiagofur/muebles-backend/internal/auth"
	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/domain/engine"
	"github.com/tiagofur/muebles-backend/internal/storage"
)

// HandleFurnitureAuthoringResolve: POST /api/furniture/authoring/resolve
//
// #477 — the versioned rich authoring resolve boundary. SketchUp submits a
// structured semantic authoring snapshot (occurrences, relationship/joint
// intent, manual hardware placements — granete.sketchup-authoring-resolve.v1)
// and Granete returns the authoritative accepted/resolved result: #415 native
// layout with exact occurrence identities, machining with provenance,
// deterministic fingerprint, structured preflight issues and stable error
// codes. Clients branch on issue codes, never on message substrings.
//
// The operation is STATELESS: identical requests return identical responses
// and no Project/FurnitureInstance business record is created (nothing
// persists before #384/Gate A). POST is deliberate even though the resolve is
// read-like: authoring intent is a structured body, and keeping it out of the
// query string is exactly the proliferation this endpoint prevents — any
// query parameter present fails closed.
//
// Authorization is an explicit extension capability (#460 coordination), not
// method-based reasoning: extension tokens stay read-only except for the
// POST allowlist in the auth middleware that names this endpoint.
func (s *Server) HandleFurnitureAuthoringResolve(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		s.writeAuthoringResolveEnvelope(w, http.StatusMethodNotAllowed, authoringResolveRequest{}, authoringStatusRejected, []domain.ContractIssue{{
			Code: "METHOD_NOT_ALLOWED", Message: "el resolve de autoría sólo acepta POST",
			Severity: domain.IssueSeverityError, Path: "method",
		}})
		return
	}

	claims, ok := r.Context().Value(UserContextKey).(*auth.Claims)
	if !ok || claims == nil {
		s.writeAuthoringResolveEnvelope(w, http.StatusUnauthorized, authoringResolveRequest{}, authoringStatusRejected, []domain.ContractIssue{{
			Code: "AUTHENTICATION_REQUIRED", Message: "se requiere un token válido",
			Severity: domain.IssueSeverityError, Path: "authorization",
		}})
		return
	}

	u, err := s.Store.GetUserByID(r.Context(), claims.UserID)
	if err != nil || u == nil {
		s.writeAuthoringResolveEnvelope(w, http.StatusUnauthorized, authoringResolveRequest{}, authoringStatusRejected, []domain.ContractIssue{{
			Code: "AUTHENTICATION_REQUIRED", Message: "se requiere un token válido",
			Severity: domain.IssueSeverityError, Path: "authorization",
		}})
		return
	}

	// Same workshop-license gate as the catalog/layout family.
	org, err := s.Store.GetOrganizationByID(r.Context(), storage.OrgFromCtx(r.Context()))
	if err != nil {
		respondWithInternalError(w, err, "load organization license")
		return
	}
	if org == nil || domain.LicenseStatusAt(org.LicensePlan, org.LicenseExpiresAt, time.Now()) != domain.LicenseStatusActive {
		s.writeAuthoringResolveEnvelope(w, http.StatusForbidden, authoringResolveRequest{}, authoringStatusRejected, []domain.ContractIssue{{
			Code:     "ACCESS_FORBIDDEN",
			Message:  "la licencia del taller no está activa. Pedile al administrador del taller que la renueve (plan y vencimiento) para usar la biblioteca de Granete.",
			Severity: domain.IssueSeverityError, Path: "authorization",
		}})
		return
	}

	withheld, ok := s.recipesWithheld(w, r)
	if !ok {
		return
	}

	mediaType, _, contentTypeErr := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if contentTypeErr != nil || mediaType != "application/json" {
		s.writeAuthoringResolveEnvelope(w, http.StatusUnsupportedMediaType, authoringResolveRequest{}, authoringStatusRejected, []domain.ContractIssue{{
			Code: "CONTENT_TYPE_UNSUPPORTED", Message: "Content-Type debe ser application/json",
			Severity: domain.IssueSeverityError, Path: "contentType",
		}})
		return
	}

	// Negative proof for the ad-hoc query-parameter shortcut: the resolve
	// accepts NO query string at all, so ?shelf.../?hinge... keys can never
	// grow back.
	if len(r.URL.RawQuery) > 0 {
		s.writeAuthoringResolveEnvelope(w, http.StatusBadRequest, authoringResolveRequest{}, authoringStatusRejected,
			[]domain.ContractIssue{{
				Code:        "QUERY_PARAMETERS_UNSUPPORTED",
				Message:     "el resolve de autoría no acepta parámetros de query; la intención semántica viaja en el body versionado",
				Severity:    domain.IssueSeverityError,
				Path:        "query",
				Remediation: "Serialize the authoring intent in the granete.sketchup-authoring-resolve.v1 request body.",
			}})
		return
	}

	r.Body = http.MaxBytesReader(w, r.Body, authoringResolveMaxBodyBytes)
	dec := json.NewDecoder(r.Body)
	dec.DisallowUnknownFields() // unknown fields fail closed — no guessing a malformed schema
	var req authoringResolveRequest
	if err := dec.Decode(&req); err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			s.writeAuthoringResolveEnvelope(w, http.StatusRequestEntityTooLarge, req, authoringStatusRejected, []domain.ContractIssue{{
				Code: "PAYLOAD_TOO_LARGE", Message: "el body del resolve excede el límite de 2 MiB",
				Severity:    domain.IssueSeverityError,
				Path:        "body",
				Remediation: "Resolve one furniture definition per request.",
			}})
			return
		}
		s.writeAuthoringResolveEnvelope(w, http.StatusBadRequest, req, authoringStatusRejected, []domain.ContractIssue{{
			Code: "REQUEST_INVALID", Message: "el body no es un request de resolve válido: " + err.Error(),
			Severity: domain.IssueSeverityError, Path: "body",
			Remediation: "Send exactly the granete.sketchup-authoring-resolve.v1 request shape; unknown fields are rejected.",
		}})
		return
	}
	var trailing any
	if err := dec.Decode(&trailing); !errors.Is(err, io.EOF) {
		s.writeAuthoringResolveEnvelope(w, http.StatusBadRequest, authoringResolveRequest{}, authoringStatusRejected, []domain.ContractIssue{{
			Code: "REQUEST_INVALID", Message: "el body contiene JSON adicional después del request",
			Severity: domain.IssueSeverityError, Path: "body",
		}})
		return
	}

	// Schema identity fails before anything else mutates or resolves.
	if req.SchemaName != engine.AuthoringResolveSchemaName || req.SchemaID != engine.AuthoringResolveSchemaID {
		s.writeAuthoringResolveEnvelope(w, http.StatusBadRequest, req, authoringStatusRejected, []domain.ContractIssue{{
			Code:     "SCHEMA_ID_MISMATCH",
			Message:  "la identidad del schema debe ser " + engine.AuthoringResolveSchemaID,
			Severity: domain.IssueSeverityError, Path: "schemaId",
		}})
		return
	}
	if req.SchemaVersion != engine.AuthoringResolveSchemaVersion {
		s.writeAuthoringResolveEnvelope(w, http.StatusBadRequest, req, authoringStatusRejected, []domain.ContractIssue{{
			Code:     "SCHEMA_VERSION_UNSUPPORTED",
			Message:  "schemaVersion " + req.SchemaVersion + " no está soportado por este contrato",
			Severity: domain.IssueSeverityError, Path: "schemaVersion",
			Remediation: "Update the extension or target a supported resolve schema version.",
		}})
		return
	}

	if issues := validateAuthoringResolveEnvelopeFields(req); len(issues) > 0 {
		s.writeAuthoringResolveEnvelope(w, http.StatusBadRequest, req, authoringStatusRejected, issues)
		return
	}

	// #1102 frozen geometry: a consumer release pin anchors the WHOLE
	// resolve to that release — the geometry catalog decodes from the
	// release's frozen blobs and CATALOG_REVISION_STALE is not compared
	// against the live catalog (the pin replaces the revision as the
	// reproducibility anchor; catalogRevision becomes advisory). Without a
	// pin the resolve reads the live catalog exactly as before.
	pinnedReleaseID, pinIssue := parseOptionalReleasePin(req.Furniture.LibraryReleaseID)
	if pinIssue != nil {
		s.writeAuthoringResolveEnvelope(w, http.StatusBadRequest, req, authoringStatusRejected, []domain.ContractIssue{*pinIssue})
		return
	}

	// #1598: the SketchUp extension drops its pin on purpose in library dev
	// mode, so an unpinned extension resolve reads the DRAFT. That is an
	// engineering tool: without the role it is rejected before any catalog
	// is loaded — the menu in the plugin is presentation, this is the control.
	if pinnedReleaseID == nil && claims.Client == auth.ExtensionClient {
		draftIssue, draftErr := s.libraryDraftResolveIssue(r, claims)
		if draftErr != nil {
			respondWithInternalError(w, draftErr, "check published library release")
			return
		}
		if draftIssue != nil {
			s.writeAuthoringResolveEnvelope(w, http.StatusForbidden, req, authoringStatusRejected, []domain.ContractIssue{*draftIssue})
			return
		}
	}

	var snapshot authoringCatalogSnapshot
	if pinnedReleaseID != nil {
		frozenCatalog, frozenMaterialCategories, frozenErr := storage.FrozenCatalogForRelease(r.Context(), s.Store, *pinnedReleaseID)
		if frozenErr != nil {
			s.writeAuthoringResolveEnvelope(w, http.StatusUnprocessableEntity, req, authoringStatusRejected, []domain.ContractIssue{{
				Code:     "LIBRARY_RELEASE_UNAVAILABLE",
				Message:  "el release pineado no se pudo cargar para resolver: " + frozenErr.Error(),
				Severity: domain.IssueSeverityError, Path: "furniture.libraryReleaseId",
				Remediation: "Sincronizá el consumidor con el release publicado vigente (GET /manufacturing-libraries/standard/releases/current).",
			}})
			return
		}
		projection, projErr := buildWorkshopFurnitureCatalogValidated(
			frozenCatalog.Modules, frozenCatalog.Categories, frozenMaterialCategories, frozenCatalog,
		)
		if projErr != nil {
			if definitionErr, ok := furnitureParameterDefinitionsError(projErr); ok {
				s.writeAuthoringResolveEnvelope(w, http.StatusUnprocessableEntity, req, authoringStatusRejected, []domain.ContractIssue{{
					Code: "PARAMETER_DEFINITION_INVALID", Message: "the frozen furniture parameter definition is invalid",
					Severity: domain.IssueSeverityError, Path: "furniture.parameters",
					Remediation: "Corrigé la definición y publicá una nueva versión del release.",
					Details:     map[string]any{"issues": definitionErr.Issues},
				}})
				return
			}
			respondWithInternalError(w, projErr, "build frozen resolution catalog")
			return
		}
		snapshot = authoringCatalogSnapshot{
			Composition:        frozenCatalog,
			MaterialCategories: frozenMaterialCategories,
			Projection:         projection,
			Revision:           workshopCatalogRevisionID(projection),
		}
	} else {
		// ONE authoritative full-catalog read feeds the revision, definition
		// selection and resolve. The definition can no longer come from a stale
		// GetModuleByID read outside the snapshot being pinned.
		liveSnapshot, err := s.loadWorkshopCatalogOnce(r)
		if err != nil {
			if definitionErr, ok := furnitureParameterDefinitionsError(err); ok {
				s.writeAuthoringResolveEnvelope(w, http.StatusUnprocessableEntity, req, authoringStatusRejected, []domain.ContractIssue{{
					Code: "PARAMETER_DEFINITION_INVALID", Message: "the pinned furniture parameter definition is invalid",
					Severity: domain.IssueSeverityError, Path: "furniture.parameters",
					Remediation: "Correct and republish the furniture definition before resolving it.",
					Details:     map[string]any{"issues": definitionErr.Issues},
				}})
				return
			}
			respondWithInternalError(w, err, "load resolution catalog")
			return
		}
		snapshot = liveSnapshot
	}
	module := snapshot.module(req.Furniture.FurnitureDefinitionID)
	if module == nil {
		s.writeAuthoringResolveEnvelope(w, http.StatusUnprocessableEntity, req, authoringStatusRejected, []domain.ContractIssue{{
			Code: "CATALOG_REFERENCE_MISSING", Message: "la definición de mueble " + req.Furniture.FurnitureDefinitionID + " no existe",
			Severity: domain.IssueSeverityError, Path: "furniture.furnitureDefinitionId",
			Remediation: "Resolve a definition from the current workshop catalog.",
		}})
		return
	}
	catalog := snapshot.Composition
	revision := snapshot.Revision

	// No implicit latest: the request MUST pin the catalog revision it was
	// authored against, and a drifted catalog rejects with the structured
	// code so the client refetches instead of resolving against moved truth.
	if req.Furniture.CatalogRevision == "" {
		s.writeAuthoringResolveEnvelope(w, http.StatusBadRequest, req, authoringStatusRejected, []domain.ContractIssue{{
			Code:     "REQUEST_INVALID",
			Message:  "furniture.catalogRevision es obligatorio: el resolve sólo es reproducible contra un catálogo pineado",
			Severity: domain.IssueSeverityError, Path: "furniture.catalogRevision",
			Remediation: "Carry the revisionId served by GET /api/furniture/definitions.",
		}})
		return
	}
	if pinnedReleaseID == nil && revision != req.Furniture.CatalogRevision {
		s.writeAuthoringResolveEnvelope(w, http.StatusUnprocessableEntity, req, authoringStatusRejected, []domain.ContractIssue{{
			Code:     "CATALOG_REVISION_STALE",
			Message:  "el request fue armado contra la revisión " + req.Furniture.CatalogRevision + " del catálogo y la actual es " + revision,
			Severity: domain.IssueSeverityError, Path: "furniture.catalogRevision",
			Remediation: "Refetch the workshop catalog and rebuild the authoring snapshot against the new revision.",
		}})
		return
	}

	occurrences, occurrenceIssues := authoringOccurrencesFromWire(req.Furniture.Components)
	if len(occurrenceIssues) > 0 {
		s.writeAuthoringResolveEnvelope(w, http.StatusBadRequest, req, authoringStatusRejected, occurrenceIssues)
		return
	}
	placements, placementIssues := authoringPlacementsFromWire(req.Furniture.HardwarePlacements)
	if len(placementIssues) > 0 {
		s.writeAuthoringResolveEnvelope(w, http.StatusBadRequest, req, authoringStatusRejected, placementIssues)
		return
	}

	definition := snapshot.Projection.Definitions[module.ID]
	dims, normalizedParameters, issues, err := authoringParametersFromDefinition(req.Furniture.Parameters, module, definition)
	if err != nil {
		respondWithInternalError(w, err, "evaluate furniture parameter definition")
		return
	}
	if len(issues) > 0 {
		s.writeAuthoringResolveEnvelope(w, http.StatusUnprocessableEntity, req, authoringStatusRejected, issues)
		return
	}
	if choiceIssues := validateMaterialChoices(req.Furniture.MaterialChoices, catalog); len(choiceIssues) > 0 {
		s.writeAuthoringResolveEnvelope(w, http.StatusUnprocessableEntity, req, authoringStatusRejected, choiceIssues)
		return
	}

	// Server-resolved inputs (#916/#875): the organization's pinned
	// profiles, synthesized side recipes and factory construction policy,
	// loaded by the ONE storage loader the release gates share. The org is
	// the ROW this handler already loaded and license-validated above — the
	// same org the overlay lookup pins, never a second context read. An
	// explicitly overridden but unusable factory policy rejects the resolve
	// with a structured issue — never a silent inherit.
	var serverInputs *engine.ReleaseServerInputs
	var policyErr error
	if pinnedReleaseID != nil {
		// Fail-closed: an unpublished/unknown pin is a structured rejection —
		// never a silent upgrade to current.
		serverInputs, policyErr = storage.ReleaseServerInputsForRelease(r.Context(), s.Store, org.ID, *pinnedReleaseID)
		if policyErr != nil {
			if errors.Is(policyErr, storage.ErrReleaseNotPublished) || errors.Is(policyErr, storage.ErrLibraryReleaseNotFound) {
				s.writeAuthoringResolveEnvelope(w, http.StatusUnprocessableEntity, req, authoringStatusRejected, []domain.ContractIssue{{
					Code:     "LIBRARY_RELEASE_UNAVAILABLE",
					Message:  "el release pineado " + pinnedReleaseID.String() + " no está disponible (no existe o no está publicado); actualizá la biblioteca del consumidor",
					Severity: domain.IssueSeverityError, Path: "furniture.libraryReleaseId",
					Remediation: "Sincronizá el consumidor con el release publicado vigente (GET /manufacturing-libraries/standard/releases/current).",
				}})
				return
			}
			s.writeAuthoringResolveEnvelope(w, http.StatusUnprocessableEntity, req, authoringStatusRejected, []domain.ContractIssue{{
				Code:     "LIBRARY_RELEASE_UNAVAILABLE",
				Message:  "el release pineado no se pudo cargar: " + policyErr.Error(),
				Severity: domain.IssueSeverityError, Path: "furniture.libraryReleaseId",
			}})
			return
		}
	} else {
		serverInputs, policyErr = s.Store.ReleaseServerResolveInputs(r.Context(), org.ID)
	}
	if policyErr != nil {
		s.writeAuthoringResolveEnvelope(w, http.StatusUnprocessableEntity, req, authoringStatusRejected, []domain.ContractIssue{{
			Code:     "FACTORY_POLICY_INVALID",
			Message:  "la política de construcción de la fábrica no es utilizable: " + policyErr.Error(),
			Severity: domain.IssueSeverityError, Path: "factoryPolicy",
			Remediation: "Corregí o restaurá la herencia de la política en Config → Fabricación → Construcción y uniones.",
		}})
		return
	}
	// #1264 / V2 OPEN-FRONT: with a designId the server resolves the
	// design's persisted opening over THIS resolve's dimensions and the
	// front region constrains the door boards. A blocked opening (pending
	// datasheet, pending overhang evidence) is a structured rejection — a
	// design that DECLARES an opening never resolves a degraded layout.
	fronts, openingMembers, openingBodyModifiers, designOpeningErr := s.designOpeningFrontsForResolve(r, req, module, dims, catalog)
	if designOpeningErr != nil {
		s.writeAuthoringResolveEnvelope(w, http.StatusUnprocessableEntity, req, authoringStatusRejected, []domain.ContractIssue{{
			Code:     designOpeningErr.code,
			Message:  "la apertura del diseño no puede resolverse: " + designOpeningErr.message,
			Severity: domain.IssueSeverityError, Path: "furniture.designId",
			Remediation: "Revisá la tarjeta de Apertura del Inspector (perfil con ficha verificada) y volvé a aplicar.",
		}})
		return
	}

	// The resolve writes the pattern of the factory into the relationships.
	requested := engine.CloneRelationshipIntents(req.Furniture.Relationships)
	result, err := engine.ResolveAuthoringLayout(engine.AuthoringResolveInput{
		Module:                    *module,
		Catalog:                   catalog,
		Dims:                      dims,
		OptionChoices:             req.Furniture.MaterialChoices,
		PrecisionMm:               req.Units.PrecisionMm,
		Occurrences:               occurrences,
		Relationships:             req.Furniture.Relationships,
		ManualPlacements:          placements,
		ManualPlacementsPresent:   req.Furniture.HardwarePlacements != nil,
		EvaluatedParameters:       normalizedParameters,
		ResolvedSideRecipes:       serverInputs.SideRecipes,
		FactoryConstructionPolicy: serverInputs.Policy,
		Fronts:                    fronts,
		OpeningMembers:            openingMembers,
		OpeningBodyModifiers:      openingBodyModifiers,
	})
	var openingErr *engine.OpeningResolutionError
	if errors.As(err, &openingErr) && openingErr.Code == engine.OpeningErrStackedFronts {
		// #1528: a grip over stacked fronts is a known blocked state with its
		// own code, not a generic geometry failure.
		s.writeAuthoringResolveEnvelope(w, http.StatusUnprocessableEntity, req, authoringStatusRejected, []domain.ContractIssue{{
			Code: openingErr.Code, Message: openingErr.Message,
			Severity: domain.IssueSeverityError, Path: "furniture.designId",
			Remediation: "Por ahora usa jaladera en este mueble, o gola sólo en muebles con frentes lado a lado.",
		}})
		return
	}
	if err != nil {
		message := err.Error()
		if withheld {
			message = engine.WithheldRecipeIssueMessage
		}
		s.writeAuthoringResolveEnvelope(w, http.StatusUnprocessableEntity, req, authoringStatusRejected, []domain.ContractIssue{{
			Code: "RESOLVE_GEOMETRY_INVALID", Message: message,
			Severity: domain.IssueSeverityError, Path: "furniture",
			Remediation: "Adjust the parameters/material choices so the definition resolves.",
		}})
		return
	}
	if len(result.StructuralIssues) > 0 {
		s.writeAuthoringResolveEnvelope(w, http.StatusUnprocessableEntity, req, authoringStatusRejected, result.StructuralIssues)
		return
	}

	// Commercial projection of the resolved profiles (#917): derived from
	// the profile resolution per verified contact — never from the
	// drilling output.
	result.Machining.HardwareProfileDemand = engine.DeriveHardwareProfileDemand(&result.Machining, serverInputs.ProfilesByID)
	if withheld {
		engine.WithholdAuthoringRecipe(result, requested)
	}

	s.writeAuthoringResolveAccepted(w, req, revision, serverInputs.LibraryReleaseID, result)
}

// authoringResolveMaxBodyBytes caps the resolve payload explicitly (contract
// §15: payload limits are part of the contract, not an afterthought).
const authoringResolveMaxBodyBytes = 2 << 20 // 2 MiB

type authoringResolveRequest struct {
	SchemaID         string                           `json:"schemaId"`
	SchemaName       string                           `json:"schemaName"`
	SchemaVersion    string                           `json:"schemaVersion"`
	MessageID        string                           `json:"messageId"`
	IdempotencyKey   string                           `json:"idempotencyKey"`
	SentAt           string                           `json:"sentAt"`
	Source           authoringResolveSource           `json:"source"`
	Units            authoringResolveUnits            `json:"units"`
	CoordinateSystem authoringResolveCoordinateSystem `json:"coordinateSystem"`
	Furniture        authoringResolveFurniture        `json:"furniture"`
}

type authoringResolveSource struct {
	Client        string `json:"client"`
	ClientVersion string `json:"clientVersion"`
	Host          string `json:"host"`
	HostVersion   string `json:"hostVersion"`
}

type authoringResolveUnits struct {
	Length      string  `json:"length"`
	Angle       string  `json:"angle"`
	PrecisionMm float64 `json:"precisionMm"`
}

type authoringResolveCoordinateSystem struct {
	Handedness     string `json:"handedness"`
	UpAxis         string `json:"upAxis"`
	ProjectFrameID string `json:"projectFrameId"`
}

type authoringResolveFurniture struct {
	FurnitureDefinitionID string `json:"furnitureDefinitionId"`
	// CatalogRevision is REQUIRED (#477 review: the resolve is reproducible
	// only against a pinned catalog; there is no implicit latest).
	CatalogRevision string `json:"catalogRevision"`
	// LibraryReleaseID (#1102 Slice D): the consumer's pinned library
	// release. Present → the manufacturing inputs resolve from THAT release's
	// frozen blobs (fail-closed on unpublished/unknown); absent → the current
	// published release, exactly as before this field existed.
	LibraryReleaseID string `json:"libraryReleaseId,omitempty"`
	// DesignID (#1264 / V2 OPEN-FRONT): the design this furniture belongs
	// to. Present → the server resolves the furniture's effective grip
	// (#1532: its override, else the project's frozen snapshot) and the v2
	// fronts constrain the door/drawer-front boards. Absent → byte-identical
	// to the pre-opening resolve.
	DesignID string `json:"designId,omitempty"`
	// FurnitureInstanceID (#1532): which furniture of the design this
	// resolve belongs to. Present → ITS effective grip applies. Absent →
	// the furniture is not in the design yet and the project's grip applies
	// (the design's first furniture's when the project has none).
	FurnitureInstanceID string                         `json:"furnitureInstanceId,omitempty"`
	Parameters          map[string]any                 `json:"parameters,omitempty"`
	MaterialChoices     map[string]string              `json:"materialChoices,omitempty"`
	Components          []authoringOccurrenceWire      `json:"components,omitempty"`
	Relationships       []engine.AuthoringRelationship `json:"relationships,omitempty"`
	HardwarePlacements  []authoringPlacementWire       `json:"hardwarePlacements,omitempty"`
}

type authoringOccurrenceWire struct {
	ComponentInstanceID   string                  `json:"componentInstanceId"`
	ComponentDefinitionID string                  `json:"componentDefinitionId,omitempty"`
	CatalogComponentID    string                  `json:"catalogComponentId,omitempty"`
	Role                  string                  `json:"role,omitempty"`
	Transform             *authoringTransformWire `json:"transform,omitempty"`
}

type authoringTransformWire struct {
	Frame         string    `json:"frame"`
	TranslationMm []float64 `json:"translationMm"`
}

type authoringPlacementWire struct {
	HardwarePlacementID     string                      `json:"hardwarePlacementId"`
	PlacementKind           string                      `json:"placementKind,omitempty"`
	CatalogHardwareID       string                      `json:"catalogHardwareId"`
	HostComponentInstanceID string                      `json:"hostComponentInstanceId"`
	AnchorFace              string                      `json:"anchorFace"`
	OffsetMm                []float64                   `json:"offsetMm"`
	RotationDeg             *domain.HardwareRotationDeg `json:"rotationDeg,omitempty"`
}

type authoringResolveResponse struct {
	SchemaID           string `json:"schemaId"`
	SchemaName         string `json:"schemaName"`
	SchemaVersion      string `json:"schemaVersion"`
	ResolveContract    string `json:"resolveContract"`
	ResponseMessageID  string `json:"responseMessageId"`
	InReplyToMessageID string `json:"inReplyToMessageId"`
	IdempotencyKey     string `json:"idempotencyKey"`
	CatalogRevision    string `json:"catalogRevision"`
	// LibraryReleaseID echoes the published Standard release whose pinned
	// hardware profiles fed server-resolved recipes (#916). Empty when no
	// release is published: profile resolution degrades honestly to the
	// TECHNICAL_PROFILE_REQUIRED terminal, never to an error.
	LibraryReleaseID   string                            `json:"libraryReleaseId,omitempty"`
	Status             string                            `json:"status"`
	NormalizedSnapshot *engine.NormalizedAuthoringIntent `json:"normalizedSnapshot,omitempty"`
	Resolved           *authoringResolveResolved         `json:"resolved,omitempty"`
	Issues             []domain.ContractIssue            `json:"issues"`
}

type authoringResolveResolved struct {
	Layout    engine.FurnitureLayout    `json:"layout"`
	Machining engine.AuthoringMachining `json:"machining"`
	Preflight authoringResolvePreflight `json:"preflight"`
}

type authoringResolvePreflight struct {
	// Scope pins the semantics: this is the resolve-scoped validation
	// subset, NEVER the #347 fabrication-readiness verdict — the full model
	// is only linked through PreflightContract.
	Scope             string                 `json:"scope"`
	Status            string                 `json:"status"`
	Issues            []domain.ContractIssue `json:"issues"`
	PreflightContract string                 `json:"preflightContract"`
}

const (
	authoringStatusAccepted         = "accepted"
	authoringStatusRejected         = "rejected"
	authoringMaxIdentifierLength    = 128
	authoringMaxParameterCount      = 256
	authoringMaxMaterialChoiceCount = 256
	authoringMaxOccurrenceCount     = 10_000
	authoringMaxRelationshipCount   = 10_000
	authoringMaxPlacementCount      = 10_000
)

// writeAuthoringResolveEnvelope serializes the deterministic resolve
// envelope. The schema triple echoed is always the SERVER's contract version
// (the capability marker), even on mismatch, so clients can detect drift.
func (s *Server) writeAuthoringResolveEnvelope(w http.ResponseWriter, httpStatus int, req authoringResolveRequest, status string, issues []domain.ContractIssue) {
	// No half-correlation ever: an envelope whose request message was never
	// read (transport-level rejection) carries NO correlation fields' values.
	responseMessageID := ""
	if req.MessageID != "" {
		responseMessageID = "resolve-" + req.MessageID
	}
	response := authoringResolveResponse{
		SchemaID:           engine.AuthoringResolveSchemaID,
		SchemaName:         engine.AuthoringResolveSchemaName,
		SchemaVersion:      engine.AuthoringResolveSchemaVersion,
		ResolveContract:    engine.AuthoringResolveSchemaID,
		ResponseMessageID:  responseMessageID,
		InReplyToMessageID: req.MessageID,
		IdempotencyKey:     req.IdempotencyKey,
		CatalogRevision:    req.Furniture.CatalogRevision,
		Status:             status,
		Issues:             issues,
	}
	if response.Issues == nil {
		response.Issues = []domain.ContractIssue{}
	}
	body, err := json.Marshal(response)
	if err != nil {
		respondWithInternalError(w, err, "marshal resolve envelope")
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(httpStatus)
	_, _ = w.Write(body)
}

// writeAuthoringResolveAccepted serializes the accepted result with the
// normalized snapshot and the resolved sections.
func (s *Server) writeAuthoringResolveAccepted(w http.ResponseWriter, req authoringResolveRequest, revision string, libraryReleaseID string, result *engine.AuthoringResolveResult) {
	validationIssues := result.ValidationIssues
	if validationIssues == nil {
		validationIssues = []domain.ContractIssue{}
	}
	response := authoringResolveResponse{
		SchemaID:           engine.AuthoringResolveSchemaID,
		SchemaName:         engine.AuthoringResolveSchemaName,
		SchemaVersion:      engine.AuthoringResolveSchemaVersion,
		ResolveContract:    engine.AuthoringResolveSchemaID,
		ResponseMessageID:  "resolve-" + req.MessageID,
		InReplyToMessageID: req.MessageID,
		IdempotencyKey:     req.IdempotencyKey,
		CatalogRevision:    revision,
		LibraryReleaseID:   libraryReleaseID,
		Status:             authoringStatusAccepted,
		NormalizedSnapshot: &result.Normalized,
		Resolved: &authoringResolveResolved{
			Layout:    result.Layout,
			Machining: result.Machining,
			Preflight: authoringResolvePreflight{
				Scope:             engine.AuthoringValidationScope,
				Status:            result.ValidationStatus,
				Issues:            validationIssues,
				PreflightContract: engine.ManufacturingPreflightContract,
			},
		},
		Issues: validationIssues,
	}
	body, err := json.Marshal(response)
	if err != nil {
		respondWithInternalError(w, err, "marshal resolve envelope")
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(body)
}

// validateAuthoringResolveEnvelopeFields checks the transport-envelope
// fields the resolve needs for deterministic stateless correlation.
func validateAuthoringResolveEnvelopeFields(req authoringResolveRequest) []domain.ContractIssue {
	issues := []domain.ContractIssue{}
	invalid := func(path, message string) {
		issues = append(issues, domain.ContractIssue{
			Code: "REQUEST_INVALID", Message: message, Severity: domain.IssueSeverityError, Path: path,
		})
	}

	if strings.TrimSpace(req.MessageID) == "" {
		invalid("messageId", "messageId es obligatorio")
	}
	if len(req.MessageID) > authoringMaxIdentifierLength {
		invalid("messageId", "messageId no puede exceder 128 caracteres")
	}
	if strings.TrimSpace(req.IdempotencyKey) == "" {
		invalid("idempotencyKey", "idempotencyKey es obligatorio")
	}
	if len(req.IdempotencyKey) > 128 {
		invalid("idempotencyKey", "idempotencyKey no puede exceder 128 caracteres")
	}
	if strings.TrimSpace(req.SentAt) == "" {
		invalid("sentAt", "sentAt es obligatorio")
	} else if sentAt, err := time.Parse(time.RFC3339, req.SentAt); err != nil || sentAt.Year() < 2000 || sentAt.Year() > 2100 {
		invalid("sentAt", "sentAt debe ser RFC3339 y estar entre los años 2000 y 2100")
	}
	if strings.TrimSpace(req.Source.Client) == "" || strings.TrimSpace(req.Source.Host) == "" ||
		strings.TrimSpace(req.Source.ClientVersion) == "" || strings.TrimSpace(req.Source.HostVersion) == "" {
		invalid("source", "source client/clientVersion/host/hostVersion son obligatorios")
	}
	if len(req.Source.Client) > authoringMaxIdentifierLength || len(req.Source.ClientVersion) > authoringMaxIdentifierLength ||
		len(req.Source.Host) > authoringMaxIdentifierLength || len(req.Source.HostVersion) > authoringMaxIdentifierLength {
		invalid("source", "cada campo de source no puede exceder 128 caracteres")
	}
	if req.Units.Length != "mm" || req.Units.Angle != "deg" ||
		math.IsNaN(req.Units.PrecisionMm) || req.Units.PrecisionMm <= 0 || req.Units.PrecisionMm > 1 {
		invalid("units", "units debe ser { length: mm, angle: deg, precisionMm en (0,1] }")
	}
	if req.CoordinateSystem.Handedness != "right" || req.CoordinateSystem.UpAxis != "z" ||
		strings.TrimSpace(req.CoordinateSystem.ProjectFrameID) == "" {
		invalid("coordinateSystem", "coordinateSystem debe ser { handedness: right, upAxis: z, projectFrameId }")
	}
	if len(req.CoordinateSystem.ProjectFrameID) > authoringMaxIdentifierLength {
		invalid("coordinateSystem.projectFrameId", "projectFrameId no puede exceder 128 caracteres")
	}
	if strings.TrimSpace(req.Furniture.FurnitureDefinitionID) == "" {
		issues = append(issues, domain.ContractIssue{
			Code: "CATALOG_REFERENCE_MISSING", Message: "furniture.furnitureDefinitionId es obligatorio",
			Severity: domain.IssueSeverityError, Path: "furniture.furnitureDefinitionId",
		})
	}
	if len(req.Furniture.FurnitureDefinitionID) > authoringMaxIdentifierLength || len(req.Furniture.CatalogRevision) > authoringMaxIdentifierLength {
		invalid("furniture", "furnitureDefinitionId y catalogRevision no pueden exceder 128 caracteres")
	}
	if len(req.Furniture.Parameters) > authoringMaxParameterCount {
		invalid("furniture.parameters", "parameters no puede exceder 256 entradas")
	}
	if len(req.Furniture.MaterialChoices) > authoringMaxMaterialChoiceCount {
		invalid("furniture.materialChoices", "materialChoices no puede exceder 256 entradas")
	}
	if len(req.Furniture.Components) > authoringMaxOccurrenceCount {
		invalid("furniture.components", "components no puede exceder 10000 entradas")
	}
	if len(req.Furniture.Relationships) > authoringMaxRelationshipCount {
		invalid("furniture.relationships", "relationships no puede exceder 10000 entradas")
	}
	if len(req.Furniture.HardwarePlacements) > authoringMaxPlacementCount {
		invalid("furniture.hardwarePlacements", "hardwarePlacements no puede exceder 10000 entradas")
	}
	return issues
}

// authoringParametersFromDefinition validates and evaluates against the
// selected definition rather than a handler-owned allowlist. Defaults and
// every type/range/step/enum decision remain server-authoritative.
func authoringParametersFromDefinition(parameters map[string]any, module *domain.Module, definition workshopFurnitureDefinition) (*engine.LayoutDims, map[string]any, []domain.ContractIssue, error) {
	normalized, parameterIssues, err := domain.EvaluateFurnitureParameters(definition.Parameters, parameters)
	if err != nil {
		return nil, nil, nil, err
	}
	if len(parameterIssues) > 0 {
		issues := make([]domain.ContractIssue, 0, len(parameterIssues))
		for _, issue := range parameterIssues {
			issues = append(issues, domain.ContractIssue{
				Code: string(issue.Code), Message: issue.Message,
				Severity: domain.IssueSeverityError, Path: "furniture.parameters." + issue.Parameter,
				Remediation: "Use the type, default and constraints declared by the pinned FurnitureDefinition.",
				Details:     issue.Details,
			})
		}
		return nil, normalized, issues, nil
	}
	dims := &engine.LayoutDims{
		WidthMm:  module.WidthMm,
		HeightMm: module.HeightMm,
		DepthMm:  module.DepthMm,
	}
	seenDimension := false
	for _, parameter := range definition.Parameters {
		if parameter.Binding == nil || parameter.Binding.Kind != domain.FurnitureParameterBindingDimensionColumn {
			continue
		}
		value := normalized[parameter.Name].(float64) // published validation guarantees integer number
		switch parameter.Binding.Dimension {
		case "widthMm":
			dims.WidthMm = int(value)
		case "heightMm":
			dims.HeightMm = int(value)
		case "depthMm":
			dims.DepthMm = int(value)
		}
		seenDimension = true
	}
	if !seenDimension {
		dims = nil
	}
	return dims, normalized, nil, nil
}

// validateMaterialChoices validates the historical materialChoices wire map as
// catalog option choices: board, hardware, and edge bands all share this map.
func validateMaterialChoices(choices map[string]string, catalog domain.Catalog) []domain.ContractIssue {
	if len(choices) == 0 {
		return nil
	}
	roles := make([]string, 0, len(choices))
	for role := range choices {
		roles = append(roles, role)
	}
	sort.Strings(roles)
	for _, role := range roles {
		choiceID := choices[role]
		valid := false
		groupCount := 0
		// #1583: `<group>@<bay>` is one drawer's own insert — validated
		// against its group, and only an insert group can have one. Whether
		// the bay exists is the layout's business: an unknown one is never
		// consumed.
		code, bay, perBay := strings.Cut(role, domain.AccessoryBayChoiceSeparator)
		for _, group := range catalog.OptionGroups {
			if group.Code != code || (perBay && (group.KitHardwareID == nil || strings.TrimSpace(bay) == "")) {
				continue
			}
			groupCount++
			// #1627: «Sin inserto» explícito en un selector de insertos
			// opcional es una elección legal (no es un id del catálogo).
			if domain.IsExplicitNoAccessory(group, choiceID) {
				valid = true
				continue
			}
			member := false
			for _, id := range group.OptionIDs {
				if id == choiceID {
					member = true
					break
				}
			}
			if !member {
				continue
			}
			switch group.Kind {
			case "board":
				for _, material := range catalog.Materials {
					valid = valid || material.ID == choiceID && material.Active
				}
			case "hardware":
				for _, hardware := range catalog.Hardware {
					valid = valid || hardware.ID == choiceID && hardware.Active
				}
			case "edge":
				for _, edge := range catalog.Edges {
					valid = valid || edge.ID == choiceID && edge.Active
				}
			case "agregado":
				for _, agregado := range catalog.Agregados {
					valid = valid || (agregado.ID == choiceID || agregado.Code == choiceID) && agregado.Active
				}
			}
		}
		if groupCount == 1 && valid {
			continue
		}
		return []domain.ContractIssue{{
			Code:     "MATERIAL_CHOICE_INVALID",
			Message:  "la elección " + role + "=" + choiceID + " no corresponde a una opción activa del grupo de catálogo",
			Severity: domain.IssueSeverityError, Path: "furniture.materialChoices." + role,
			Remediation: "Choose an active catalog option belonging to that group.",
		}}
	}
	return nil
}

type authoringCatalogSnapshot struct {
	Composition        domain.Catalog
	MaterialCategories []domain.MaterialCategory
	Projection         workshopFurnitureCatalog
	Revision           string
}

func (s authoringCatalogSnapshot) module(id string) *domain.Module {
	for i := range s.Composition.Modules {
		if s.Composition.Modules[i].ID == id {
			return &s.Composition.Modules[i]
		}
	}
	return nil
}

// loadWorkshopCatalogOnce obtains the complete resolution catalog through
// the store's authoritative full-catalog boundary. Its full Module objects
// feed both definition selection and resolution; the projection and revision
// are derived from those exact values, eliminating the prior GetModuleByID /
// ListModules TOCTOU split.
func (s *Server) loadWorkshopCatalogOnce(r *http.Request) (authoringCatalogSnapshot, error) {
	composition, err := s.Store.GetFullCatalog(r.Context())
	if err != nil {
		return authoringCatalogSnapshot{}, err
	}
	materialCategories, err := s.Store.ListMaterialCategories(r.Context())
	if err != nil {
		return authoringCatalogSnapshot{}, err
	}
	projection, err := buildWorkshopFurnitureCatalogValidated(composition.Modules, composition.Categories, materialCategories, composition)
	if err != nil {
		return authoringCatalogSnapshot{}, err
	}
	revision := workshopCatalogRevisionID(projection)
	projection.RevisionID = revision
	return authoringCatalogSnapshot{
		Composition: composition, MaterialCategories: materialCategories,
		Projection: projection, Revision: revision,
	}, nil
}

// authoringOccurrencesFromWire converts wire occurrences (slice-based
// arrays) into engine occurrences, rejecting wrong-length or non-finite
// translations: Go fixed arrays silently truncate/extend on JSON decode, so
// the exact length is enforced here.
func authoringOccurrencesFromWire(wire []authoringOccurrenceWire) ([]engine.AuthoringOccurrence, []domain.ContractIssue) {
	if wire == nil {
		return nil, nil
	}
	issues := []domain.ContractIssue{}
	out := make([]engine.AuthoringOccurrence, 0, len(wire))
	for i, occurrence := range wire {
		path := fmt.Sprintf("furniture.components[%d]", i)
		engineOccurrence := engine.AuthoringOccurrence{
			ComponentInstanceID:   occurrence.ComponentInstanceID,
			ComponentDefinitionID: occurrence.ComponentDefinitionID,
			CatalogComponentID:    occurrence.CatalogComponentID,
			Role:                  occurrence.Role,
		}
		if occurrence.Transform != nil {
			translation, issue := wireTranslation(occurrence.Transform, path)
			if issue != nil {
				issues = append(issues, *issue)
				continue
			}
			engineOccurrence.Transform = translation
		}
		out = append(out, engineOccurrence)
	}
	return out, issues
}

func wireTranslation(transform *authoringTransformWire, path string) (*engine.AuthoringOccurrenceTransform, *domain.ContractIssue) {
	if transform.Frame != "assembly" {
		return nil, &domain.ContractIssue{
			Code:     "TRANSFORM_INVALID",
			Message:  "occurrence transform frame must be assembly",
			Severity: domain.IssueSeverityError, Path: path + ".transform.frame",
		}
	}
	if len(transform.TranslationMm) != 3 {
		return nil, &domain.ContractIssue{
			Code:     "TRANSFORM_INVALID",
			Message:  fmt.Sprintf("translationMm must carry exactly 3 millimeters, got %d", len(transform.TranslationMm)),
			Severity: domain.IssueSeverityError, Path: path + ".transform.translationMm",
		}
	}
	for _, value := range transform.TranslationMm {
		if math.IsNaN(value) || math.IsInf(value, 0) {
			return nil, &domain.ContractIssue{
				Code:     "TRANSFORM_INVALID",
				Message:  "translationMm must be finite millimeters",
				Severity: domain.IssueSeverityError, Path: path + ".transform.translationMm",
			}
		}
	}
	return &engine.AuthoringOccurrenceTransform{
		Frame:         "assembly",
		TranslationMm: [3]float64{transform.TranslationMm[0], transform.TranslationMm[1], transform.TranslationMm[2]},
	}, nil
}

// authoringPlacementsFromWire converts wire placements, enforcing the exact
// offsetMm length and finiteness.
func authoringPlacementsFromWire(wire []authoringPlacementWire) ([]engine.AuthoringManualPlacement, []domain.ContractIssue) {
	if wire == nil {
		return nil, nil
	}
	issues := []domain.ContractIssue{}
	out := make([]engine.AuthoringManualPlacement, 0, len(wire))
	for i, placement := range wire {
		path := fmt.Sprintf("furniture.hardwarePlacements[%d]", i)
		if len(placement.OffsetMm) != 2 {
			issues = append(issues, domain.ContractIssue{
				Code:     "HARDWARE_PLACEMENT_INVALID",
				Message:  fmt.Sprintf("offsetMm must carry exactly 2 millimeters, got %d", len(placement.OffsetMm)),
				Severity: domain.IssueSeverityError, Path: path + ".offsetMm",
			})
			continue
		}
		if math.IsNaN(placement.OffsetMm[0]) || math.IsInf(placement.OffsetMm[0], 0) ||
			math.IsNaN(placement.OffsetMm[1]) || math.IsInf(placement.OffsetMm[1], 0) {
			issues = append(issues, domain.ContractIssue{
				Code:     "HARDWARE_PLACEMENT_INVALID",
				Message:  "offsetMm must be finite millimeters",
				Severity: domain.IssueSeverityError, Path: path + ".offsetMm",
			})
			continue
		}
		if placement.RotationDeg != nil {
			r := *placement.RotationDeg
			if math.IsNaN(r.X) || math.IsInf(r.X, 0) || math.IsNaN(r.Y) || math.IsInf(r.Y, 0) ||
				math.IsNaN(r.Z) || math.IsInf(r.Z, 0) {
				issues = append(issues, domain.ContractIssue{
					Code:     "HARDWARE_PLACEMENT_INVALID",
					Message:  "rotationDeg must be finite degrees",
					Severity: domain.IssueSeverityError, Path: path + ".rotationDeg",
				})
				continue
			}
		}
		out = append(out, engine.AuthoringManualPlacement{
			HardwarePlacementID:     placement.HardwarePlacementID,
			PlacementKind:           placement.PlacementKind,
			CatalogHardwareID:       placement.CatalogHardwareID,
			HostComponentInstanceID: placement.HostComponentInstanceID,
			AnchorFace:              placement.AnchorFace,
			OffsetMm:                [2]float64{placement.OffsetMm[0], placement.OffsetMm[1]},
			RotationDeg:             placement.RotationDeg,
		})
	}
	return out, issues
}

// parseOptionalReleasePin parses the consumer's optional library release pin;
// nil means "no pin" (live/current semantics).
func parseOptionalReleasePin(raw string) (*uuid.UUID, *domain.ContractIssue) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return nil, nil
	}
	parsed, err := uuid.Parse(trimmed)
	if err != nil {
		return nil, &domain.ContractIssue{
			Code: "REQUEST_INVALID", Message: "furniture.libraryReleaseId debe ser un uuid válido",
			Severity: domain.IssueSeverityError, Path: "furniture.libraryReleaseId",
		}
	}
	return &parsed, nil
}

// libraryDraftResolveIssue (#1598) decides whether an UNPINNED resolve from
// the SketchUp extension may read the library draft. Roles that own the draft
// always may. Everyone else may only while the workshop has no published
// release to pin (the live catalog is then the only catalog there is); once a
// release exists the draft is refused by name, never served silently.
func (s *Server) libraryDraftResolveIssue(r *http.Request, claims *auth.Claims) (*domain.ContractIssue, error) {
	if domain.AnyRole(actorRoles(claims), domain.RoleCanUseLibraryDraft) {
		return nil, nil
	}
	// The Standard library is the only pin source today (the same lookup
	// the consumer sync uses); overlay releases gain published status later.
	// The read is not transactional with the catalog load below — a publish
	// racing inside that window lets exactly one refused-role resolve
	// through; the next request sees the release and is refused by name.
	_, err := s.Store.GetCurrentPublishedRelease(r.Context(), uuid.MustParse(domain.GraneteStandardLibraryID))
	if errors.Is(err, storage.ErrLibraryReleaseNotFound) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &domain.ContractIssue{
		Code:        "LIBRARY_DRAFT_FORBIDDEN",
		Message:     "resolver contra la biblioteca en borrador (modo dev) es sólo para administración e ingeniería",
		Severity:    domain.IssueSeverityError,
		Path:        "furniture.libraryReleaseId",
		Remediation: "Apagá el modo dev de biblioteca (Extensiones → Granete: alternar modo dev de biblioteca) o sincronizá la biblioteca publicada vigente.",
	}, nil
}
