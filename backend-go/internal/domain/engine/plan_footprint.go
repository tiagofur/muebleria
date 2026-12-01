package engine

// #1665 PS-2 (ADR-0011) — the plan footprint box of a quote line's module:
// the same precedence modulePlanWidthMm uses (customDims → commercial preset →
// module external dims → structure external dims), for the three axes. The
// plan scene draws furniture with the dimensions the server resolves, never
// with host bounding boxes.

import "github.com/tiagofur/muebles-backend/internal/domain"

// PlanFootprintDims returns the module's plan box (width, height, depth mm).
// ok is false when no source declares a positive box.
func PlanFootprintDims(module *domain.Module, catalog *domain.Catalog, measurePresetID string, customDims *domain.ItemCustomDims) (int, int, int, bool) {
	if module == nil {
		return 0, 0, 0, false
	}
	positive := func(w, h, d int) bool { return w > 0 && h > 0 && d > 0 }
	if customDims != nil && positive(customDims.WidthMm, customDims.HeightMm, customDims.DepthMm) {
		return customDims.WidthMm, customDims.HeightMm, customDims.DepthMm, true
	}
	if measurePresetID != "" {
		for _, p := range module.Presets {
			if p.ID == measurePresetID && positive(p.WidthMm, p.HeightMm, p.DepthMm) {
				return p.WidthMm, p.HeightMm, p.DepthMm, true
			}
		}
	}
	if positive(module.WidthMm, module.HeightMm, module.DepthMm) {
		return module.WidthMm, module.HeightMm, module.DepthMm, true
	}
	if catalog != nil {
		for _, s := range catalog.Structures {
			if s.ID == module.StructureID && positive(s.WidthMm, s.HeightMm, s.DepthMm) {
				return s.WidthMm, s.HeightMm, s.DepthMm, true
			}
		}
	}
	return 0, 0, 0, false
}
