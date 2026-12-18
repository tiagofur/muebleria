package api

// #1633 «Quitar altura»: DELETE /catalog/hardware-kit-systems/{agregadoId}/
// heights/{kitHardwareId} removes one height of a drawer family — its recipe
// variant, its kit with the linked design parts and its insert selector — in
// one transaction; GET …/removal answers beforehand whether it can (the UI
// shows the reason instead of a button that would fail).
//
// Same ordering rule as «Editar familia»: the kit is row-locked and every 4xx
// (version, family, last height, in use) is decided before the first write;
// the ensamble's If-Match update goes first. Since #1833 the middleware also
// rolls a 4xx back, so a late refusal leaves nothing behind either.

import (
	"errors"
	"fmt"
	"math"
	"net/http"

	openapi "github.com/tiagofur/muebles-backend/internal/api/openapi/generated"
	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/storage"
)

// removeHeightVariant returns the ensamble without the height whose kit is
// `kitID`; the external height drops to the tallest remaining minimum. A kit
// that is not one of the family's heights is a mismatch (stale client); the
// last height cannot be removed.
func removeHeightVariant(agr domain.Agregado, kitID string) (domain.Agregado, map[string]any) {
	next := agr
	next.VariantSets = append([]domain.AgregadoVariantSet(nil), agr.VariantSets...)
	idx := -1
	for i := range next.VariantSets {
		if next.VariantSets[i].Dimension == "height" {
			idx = i
			break
		}
	}
	if idx == -1 {
		return agr, heightRemovalMismatch()
	}
	vs := next.VariantSets[idx]
	kept := make([]domain.ProductVariant, 0, len(vs.Variants))
	found := false
	tallest := 0.0
	for _, v := range vs.Variants {
		if variantKitID(v) == kitID {
			found = true
			continue
		}
		kept = append(kept, v)
		tallest = math.Max(tallest, v.NominalDimensionMm)
	}
	if !found {
		return agr, heightRemovalMismatch()
	}
	if len(kept) == 0 {
		return agr, map[string]any{
			"code":    "HARDWARE_KIT_SYSTEM_LAST_HEIGHT",
			"message": "una familia necesita al menos una altura: desactivala en vez de quitar la última",
		}
	}
	vs.Variants = kept
	next.VariantSets[idx] = vs
	next.HeightMm = int(math.Ceil(tallest))
	return next, nil
}

func heightRemovalMismatch() map[string]any {
	return map[string]any{
		"code":    "HARDWARE_KIT_SYSTEM_HEIGHTS_MISMATCH",
		"message": "esa altura no es de la familia: recargá la familia y volvé a intentar",
	}
}

func heightInUseBody(check *storage.HeightRemovalCheck) map[string]any {
	return map[string]any{
		"code":    "HARDWARE_KIT_SYSTEM_HEIGHT_IN_USE",
		"message": fmt.Sprintf("no se puede quitar la altura: %s; desactivala en vez de borrarla", check.Reason()),
	}
}

// HandleHardwareKitSystemHeightRemovalCheck answers whether a height can be
// removed (read only).
func (s *Server) HandleHardwareKitSystemHeightRemovalCheck(w http.ResponseWriter, r *http.Request) {
	if !requirePermission(w, domain.AnyRole(actorRoles(claimsFromRequest(r)), domain.RoleCanMutateCatalog), "no tenés permiso para modificar el catálogo") {
		return
	}
	agregadoID, kitID := r.PathValue("agregadoId"), r.PathValue("kitHardwareId")
	if agregadoID == "" || kitID == "" {
		respondWithError(w, http.StatusBadRequest, "missing agregado or kit id")
		return
	}
	agr, err := s.Store.GetAgregadoByIDWithRecipe(r.Context(), agregadoID)
	if err != nil || agr == nil {
		if agr == nil && (err == nil || errors.Is(err, storage.ErrAgregadoNotFound)) {
			respondWithError(w, http.StatusNotFound, "agregado not found")
			return
		}
		respondWithInternalError(w, err, "height removal check agregado get")
		return
	}
	if !isDrawerFamily(*agr) {
		respondWithJSON(w, http.StatusUnprocessableEntity, invalidPayload(fmt.Sprintf("«%s» no es una familia de cajón", agr.Code), nil))
		return
	}
	if _, bad := removeHeightVariant(*agr, kitID); bad != nil {
		if bad["code"] == "HARDWARE_KIT_SYSTEM_LAST_HEIGHT" {
			reason := "Es la única altura de la familia: desactivala en vez de quitarla."
			respondWithJSON(w, http.StatusOK, openapi.HardwareKitSystemHeightRemovalCheck{Removable: false, Reason: &reason})
			return
		}
		respondWithJSON(w, http.StatusUnprocessableEntity, bad)
		return
	}
	check, err := s.Store.CheckHeightRemoval(r.Context(), agregadoID, kitID)
	if err != nil {
		respondWithInternalError(w, err, "height removal check")
		return
	}
	out := openapi.HardwareKitSystemHeightRemovalCheck{Removable: !check.Blocked()}
	if check.Blocked() {
		reason := "Esta altura " + check.Reason() + "; desactivala en vez de borrarla."
		out.Reason = &reason
	}
	respondWithJSON(w, http.StatusOK, out)
}

// HandleHardwareKitSystemHeightRemove removes one height atomically.
func (s *Server) HandleHardwareKitSystemHeightRemove(w http.ResponseWriter, r *http.Request) {
	if !requirePermission(w, domain.AnyRole(actorRoles(claimsFromRequest(r)), domain.RoleCanMutateCatalog), "no tenés permiso para modificar el catálogo") || !s.requireGeometryAuthoringFor(w, r, "agregados") {
		return
	}
	agregadoID, kitID := r.PathValue("agregadoId"), r.PathValue("kitHardwareId")
	if agregadoID == "" || kitID == "" {
		respondWithError(w, http.StatusBadRequest, "missing agregado or kit id")
		return
	}
	expectedVersion, ok := RequireIfMatch(w, r)
	if !ok {
		return
	}

	agr, err := s.Store.GetAgregadoByIDWithRecipe(r.Context(), agregadoID)
	if err != nil || agr == nil {
		if agr == nil && (err == nil || errors.Is(err, storage.ErrAgregadoNotFound)) {
			respondWithError(w, http.StatusNotFound, "agregado not found")
			return
		}
		respondWithInternalError(w, err, "height remove agregado get")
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
	next, bad := removeHeightVariant(*agr, kitID)
	if bad != nil {
		respondWithJSON(w, http.StatusUnprocessableEntity, bad)
		return
	}
	if err := domain.ValidateAgregadoAssemblyDefinition(next); err != nil {
		respondWithJSON(w, http.StatusUnprocessableEntity, invalidPayload(
			fmt.Sprintf("la familia sin esa altura es inválida: %v", err), nil))
		return
	}

	versions, err := s.Store.LockHardwareForUpdate(r.Context(), []string{kitID})
	if err != nil {
		respondWithInternalError(w, err, "height remove kit lock")
		return
	}
	kitVersion, locked := versions[kitID]
	if !locked {
		respondWithJSON(w, http.StatusUnprocessableEntity, heightRemovalMismatch())
		return
	}
	check, err := s.Store.CheckHeightRemoval(r.Context(), agregadoID, kitID)
	if err != nil {
		respondWithInternalError(w, err, "height remove check")
		return
	}
	if check.Blocked() {
		respondWithJSON(w, http.StatusConflict, heightInUseBody(check))
		return
	}

	// Writes. The ensamble update goes first (a 412 has written nothing).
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
		respondWithInternalError(w, err, "height remove agregado update")
		return
	}
	// From here on every failure is 5xx: the transaction rolls back whole.
	for _, sel := range check.Selectors {
		if err := s.Store.DeleteOptionGroup(r.Context(), sel.ID, sel.Version); err != nil {
			respondWithInternalError(w, err, "height remove selector delete")
			return
		}
	}
	actor := ""
	if claims := claimsFromRequest(r); claims != nil {
		actor = claims.UserID
	}
	result, err := s.Store.DeleteHardware(r.Context(), storage.DeleteHardwareCommand{
		ID: kitID, ExpectedVersion: kitVersion, DeleteParts: true,
		ActorUserID: actor, IP: clientIP(r), RequestID: RequestIDFromContext(r.Context()),
	})
	if err != nil {
		respondWithInternalError(w, err, "height remove kit delete")
		return
	}

	respondWithJSON(w, http.StatusOK, openapi.HardwareKitSystemHeightRemoved{
		AgregadoID:      agregadoID,
		AgregadoVersion: next.Version,
		HeightMm:        int64(next.HeightMm),
		DeletedIds:      result.DeletedIDs,
	})
}
