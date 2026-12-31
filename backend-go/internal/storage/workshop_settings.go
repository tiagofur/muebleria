package storage

import (
	"context"
	"fmt"
	"strings"
	"time"

	"github.com/tiagofur/muebles-backend/internal/domain"
)

// GetWorkshopSettings returns the taller settings row for the current
// organization (creates defaults if missing).
func (s *PostgresStore) GetWorkshopSettings(ctx context.Context) (domain.WorkshopSettings, error) {
	var ws domain.WorkshopSettings
	// default_cut_strategy / nav_mode are nullable TEXT (000064/000076): scan
	// through pointers so NULL rows resolve to the normalize fallbacks instead
	// of failing the read.
	var cutStrategy, navMode *string
	var sawKerfMm float64
	var trim domain.WorkshopTrimMargins
	err := s.db(ctx).QueryRow(ctx, `
		SELECT default_margin_factor, default_labor_fixed_cost, default_currency, vendedor_can_view_costs, default_cut_strategy, nav_mode,
			quote_validity_days, time_zone,
			default_saw_kerf_mm, default_trim_top_mm, default_trim_bottom_mm, default_trim_left_mm, default_trim_right_mm, catalog_costs_withheld, catalog_recipes_withheld
		FROM workshop_settings
		WHERE organization_id = $1
	`, OrgFromCtx(ctx)).Scan(
		&ws.DefaultMarginFactor,
		&ws.DefaultLaborFixedCost,
		&ws.DefaultCurrency,
		&ws.VendedorCanViewCosts,
		&cutStrategy,
		&navMode,
		&ws.QuoteValidityDays,
		&ws.TimeZone,
		&sawKerfMm, &trim.TopMm, &trim.BottomMm, &trim.LeftMm, &trim.RightMm, &ws.CatalogCostsWithheld, &ws.CatalogRecipesWithheld,
	)
	if err != nil {
		// Table empty or not migrated yet — safe defaults (COST-01: hide costs).
		return domain.DefaultWorkshopSettings(), nil
	}
	ws.DefaultSawKerfMm = &sawKerfMm
	ws.DefaultTrimMargins = &trim
	if cutStrategy != nil {
		ws.DefaultCutStrategy = *cutStrategy
	}
	if navMode != nil {
		ws.NavMode = *navMode
	}
	return normalizeWorkshopSettings(ws), nil
}

// UpsertWorkshopSettings writes the taller settings row for the current
// organization (id comes from the sequence default).
func (s *PostgresStore) UpsertWorkshopSettings(ctx context.Context, ws domain.WorkshopSettings) (domain.WorkshopSettings, error) {
	return s.UpsertWorkshopSettingsForOrganization(ctx, OrgFromCtx(ctx), ws)
}

// UpsertWorkshopSettingsForOrganization is the provisioning-safe variant: a
// factory-scoped transaction can initialize its newly authorized destination
// without changing the actor's source organization context.
func (s *PostgresStore) UpsertWorkshopSettingsForOrganization(ctx context.Context, organizationID string, ws domain.WorkshopSettings) (domain.WorkshopSettings, error) {
	if strings.TrimSpace(organizationID) == "" {
		return domain.WorkshopSettings{}, fmt.Errorf("organization id is required")
	}
	if transactionFromContext(ctx) != nil {
		if err := authorizeTenantOrganizations(ctx, organizationID); err != nil {
			return domain.WorkshopSettings{}, err
		}
	}
	if err := domain.ValidateWorkshopCutSettings(ws); err != nil {
		return domain.WorkshopSettings{}, err
	}
	ws = normalizeWorkshopSettings(ws)
	// #1818: absent cutting settings keep the stored value (defaults on a new
	// row), so an older client never resets the machine's disc.
	def := domain.DefaultWorkshopSettings()
	var topMm, bottomMm, leftMm, rightMm *float64
	if t := ws.DefaultTrimMargins; t != nil {
		topMm, bottomMm, leftMm, rightMm = &t.TopMm, &t.BottomMm, &t.LeftMm, &t.RightMm
	}
	var sawKerfMm float64
	var trim domain.WorkshopTrimMargins
	err := s.db(ctx).QueryRow(ctx, `
		INSERT INTO workshop_settings (
			organization_id, default_margin_factor, default_labor_fixed_cost, default_currency, vendedor_can_view_costs, default_cut_strategy, nav_mode, quote_validity_days, time_zone,
			default_saw_kerf_mm, default_trim_top_mm, default_trim_bottom_mm, default_trim_left_mm, default_trim_right_mm, updated_at
		) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9,
			COALESCE($10::double precision, $15), COALESCE($11::double precision, $16), COALESCE($12::double precision, $17),
			COALESCE($13::double precision, $18), COALESCE($14::double precision, $19), NOW())
		ON CONFLICT (organization_id) DO UPDATE SET
			default_margin_factor = EXCLUDED.default_margin_factor,
			default_labor_fixed_cost = EXCLUDED.default_labor_fixed_cost,
			default_currency = EXCLUDED.default_currency,
			vendedor_can_view_costs = EXCLUDED.vendedor_can_view_costs,
			default_cut_strategy = EXCLUDED.default_cut_strategy,
			nav_mode = EXCLUDED.nav_mode,
			quote_validity_days = EXCLUDED.quote_validity_days,
			time_zone = EXCLUDED.time_zone,
			default_saw_kerf_mm = COALESCE($10::double precision, workshop_settings.default_saw_kerf_mm),
			default_trim_top_mm = COALESCE($11::double precision, workshop_settings.default_trim_top_mm),
			default_trim_bottom_mm = COALESCE($12::double precision, workshop_settings.default_trim_bottom_mm),
			default_trim_left_mm = COALESCE($13::double precision, workshop_settings.default_trim_left_mm),
			default_trim_right_mm = COALESCE($14::double precision, workshop_settings.default_trim_right_mm),
			updated_at = NOW()
		RETURNING default_saw_kerf_mm, default_trim_top_mm, default_trim_bottom_mm, default_trim_left_mm, default_trim_right_mm, catalog_costs_withheld, catalog_recipes_withheld
	`,
		organizationID,
		ws.DefaultMarginFactor,
		ws.DefaultLaborFixedCost,
		ws.DefaultCurrency,
		ws.VendedorCanViewCosts,
		ws.DefaultCutStrategy,
		ws.NavMode,
		ws.QuoteValidityDays,
		ws.TimeZone,
		ws.DefaultSawKerfMm, topMm, bottomMm, leftMm, rightMm,
		*def.DefaultSawKerfMm, def.DefaultTrimMargins.TopMm, def.DefaultTrimMargins.BottomMm,
		def.DefaultTrimMargins.LeftMm, def.DefaultTrimMargins.RightMm,
	).Scan(&sawKerfMm, &trim.TopMm, &trim.BottomMm, &trim.LeftMm, &trim.RightMm, &ws.CatalogCostsWithheld, &ws.CatalogRecipesWithheld)
	if err != nil {
		return domain.WorkshopSettings{}, fmt.Errorf("upsert workshop_settings: %w", err)
	}
	ws.DefaultSawKerfMm = &sawKerfMm
	ws.DefaultTrimMargins = &trim
	return ws, nil
}

// CatalogCostsWithheld reports whether the catalog of the active organization
// came without the costs of its factory (#455). Unlike GetWorkshopSettings it
// fails when it cannot know: a zero taken for a cost would become a price.
func (s *PostgresStore) CatalogCostsWithheld(ctx context.Context) (withheld bool, err error) {
	err = s.db(ctx).QueryRow(ctx, `SELECT COALESCE((SELECT catalog_costs_withheld FROM workshop_settings WHERE organization_id = $1), FALSE)`,
		OrgFromCtx(ctx)).Scan(&withheld)
	return withheld, err
}

// CatalogRecipesWithheld reports whether the active organization reads its
// catalog without the recipes of its factory (#454). It fails when it cannot
// know, so no reading delivers a recipe by mistake.
func (s *PostgresStore) CatalogRecipesWithheld(ctx context.Context) (withheld bool, err error) {
	err = s.db(ctx).QueryRow(ctx, `SELECT COALESCE((SELECT catalog_recipes_withheld FROM workshop_settings WHERE organization_id = $1), FALSE)`,
		OrgFromCtx(ctx)).Scan(&withheld)
	return withheld, err
}

func normalizeWorkshopSettings(ws domain.WorkshopSettings) domain.WorkshopSettings {
	def := domain.DefaultWorkshopSettings()
	if ws.DefaultMarginFactor <= 0 {
		ws.DefaultMarginFactor = def.DefaultMarginFactor
	}
	if ws.DefaultLaborFixedCost < 0 {
		ws.DefaultLaborFixedCost = def.DefaultLaborFixedCost
	}
	cur := strings.TrimSpace(ws.DefaultCurrency)
	if cur == "" {
		ws.DefaultCurrency = def.DefaultCurrency
	} else {
		ws.DefaultCurrency = strings.ToUpper(cur)
	}
	// F133: only the two known strategies persist; anything else falls back
	// to sierra (matches TS resolveWorkshopSettings).
	strategy := strings.TrimSpace(ws.DefaultCutStrategy)
	if strategy != "cnc-nesting" && strategy != "saw-guillotine" {
		strategy = def.DefaultCutStrategy
	}
	ws.DefaultCutStrategy = strategy
	// OC-092: only the two known nav modes persist (matches TS
	// resolveWorkshopSettings).
	if ws.NavMode != "simplified" && ws.NavMode != "departmental" {
		ws.NavMode = def.NavMode
	}
	// #1648: out-of-range validity falls back to the default (matches TS
	// resolveWorkshopSettings and the DB CHECK 1..365).
	if ws.QuoteValidityDays < 1 || ws.QuoteValidityDays > 365 {
		ws.QuoteValidityDays = def.QuoteValidityDays
	}
	// #1648: only a loadable IANA zone persists; anything else falls back to
	// the default (the SQL `AT TIME ZONE` must never receive garbage).
	ws.TimeZone = strings.TrimSpace(ws.TimeZone)
	if ws.TimeZone == "" || ws.TimeZone == "Local" {
		ws.TimeZone = def.TimeZone
	} else if _, err := time.LoadLocation(ws.TimeZone); err != nil {
		ws.TimeZone = def.TimeZone
	}
	return ws
}
