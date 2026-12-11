package api

import (
	"errors"
	"fmt"
	"math"
	"net/http"
	"sort"
	"strings"
	"unicode/utf8"

	openapi "github.com/tiagofur/muebles-backend/internal/api/openapi/generated"
	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/storage"
)

// maxDrawerFamilyNameLength bounds the family (ensamble) name on edit.
const maxDrawerFamilyNameLength = 200

// HandleHardwareKitSystemUpdate — #1633 «Editar familia»: identity (name,
// brand, line) and the EXISTING heights (label, minimum, back height, kit
// price, order) in one transaction.
//
// The auth middleware commits 4xx responses (only 5xx roll back), so every
// 4xx is decided before the first write: the payload, the ensamble version
// (If-Match) and the heights against the family's. The kits are row-locked
// (FOR UPDATE) BEFORE writing, so their price updates use versions nobody can
// change underneath; the only race-prone write — the ensamble's If-Match
// update — goes first, where a 412 has written nothing. Any later failure is
// a 5xx that rolls the whole edit back.
func (s *Server) HandleHardwareKitSystemUpdate(w http.ResponseWriter, r *http.Request) {
	if !requirePermission(w, domain.AnyRole(actorRoles(claimsFromRequest(r)), domain.RoleCanMutateCatalog), "no tenés permiso para modificar el catálogo") || !s.requireGeometryAuthoringFor(w, r, "agregados") {
		return
	}
	agregadoID := r.PathValue("agregadoId")
	if agregadoID == "" {
		respondWithError(w, http.StatusBadRequest, "missing agregado id")
		return
	}
	expectedVersion, ok := RequireIfMatch(w, r)
	if !ok {
		return
	}
	var req openapi.HardwareKitSystemUpdateRequest
	if !decodeJSONBody(w, r, &req) {
		return
	}
	edits, payloadErr := drawerFamilyEditsFromRequest(&req)
	if payloadErr != nil {
		respondWithJSON(w, http.StatusUnprocessableEntity, payloadErr)
		return
	}

	agr, err := s.Store.GetAgregadoByIDWithRecipe(r.Context(), agregadoID)
	if err != nil || agr == nil {
		if agr == nil && (err == nil || errors.Is(err, storage.ErrAgregadoNotFound)) {
			respondWithError(w, http.StatusNotFound, "agregado not found")
			return
		}
		respondWithInternalError(w, err, "kit system update agregado get")
		return
	}
	if agr.Version != expectedVersion {
		respondWithAPIError(w, http.StatusPreconditionFailed, openapi.ApiErrorCodeVersionConflict, "la familia cambió mientras editabas; recargá y reintentá", nil)
		return
	}
	if !isDrawerFamily(*agr) {
		respondWithJSON(w, http.StatusUnprocessableEntity, invalidPayload(fmt.Sprintf("«%s» no es una familia de cajón", agr.Code), nil))
		return
	}

	next, mismatch := applyDrawerFamilyEdits(*agr, req.Name, req.DrawerSystem, edits)
	if mismatch != nil {
		respondWithJSON(w, http.StatusUnprocessableEntity, mismatch)
		return
	}
	if err := domain.ValidateAgregadoAssemblyDefinition(next); err != nil {
		respondWithJSON(w, http.StatusUnprocessableEntity, invalidPayload(
			fmt.Sprintf("la familia editada es inválida: %v", err), nil))
		return
	}

	// Lock the kits before any write; a kit that is not in the catalog is a
	// 422 decided here, never a 5xx after the ensamble update.
	kitIDs := make([]string, 0, len(edits))
	for _, e := range edits {
		kitIDs = append(kitIDs, e.kitID)
	}
	sort.Strings(kitIDs)
	versions, err := s.Store.LockHardwareForUpdate(r.Context(), kitIDs)
	if err != nil {
		respondWithInternalError(w, err, "kit system update kit locks")
		return
	}
	kits := make(map[string]*domain.Hardware, len(edits))
	for _, id := range kitIDs {
		if _, locked := versions[id]; !locked {
			respondWithJSON(w, http.StatusUnprocessableEntity, invalidPayload("un juego de la familia ya no está en el catálogo", map[string]any{"kit_hardware_id": id}))
			return
		}
		h, err := s.Store.GetHardwareByID(r.Context(), id)
		if err != nil || h == nil {
			respondWithInternalError(w, fmt.Errorf("locked kit %s unreadable: %w", id, err), "kit system update kit read")
			return
		}
		kits[id] = h
	}

	var createdBy *string
	if claims := claimsFromRequest(r); claims != nil && claims.UserID != "" {
		createdBy = &claims.UserID
	}
	if err := s.Store.UpdateAgregadoWithRevision(r.Context(), agregadoID, expectedVersion, &next, createdBy); err != nil {
		if errors.Is(err, storage.ErrVersionConflict) {
			respondWithAPIError(w, http.StatusPreconditionFailed, openapi.ApiErrorCodeVersionConflict, "la familia cambió mientras editabas; recargá y reintentá", nil)
			return
		}
		if errors.Is(err, storage.ErrAgregadoNotFound) {
			respondWithError(w, http.StatusNotFound, "agregado not found")
			return
		}
		respondWithInternalError(w, err, "kit system update agregado update")
		return
	}

	// From here on every failure is 5xx: the transaction rolls the ensamble
	// update back with it.
	out := make([]openapi.HardwareKitSystemKitVersion, 0, len(edits))
	for _, e := range edits {
		h := kits[e.kitID]
		if h.CostPerUnit != e.cost {
			h.CostPerUnit = e.cost
			if err := s.Store.UpdateHardware(r.Context(), h.ID, versions[h.ID], h); err != nil {
				respondWithInternalError(w, err, "kit system update kit price")
				return
			}
		}
		out = append(out, openapi.HardwareKitSystemKitVersion{ID: h.ID, Version: h.Version})
	}

	respondWithJSON(w, http.StatusOK, openapi.HardwareKitSystemUpdated{
		AgregadoID:      agregadoID,
		AgregadoVersion: next.Version,
		HeightMm:        int64(next.HeightMm),
		Kits:            out,
	})
}

// drawerFamilyEdit is one validated height of the edit request.
type drawerFamilyEdit struct {
	kitID   string
	label   string
	nominal float64
	back    float64
	cost    float64
}

// drawerFamilyEditsFromRequest validates the wire edit on its own (pure; no
// DB): a name, at least one height, and per height a kit, a label, a
// positive minimum, an optional positive back height and a non-negative
// price. Kits and minimums are unique; labels are checked by the ensamble
// validation (case-insensitive) after the edit is applied.
func drawerFamilyEditsFromRequest(req *openapi.HardwareKitSystemUpdateRequest) ([]drawerFamilyEdit, map[string]any) {
	name := strings.TrimSpace(req.Name)
	if name == "" {
		return nil, invalidPayload("la familia necesita un nombre", nil)
	}
	if utf8.RuneCountInString(name) > maxDrawerFamilyNameLength {
		return nil, invalidPayload(fmt.Sprintf("el nombre supera %d caracteres", maxDrawerFamilyNameLength), nil)
	}
	if len(req.Heights) == 0 {
		return nil, invalidPayload("la familia necesita al menos una altura", nil)
	}
	edits := make([]drawerFamilyEdit, 0, len(req.Heights))
	seenKits := map[string]bool{}
	seenNominals := map[float64]bool{}
	for i, h := range req.Heights {
		label := strings.TrimSpace(h.Label)
		switch {
		case h.KitHardwareID == "":
			return nil, invalidPayload("cada altura necesita su juego", map[string]any{"index": i})
		case label == "":
			return nil, invalidPayload("cada altura necesita una etiqueta", map[string]any{"index": i})
		case !(h.NominalDimensionMm > 0) || math.IsInf(h.NominalDimensionMm, 0):
			return nil, invalidPayload(fmt.Sprintf("la altura interior mínima de «%s» tiene que ser mayor que 0 mm", label), map[string]any{"index": i})
		case !(h.CostPerUnit >= 0) || math.IsInf(h.CostPerUnit, 0):
			return nil, invalidPayload(fmt.Sprintf("el precio del juego «%s» no puede ser negativo", label), map[string]any{"index": i})
		case seenKits[h.KitHardwareID]:
			return nil, invalidPayload("un juego aparece dos veces en las alturas", map[string]any{"index": i})
		case seenNominals[h.NominalDimensionMm]:
			return nil, invalidPayload(fmt.Sprintf("dos alturas tienen el mismo mínimo de %g mm: la selección automática no podría distinguirlas", h.NominalDimensionMm), map[string]any{"index": i})
		}
		back := derefFloat(h.BackHeightMm)
		if back < 0 || math.IsNaN(back) || math.IsInf(back, 0) {
			return nil, invalidPayload(fmt.Sprintf("la altura de trasera de «%s» tiene que ser mayor que 0 mm (u omitida)", label), map[string]any{"index": i})
		}
		seenKits[h.KitHardwareID] = true
		seenNominals[h.NominalDimensionMm] = true
		edits = append(edits, drawerFamilyEdit{kitID: h.KitHardwareID, label: label, nominal: h.NominalDimensionMm, back: back, cost: h.CostPerUnit})
	}
	return edits, nil
}

// isDrawerFamily mirrors TS isDrawerSystemAgregado: the explicit marker, or —
// for ensambles of the previous wizard — the «-CAJON» code WITH a height set.
func isDrawerFamily(a domain.Agregado) bool {
	if a.DrawerSystem != nil {
		return true
	}
	if !strings.HasSuffix(a.Code, "-CAJON") {
		return false
	}
	for _, vs := range a.VariantSets {
		if vs.Dimension == "height" {
			return true
		}
	}
	return false
}

// variantKitID is the kit a height variant points at (#1493: the commercial
// kit when declared).
func variantKitID(v domain.ProductVariant) string {
	if v.CommercialKitHardwareID != "" {
		return v.CommercialKitHardwareID
	}
	return v.HardwareID
}

// applyDrawerFamilyEdits returns the ensamble with the edit applied: name,
// marker (always explicit after an edit), the height variants rewritten in
// the requested order and the external height at the tallest minimum. The
// requested kits must be EXACTLY the family's current ones (adding is
// «Añadir altura»; removing is not part of this operation).
func applyDrawerFamilyEdits(agr domain.Agregado, name string, ds *openapi.HardwareKitSystemDrawerSystem, edits []drawerFamilyEdit) (domain.Agregado, map[string]any) {
	next := agr
	next.Name = strings.TrimSpace(name)
	// Omitted ⇒ the current marker stays; either way it is explicit after an
	// edit (a «-CAJON» family stops depending on its code).
	switch {
	case ds != nil:
		next.DrawerSystem = drawerSystemFromRequest(ds)
	case agr.DrawerSystem != nil:
		marker := *agr.DrawerSystem
		next.DrawerSystem = &marker
	default:
		next.DrawerSystem = &domain.AgregadoDrawerSystem{}
	}
	next.VariantSets = append([]domain.AgregadoVariantSet(nil), agr.VariantSets...)
	idx := -1
	for i := range next.VariantSets {
		if next.VariantSets[i].Dimension == "height" {
			idx = i
			break
		}
	}
	mismatch := map[string]any{
		"code":    "HARDWARE_KIT_SYSTEM_HEIGHTS_MISMATCH",
		"message": "las alturas enviadas no son las de la familia: recargá la familia y volvé a editar",
	}
	if idx == -1 {
		return agr, mismatch
	}
	current := map[string]domain.ProductVariant{}
	for _, v := range next.VariantSets[idx].Variants {
		current[variantKitID(v)] = v
	}
	if len(current) != len(edits) {
		return agr, mismatch
	}
	variants := make([]domain.ProductVariant, 0, len(edits))
	tallest := 0.0
	for _, e := range edits {
		v, ok := current[e.kitID]
		if !ok {
			return agr, mismatch
		}
		v.Label = e.label
		v.NominalDimensionMm = e.nominal
		v.BackHeightMm = e.back
		variants = append(variants, v)
		tallest = math.Max(tallest, e.nominal)
	}
	vs := next.VariantSets[idx]
	vs.Variants = variants
	next.VariantSets[idx] = vs
	next.HeightMm = int(math.Ceil(tallest))
	return next, nil
}
