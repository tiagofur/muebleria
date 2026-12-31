package api

import (
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"time"

	openapi "github.com/tiagofur/muebles-backend/internal/api/openapi/generated"
	"github.com/tiagofur/muebles-backend/internal/auth"
	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/domain/engine"
	"github.com/tiagofur/muebles-backend/internal/storage"
)

const (
	maxFurniturePreviewItems = 200
	maxFurniturePreviewBytes = 1 << 20
)

type furniturePreviewItemRequest struct {
	FurnitureDefinitionID string                 `json:"furnitureDefinitionId"`
	MeasurePresetID       string                 `json:"measurePresetId,omitempty"`
	CustomDims            *domain.ItemCustomDims `json:"customDims,omitempty"`
	OptionChoices         map[string]string      `json:"optionChoices"`
	BaseMode              string                 `json:"baseMode,omitempty"`
	BaseClearanceMm       *int                   `json:"baseClearanceMm,omitempty"`
}

type furniturePreviewItemResponse struct {
	Preview *engine.FurniturePreview `json:"preview,omitempty"`
	Error   string                   `json:"error,omitempty"`
}

// HandleFurniturePreviews: POST /api/furniture/previews
//
// #454 — the 3D view of several furnitures in one request, resolved here so a
// store can draw the factory's furniture without holding its recipe. Answers
// ride in request order; one furniture that cannot be resolved never hides
// the others. Reads only: a POST because the choices of a whole project do
// not fit a query string. Web sessions only — the SketchUp credential is
// denied by default and keeps its own layout endpoint.
func (s *Server) HandleFurniturePreviews(w http.ResponseWriter, r *http.Request) {
	claims, ok := r.Context().Value(UserContextKey).(*auth.Claims)
	if !ok || claims == nil {
		respondWithAPIError(w, http.StatusUnauthorized, openapi.ApiErrorCodeUnauthorized, "se requiere un token válido", nil)
		return
	}
	org, err := s.Store.GetOrganizationByID(r.Context(), storage.OrgFromCtx(r.Context()))
	if err != nil {
		respondWithInternalError(w, err, "load organization license")
		return
	}
	if org == nil || domain.LicenseStatusAt(org.LicensePlan, org.LicenseExpiresAt, time.Now()) != domain.LicenseStatusActive {
		respondWithAPIError(w, http.StatusForbidden, openapi.ApiErrorCodeForbidden,
			"la licencia del taller no está activa. Pedile al administrador del taller que la renueve (plan y vencimiento) para usar la biblioteca de Granete.", nil)
		return
	}

	var req struct {
		Items []furniturePreviewItemRequest `json:"items"`
	}
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxFurniturePreviewBytes))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&req); err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			respondWithAPIError(w, http.StatusRequestEntityTooLarge, openapi.ApiErrorCodeBadRequest, "el pedido de vista 3D es demasiado grande", nil)
			return
		}
		respondWithAPIError(w, http.StatusBadRequest, openapi.ApiErrorCodeBadRequest, "el pedido de vista 3D no es válido", nil)
		return
	}
	var trailing any
	if err := dec.Decode(&trailing); !errors.Is(err, io.EOF) {
		respondWithAPIError(w, http.StatusBadRequest, openapi.ApiErrorCodeBadRequest, "el pedido de vista 3D no es válido", nil)
		return
	}
	if len(req.Items) == 0 || len(req.Items) > maxFurniturePreviewItems {
		respondWithAPIError(w, http.StatusBadRequest, openapi.ApiErrorCodeBadRequest, "pedí entre 1 y 200 muebles por vez", nil)
		return
	}
	for _, item := range req.Items {
		if d := item.CustomDims; d != nil && (d.WidthMm <= 0 || d.HeightMm <= 0 || d.DepthMm <= 0) {
			respondWithAPIError(w, http.StatusBadRequest, openapi.ApiErrorCodeBadRequest, "las medidas del mueble deben ser mayores a 0", nil)
			return
		}
	}

	catalog, err := s.Store.GetFullCatalog(r.Context())
	if err != nil {
		respondWithInternalError(w, err, "load furniture preview catalog")
		return
	}
	modules := make(map[string]*domain.Module, len(catalog.Modules))
	for i := range catalog.Modules {
		modules[catalog.Modules[i].ID] = &catalog.Modules[i]
	}

	items := make([]furniturePreviewItemResponse, len(req.Items))
	for i, item := range req.Items {
		module := modules[item.FurnitureDefinitionID]
		if module == nil {
			items[i].Error = "Este mueble ya no está en el catálogo."
			continue
		}
		preview, err := engine.ResolveFurniturePreview(*module, catalog, engine.FurniturePreviewInput{
			MeasurePresetID: item.MeasurePresetID, CustomDims: item.CustomDims, OptionChoices: item.OptionChoices,
			BaseMode: item.BaseMode, BaseClearanceMm: item.BaseClearanceMm,
		})
		if err != nil {
			// The engine's message may quote a formula: it goes to the log only.
			slog.WarnContext(r.Context(), "furniture preview not resolved", "furniture_definition_id", module.ID, "error", err)
			items[i].Error = "No se pudo armar la vista 3D de este mueble. Revisá sus medidas y materiales."
			continue
		}
		items[i].Preview = &preview
	}
	w.Header().Set("Cache-Control", "no-store")
	respondWithJSON(w, http.StatusOK, map[string]any{"items": items})
}
