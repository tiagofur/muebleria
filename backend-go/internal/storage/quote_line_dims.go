package storage

// quoteLineDimsSQL is the size a quote line sells, as custom_dims-shaped JSON
// (#1963): its own dimensions win, then the measure chosen from the catalog.
// NULL when the line has neither and the module's size applies. An empty
// object means "no own dimensions", as when the line is loaded for pricing.
//
// It needs project_items as pi and quoteLinePresetJoinSQL. The join asks for
// the preset's own module, so a measure of another furniture never applies.
const (
	quoteLineDimsSQL = `COALESCE(NULLIF(pi.custom_dims, '{}'::jsonb), CASE WHEN mp.id IS NOT NULL THEN
			jsonb_build_object('widthMm', mp.width_mm, 'heightMm', mp.height_mm, 'depthMm', mp.depth_mm) END)`
	quoteLinePresetJoinSQL = `LEFT JOIN module_presets mp ON mp.id = pi.measure_preset_id AND mp.module_id = pi.module_id`
)
