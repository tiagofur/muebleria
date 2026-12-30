package storage

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"reflect"
	"slices"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/domain/engine"
)

// Contrato: precios con los que se hizo una cotización de tienda (#455). Se
// escriben junto con la revisión y nunca después. Los costos de la fábrica se
// usan aquí para calcular y no salen de este archivo.

// purchaseTerms prices the units for the store. It holds the costs of the
// factory: it must not leave this file.
type purchaseTerms struct {
	policyID   string
	partner    domain.PartnerPriceTerms
	currency   string
	book       domain.FactoryPriceTerms
	basis      domain.Catalog
	productIDs []string
}

// purchaseTermsOf asks one of the two functions that answer with them: for the
// quote that is being written, or for a project that is being priced.
func (s *PostgresStore) purchaseTermsOf(ctx context.Context, function, id string) (*purchaseTerms, error) {
	var out purchaseTerms
	var lines, basis []byte
	err := s.db(ctx).QueryRow(ctx, `SELECT policy_id, discount_percent::float8, minimum_markup_percent::float8, currency, tax_included,
		factor::float8, lines, basis, product_ids FROM `+function+`($1)`, id).
		Scan(&out.policyID, &out.partner.DiscountPercent, &out.partner.MinimumMarkupPercent, &out.currency, &out.partner.TaxIncluded,
			&out.book.Factor, &lines, &basis, &out.productIDs)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("purchase prices: %w", err)
	}
	if err := errors.Join(json.Unmarshal(lines, &out.book.Lines), json.Unmarshal(basis, &out.basis)); err != nil {
		return nil, fmt.Errorf("purchase prices: %w", err)
	}
	return &out, nil
}

// price is what one unit costs the store with its own measures and options.
func (t *purchaseTerms) price(unit domain.QuoteCatalogUnit, item CreateQuoteRevisionItemCommand) (*float64, domain.QuotePriceGap) {
	if t == nil || !slices.Contains(t.productIDs, unit.ProductID) {
		return nil, domain.QuotePriceNoPurchase
	}
	// What was changed inside, or added by the design, is named with the ids of
	// the store and has no price in the list.
	if !item.InnerEdits.IsEmpty() || item.ExtraHardware {
		return nil, domain.QuotePriceNeedsFactory
	}
	sold := domain.ProjectItem{ID: item.FurnitureInstanceID, ModuleID: unit.ProductID, Quantity: 1, OptionChoices: map[string]string{},
		CustomDims: item.PricedDims, DimsAuthoritative: true, Parameters: domain.TypedFurnitureParameters(item.Parameters)}
	for _, option := range unit.Options {
		sold.OptionChoices[option.Role] = option.OptionID
	}
	if base := item.PricingContext; base != nil {
		sold.FrozenPricingContext = &domain.QuoteCommercialPricingContext{BaseMode: base.BaseMode, BaseClearanceMm: base.BaseClearanceMm, PlinthSides: base.PlinthSides}
	}
	list, cost, err := engine.FactoryUnitPrice(t.basis, t.book, sold)
	if err != nil || list <= 0 {
		// The reason may name what the factory spends: the store only learns
		// that it has to ask.
		return nil, domain.QuotePriceNeedsFactory
	}
	price, _ := t.partner.Apply(list, cost)
	return &price, ""
}

// pinQuoteRevisionPrices records what each active unit costs the store and what
// the store charges. A quote without the catalog of a factory, or with nothing
// decided by either side, or under a stopped relationship, records nothing. A missing price never stops the
// quote: it says why.
// It returns what the snapshot needs: the retail decision and the units.
func (s *PostgresStore) pinQuoteRevisionPrices(ctx context.Context, revision domain.QuoteRevision, catalog *domain.QuoteCatalog, items []CreateQuoteRevisionItemCommand) (*domain.QuotePrices, error) {
	if catalog == nil {
		return nil, nil
	}
	// The same rule as the prices of the store: a relationship that stopped has
	// none to quote with.
	subscription, err := s.GetCatalogSubscriptionOf(ctx, catalog.RelationshipID)
	if err != nil {
		return nil, err
	}
	if subscription.Status != domain.CatalogSubscriptionActive {
		return nil, nil
	}
	// A change of either decision happened before or waits, so that both reads
	// and the database see the same version. The guards of both tables take it.
	for _, key := range []string{"partner_price_policies:" + catalog.RelationshipID, "store_retail_policies:" + revision.OrganizationID + catalog.FactoryOrganizationID} {
		if _, err := s.db(ctx).Exec(ctx, `SELECT pg_advisory_xact_lock_shared(hashtextextended($1, 0))`, key); err != nil {
			return nil, err
		}
	}
	bought, err := s.purchaseTermsOf(ctx, "quote_purchase_terms", revision.ID)
	if err != nil {
		return nil, err
	}
	retail, err := s.GetStoreRetailPolicyInForce(ctx, catalog.FactoryOrganizationID)
	if err != nil {
		return nil, err
	}
	if bought == nil && retail == nil {
		return nil, nil
	}
	units, err := s.quoteUnitPrices(ctx, *catalog, items, bought, retail)
	if err != nil {
		return nil, err
	}
	var purchaseID, retailID *string
	if bought != nil {
		purchaseID = &bought.policyID
	}
	if retail != nil {
		retailID = &retail.ID
	}
	if _, err := s.db(ctx).Exec(ctx, `
		INSERT INTO quote_revision_prices (quote_revision_id, project_id, organization_id, purchase_policy_id, retail_policy_id)
		VALUES ($1, $2, $3, $4, $5)`, revision.ID, revision.ProjectID, revision.OrganizationID, purchaseID, retailID); err != nil {
		return nil, fmt.Errorf("quote prices: %w", err)
	}
	for _, unit := range units {
		var promotion *float64
		if unit.PromotionName != "" {
			promotion = &unit.PromotionPercent
		}
		if _, err := s.db(ctx).Exec(ctx, `
			INSERT INTO quote_revision_price_items (quote_revision_id, furniture_instance_id, project_id, organization_id, purchase_price, purchase_missing,
				list_price, price, price_missing, price_fixed, promotion_name, promotion_percent)
			VALUES ($1, $2, $3, $4, $5, NULLIF($6, ''), $7, $8, NULLIF($9, ''), $10, NULLIF($11, ''), $12)`,
			revision.ID, unit.FurnitureInstanceID, revision.ProjectID, revision.OrganizationID, unit.Purchase, string(unit.PurchaseMissing),
			unit.ListPrice, unit.Price, string(unit.PriceMissing), unit.Fixed, unit.PromotionName, promotion); err != nil {
			return nil, fmt.Errorf("quote price of unit %s: %w", unit.FurnitureInstanceID, err)
		}
	}
	prices := &domain.QuotePrices{RelationshipID: catalog.RelationshipID, Units: units}
	if retail != nil {
		prices.Retail = &domain.QuoteRetailDecision{PolicyID: retail.ID, Version: retail.Version, Currency: retail.Currency, TaxPercent: retail.TaxPercent, TaxIncluded: retail.TaxIncluded}
	}
	return prices, nil
}

func (s *PostgresStore) quoteUnitPrices(ctx context.Context, catalog domain.QuoteCatalog, items []CreateQuoteRevisionItemCommand,
	bought *purchaseTerms, retail *domain.StoreRetailPolicy,
) ([]domain.QuoteUnitPrice, error) {
	published, err := s.GetStoreCatalogContent(ctx, catalog.PublicationID)
	if err != nil {
		return nil, err
	}
	products := make(map[string]domain.CatalogPublicationProduct, len(published.Items))
	for _, item := range published.Items {
		products[item.Product.ProductID] = item.Product
	}
	overlays, err := s.ListStoreCatalogOverlays(ctx, catalog.FactoryOrganizationID)
	if err != nil {
		return nil, err
	}
	pinned := make(map[string]domain.QuoteCatalogUnit, len(catalog.Units))
	for _, unit := range catalog.Units {
		pinned[unit.FurnitureInstanceID] = unit
	}
	// One moment for the whole quote: a promotion covers all of it or nothing.
	now := time.Now()
	out := []domain.QuoteUnitPrice{}
	for _, item := range items {
		if item.LifecycleStatus != "" && item.LifecycleStatus != "active" {
			continue
		}
		unit := pinned[item.FurnitureInstanceID]
		line := domain.QuoteUnitPrice{FurnitureInstanceID: item.FurnitureInstanceID}
		if unit.ProductID == "" {
			line.PurchaseMissing, line.PriceMissing = domain.QuotePriceNotInCatalog, domain.QuotePriceNotInCatalog
			if retail == nil {
				line.PriceMissing = domain.QuotePriceNoRetail
			}
			out = append(out, line)
			continue
		}
		line.Purchase, line.PurchaseMissing = bought.price(unit, item)
		if retail == nil {
			line.PriceMissing = domain.QuotePriceNoRetail
			out = append(out, line)
			continue
		}
		input := domain.StoreRetailInput{ProductID: unit.ProductID, Purchase: line.Purchase}
		if bought != nil {
			input.PurchaseCurrency, input.PurchaseTaxIncluded = bought.currency, bought.partner.TaxIncluded
		}
		// As the one of the factory, a price the store wrote covers the
		// published measures of the plain furniture.
		if overlay := overlays[unit.ProductID]; overlay.RetailPrice != nil && item.InnerEdits.IsEmpty() && !item.ExtraHardware &&
			products[unit.ProductID].PublishesMeasures(item.PricedDims) {
			input.Fixed, input.FixedCurrency = overlay.RetailPrice, overlay.RetailCurrency
		}
		price := retail.Price(input, now)
		switch price.Gap {
		case "":
			line.ListPrice, line.Price, line.Fixed = &price.ListPrice, &price.Price, price.Fixed
			if price.Promotion != nil {
				line.PromotionName, line.PromotionPercent = price.Promotion.Name, price.Promotion.DiscountPercent
			}
		case domain.StoreRetailOtherCurrency:
			line.PriceMissing = domain.QuotePriceOtherCurrency
		default:
			line.PriceMissing = line.PurchaseMissing
		}
		out = append(out, line)
	}
	return out, nil
}

// quoteRevisionPrices reads the prices each revision was made with. Only the
// store has rows here.
func (s *PostgresStore) quoteRevisionPrices(ctx context.Context, revisionIDs []string) (map[string]*domain.QuotePrices, error) {
	out := map[string]*domain.QuotePrices{}
	rows, err := s.db(ctx).Query(ctx, `
		SELECT quote_revision_id, relationship_id, purchase_policy_id::text, COALESCE(purchase_version, 0), COALESCE(purchase_currency, ''),
		       COALESCE(purchase_tax_included, FALSE), COALESCE(purchase_visible_to_sellers, FALSE),
		       retail_policy_id::text, COALESCE(retail_version, 0), COALESCE(retail_currency, ''), COALESCE(retail_tax_percent, 0)::float8, COALESCE(retail_tax_included, FALSE)
		  FROM quote_revision_prices WHERE quote_revision_id = ANY($1) AND organization_id = $2`, revisionIDs, OrgFromCtx(ctx))
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var id string
		var purchaseID, retailID *string
		var purchase domain.QuotePurchaseDecision
		var retail domain.QuoteRetailDecision
		prices := domain.QuotePrices{Units: []domain.QuoteUnitPrice{}}
		if err := rows.Scan(&id, &prices.RelationshipID, &purchaseID, &purchase.Version, &purchase.Currency, &purchase.TaxIncluded, &purchase.VisibleToSellers,
			&retailID, &retail.Version, &retail.Currency, &retail.TaxPercent, &retail.TaxIncluded); err != nil {
			return nil, err
		}
		if purchaseID != nil {
			purchase.PolicyID, prices.Purchase = *purchaseID, &purchase
		}
		if retailID != nil {
			retail.PolicyID, prices.Retail = *retailID, &retail
		}
		out[id] = &prices
	}
	if err := rows.Err(); err != nil || len(out) == 0 {
		return out, err
	}
	units, err := s.db(ctx).Query(ctx, `
		SELECT quote_revision_id, furniture_instance_id, purchase_price::float8, COALESCE(purchase_missing, ''), list_price::float8, price::float8,
		       COALESCE(price_missing, ''), price_fixed, COALESCE(promotion_name, ''), COALESCE(promotion_percent, 0)::float8
		  FROM quote_revision_price_items WHERE quote_revision_id = ANY($1) AND organization_id = $2
		 ORDER BY quote_revision_id, furniture_instance_id`, revisionIDs, OrgFromCtx(ctx))
	if err != nil {
		return nil, err
	}
	defer units.Close()
	for units.Next() {
		var id string
		var unit domain.QuoteUnitPrice
		if err := units.Scan(&id, &unit.FurnitureInstanceID, &unit.Purchase, &unit.PurchaseMissing, &unit.ListPrice, &unit.Price,
			&unit.PriceMissing, &unit.Fixed, &unit.PromotionName, &unit.PromotionPercent); err != nil {
			return nil, err
		}
		if prices, ok := out[id]; ok {
			prices.Units = append(prices.Units, unit)
		}
	}
	return out, units.Err()
}

// pricedDims are the measures a line is priced with. A furniture that takes no
// measures has none.
func pricedDims(item domain.ProjectItem, module domain.Module) *domain.ItemCustomDims {
	if module.StructureID == "" {
		return nil
	}
	if item.CustomDims != nil {
		dims := *item.CustomDims
		return &dims
	}
	for _, preset := range module.Presets {
		if preset.ID == item.MeasurePresetID {
			return &domain.ItemCustomDims{WidthMm: preset.WidthMm, HeightMm: preset.HeightMm, DepthMm: preset.DepthMm}
		}
	}
	return &domain.ItemCustomDims{WidthMm: module.WidthMm, HeightMm: module.HeightMm, DepthMm: module.DepthMm}
}

func (o *designOpeningCommercial) hasDemand(instanceID string) bool {
	return o != nil && (len(o.DemandByInstance[instanceID]) > 0 || engine.GripAddsBoards(o.Recipes[instanceID]))
}

// writeQuoteRevisionAtItsPrices writes the revision sold at the retail prices
// of the store when it has them for every unit. The prices are only known once
// the revision exists and a snapshot is written once, so a first writing that
// turns out to have other prices is undone and written again.
func (s *PostgresStore) writeQuoteRevisionAtItsPrices(ctx context.Context, tx pgx.Tx, calculated *domain.QuoteCommercialSnapshot,
	write func(context.Context, *domain.QuoteCommercialSnapshot) (*domain.QuoteRevision, *domain.QuotePrices, error),
) (*domain.QuoteRevision, error) {
	// Without the costs of the factory what was calculated is not a price.
	withheld, err := s.CatalogCostsWithheld(ctx)
	if err != nil {
		return nil, err
	}
	snapshot := calculated
	for range 3 {
		var revision *domain.QuoteRevision
		var sold *domain.QuoteCommercialSnapshot
		err := inSavepoint(ctx, tx, func(ctx context.Context) (bool, error) {
			written, prices, err := write(ctx, snapshot)
			if err != nil {
				return false, err
			}
			revision = written
			sold, err = domain.WithRetailPrices(calculated, prices, 0)
			if err == nil && withheld && (sold == nil || sold.Retail == nil) {
				err = missingRetailPrices(calculated, prices)
			}
			return err == nil && reflect.DeepEqual(sold, snapshot), err
		})
		if err != nil {
			return nil, err
		}
		if reflect.DeepEqual(sold, snapshot) {
			return revision, nil
		}
		snapshot = sold
	}
	return nil, fmt.Errorf("%w: los precios de la tienda cambiaron mientras se cotizaba", domain.ErrQuoteRevisionConflict)
}

// inSavepoint runs part of a transaction and keeps it only if run says so.
func inSavepoint(ctx context.Context, tx pgx.Tx, run func(context.Context) (keep bool, err error)) error {
	savepoint, err := tx.Begin(ctx)
	if err != nil {
		return err
	}
	keep, err := run(context.WithValue(ctx, transactionContextKey{}, savepoint))
	if err != nil || !keep {
		return errors.Join(err, savepoint.Rollback(ctx))
	}
	return savepoint.Commit(ctx)
}

// missingRetailPrices names the furniture without a price to the public.
func missingRetailPrices(snapshot *domain.QuoteCommercialSnapshot, prices *domain.QuotePrices) error {
	if snapshot == nil || prices == nil || prices.Retail == nil {
		return domain.MissingRetailPrices(nil, "", "")
	}
	names := make(map[string]string, len(snapshot.Units))
	for _, unit := range snapshot.Units {
		names[unit.FurnitureInstanceID] = unit.ModuleName
	}
	return domain.MissingRetailPrices(unpriced(prices.Units, names), snapshot.Currency, prices.Retail.Currency)
}

// missingLivePrices is missingRetailPrices for a project without a quote.
func missingLivePrices(project domain.Project, catalog domain.Catalog, currency string, units []domain.QuoteUnitPrice) error {
	names, modules := make(map[string]string, len(project.Items)), make(map[string]string, len(catalog.Modules))
	for _, module := range catalog.Modules {
		modules[module.ID] = module.Name
	}
	for _, item := range project.Items {
		names[item.ID] = modules[item.ModuleID]
	}
	return domain.MissingRetailPrices(unpriced(units, names), project.Currency, currency)
}

func unpriced(units []domain.QuoteUnitPrice, names map[string]string) (missing []string) {
	for _, unit := range units {
		if unit.Price == nil {
			missing = append(missing, names[unit.FurnitureInstanceID])
		}
	}
	return missing
}

// sellsAtRetailPrices reports whether the quotes of this project can only use
// the prices the store sets for the public: it has them, or it has no costs.
func (s *PostgresStore) sellsAtRetailPrices(ctx context.Context, projectID string) (bool, error) {
	policy, err := s.GetStoreRetailPolicyOfProject(ctx, projectID)
	if err != nil || policy != nil {
		return policy != nil, err
	}
	return s.CatalogCostsWithheld(ctx)
}

// GetStoreRetailPolicyOfProject is how the store prices now what it quotes in a
// project, or nil. A relationship that stopped has none.
func (s *PostgresStore) GetStoreRetailPolicyOfProject(ctx context.Context, projectID string) (*domain.StoreRetailPolicy, error) {
	subscriptions, err := s.catalogSubscriptions(ctx, `s.status = 'active' AND s.store_organization_id = app_current_organization_id()
		AND s.factory_organization_id = (SELECT p.manufacturing_organization_id FROM projects p WHERE p.id = $1 AND p.organization_id = app_current_organization_id())`, projectID)
	if err != nil {
		return nil, err
	}
	for _, subscription := range subscriptions {
		if subscription.Status != domain.CatalogSubscriptionActive {
			continue
		}
		policy, err := s.GetStoreRetailPolicyInForce(ctx, subscription.Factory().ID)
		if err != nil || policy != nil {
			return policy, err
		}
	}
	return nil, nil
}

// PriceProjectAtRetail is what the store would quote now for a project that is
// still open, or nil when it does not sell it at retail prices. It writes
// nothing. The project may have changes that were not saved.
func (s *PostgresStore) PriceProjectAtRetail(ctx context.Context, project domain.Project, catalog domain.Catalog) (*domain.ProjectRetailSale, error) {
	return runInTenantTx(s, ctx, func(ctx context.Context) (*domain.ProjectRetailSale, error) {
		pin, err := s.catalogOfProject(ctx, project.ID, "")
		if err != nil || pin == nil {
			return nil, err
		}
		subscription, err := s.GetCatalogSubscriptionOf(ctx, pin.RelationshipID)
		if err != nil || subscription.Status != domain.CatalogSubscriptionActive {
			return nil, err
		}
		retail, err := s.GetStoreRetailPolicyInForce(ctx, pin.FactoryOrganizationID)
		if err != nil || retail == nil {
			return nil, err
		}
		items, err := s.liveQuoteItems(ctx, project, catalog)
		if err != nil {
			return nil, err
		}
		if pin.Units, err = s.quoteCatalogUnits(ctx, *pin, items); err != nil {
			return nil, err
		}
		bought, err := s.purchaseTermsOf(ctx, "project_purchase_terms", project.ID)
		if err != nil {
			return nil, err
		}
		units, err := s.quoteUnitPrices(ctx, *pin, items, bought, retail)
		if err != nil {
			return nil, err
		}
		sale := domain.NewProjectRetailSale(project, retail.Currency, units)
		if sale.Total == nil {
			sale.Missing = missingLivePrices(project, catalog, retail.Currency, units)
		}
		return sale, nil
	})
}

// liveQuoteItems has one unit of each line, as its quote would price it. The
// line stands for the units it does not have yet.
func (s *PostgresStore) liveQuoteItems(ctx context.Context, project domain.Project, catalog domain.Catalog) ([]CreateQuoteRevisionItemCommand, error) {
	opened, err := s.linesQuotedWithOpenings(ctx, project.ID)
	if err != nil {
		return nil, err
	}
	opening, instances, err := s.liveOpening(ctx, project, catalog)
	if err != nil {
		return nil, err
	}
	for line, ids := range instances {
		for _, id := range ids {
			opened[line] = opened[line] || opening.hasDemand(id)
		}
	}
	modules := make(map[string]domain.Module, len(catalog.Modules))
	for _, module := range catalog.Modules {
		modules[module.ID] = module
	}
	defaults := maps.Clone(project.ProjectLevelChoices)
	dropUnknownLevelChoices(defaults, catalog)
	items := make([]CreateQuoteRevisionItemCommand, 0, len(project.Items))
	for _, line := range project.Items {
		module := modules[line.ModuleID]
		base, err := quotedBase(project, line, module, catalog)
		if err != nil {
			return nil, err
		}
		items = append(items, CreateQuoteRevisionItemCommand{FurnitureInstanceID: line.ID, QuoteLineID: line.ID, FurnitureDefinitionID: line.ModuleID,
			Parameters: line.Parameters, MaterialChoices: engine.EffectiveOptionChoices(line.OptionChoices, defaults), InnerEdits: line.InnerEdits,
			PricingContext: &base, PricedDims: pricedDims(line, module), ExtraHardware: opened[line.ID]})
	}
	return items, nil
}

// linesQuotedWithOpenings are the lines whose last quote charges hardware of
// the design.
func (s *PostgresStore) linesQuotedWithOpenings(ctx context.Context, projectID string) (map[string]bool, error) {
	rows, err := s.db(ctx).Query(ctx, `
		SELECT opening->>'quoteLineId'
		  FROM (SELECT commercial_snapshot FROM quote_revisions WHERE project_id = $1 ORDER BY revision_number DESC LIMIT 1) latest
		 CROSS JOIN LATERAL jsonb_array_elements(latest.commercial_snapshot->'openingBom') opening`, projectID)
	if err != nil {
		return nil, err
	}
	ids, err := pgx.CollectRows(rows, pgx.RowTo[string])
	out := make(map[string]bool, len(ids))
	for _, id := range ids {
		out[id] = true
	}
	return out, err
}
