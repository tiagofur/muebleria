package storage

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"

	"github.com/jackc/pgx/v5"

	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/domain/engine"
)

// Contrato: catálogo de la fábrica con el que se hizo una cotización de tienda
// (#454). Se escribe junto con la revisión y nunca después.

// pinQuoteRevisionCatalog records the version of the factory's catalog the
// store uses now and which published product each unit is. A workshop that
// manufactures its own, and a store without a subscription, record nothing.
// A unit that is not a product of the version never stops the quote: it says why.
// It returns nil when it recorded nothing.
func (s *PostgresStore) pinQuoteRevisionCatalog(ctx context.Context, revision domain.QuoteRevision, items []CreateQuoteRevisionItemCommand) (*domain.QuoteCatalog, error) {
	// An update of the store waits for the quote, and the other way round.
	pin, err := s.catalogOfProject(ctx, revision.ProjectID, "FOR SHARE OF s")
	if err != nil || pin == nil {
		return nil, err
	}
	units, err := s.quoteCatalogUnits(ctx, *pin, items)
	if err != nil {
		return nil, err
	}
	if _, err := s.db(ctx).Exec(ctx, `
		INSERT INTO quote_revision_catalogs (quote_revision_id, project_id, organization_id, factory_organization_id, relationship_id, subscription_id, publication_id)
		VALUES ($1, $2, $3, $4, $5, $6, $7)`,
		revision.ID, revision.ProjectID, revision.OrganizationID, pin.FactoryOrganizationID, pin.RelationshipID, pin.SubscriptionID, pin.PublicationID); err != nil {
		return nil, fmt.Errorf("quote catalog: %w", err)
	}
	for _, unit := range units {
		options, err := json.Marshal(unit.Options)
		if err != nil {
			return nil, err
		}
		if _, err := s.db(ctx).Exec(ctx, `
			INSERT INTO quote_revision_catalog_items (quote_revision_id, furniture_instance_id, project_id, organization_id, publication_id, unpinned_reason, product_id, options)
			VALUES ($1, $2, $3, $4, $5, NULLIF($6, ''), NULLIF($7, '')::uuid, $8)`,
			revision.ID, unit.FurnitureInstanceID, revision.ProjectID, revision.OrganizationID, pin.PublicationID, string(unit.Reason), unit.ProductID, options); err != nil {
			return nil, fmt.Errorf("quote catalog unit %s: %w", unit.FurnitureInstanceID, err)
		}
	}
	pin.Units = units
	return pin, nil
}

// catalogOfProject is the catalog the store quotes a project with, or nil.
func (s *PostgresStore) catalogOfProject(ctx context.Context, projectID, lock string) (*domain.QuoteCatalog, error) {
	var pin domain.QuoteCatalog
	err := s.db(ctx).QueryRow(ctx, `
		SELECT s.id, s.relationship_id, s.factory_organization_id, s.current_publication_id
		  FROM store_catalog_subscriptions s
		  JOIN projects p ON p.manufacturing_organization_id = s.factory_organization_id AND p.organization_id = s.store_organization_id
		 WHERE p.id = $1 AND s.store_organization_id = app_current_organization_id() AND s.status = 'active'
		 ORDER BY (s.relationship_id = p.manufacturing_relationship_id) DESC NULLS LAST, s.created_at DESC, s.id
		 LIMIT 1 `+lock, projectID).Scan(&pin.SubscriptionID, &pin.RelationshipID, &pin.FactoryOrganizationID, &pin.PublicationID)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &pin, nil
}

func (s *PostgresStore) quoteCatalogUnits(ctx context.Context, pin domain.QuoteCatalog, items []CreateQuoteRevisionItemCommand) ([]domain.QuoteCatalogUnit, error) {
	published, err := s.GetStoreCatalogContent(ctx, pin.PublicationID)
	if err != nil {
		return nil, err
	}
	products := make(map[string]domain.CatalogPublicationItem, len(published.Items))
	for _, item := range published.Items {
		products[item.Product.ProductID] = item
	}
	decisions, err := s.ListStoreCatalogCopyDecisions(ctx, pin.FactoryOrganizationID)
	if err != nil {
		return nil, err
	}
	// Only the linked furniture has something to compare.
	moduleIDs := []string{}
	for _, item := range items {
		if decisions[item.FurnitureDefinitionID].Decision == domain.CatalogCopyLinked && !slices.Contains(moduleIDs, item.FurnitureDefinitionID) {
			moduleIDs = append(moduleIDs, item.FurnitureDefinitionID)
		}
	}
	var mine domain.CatalogPublicationContent
	linkable := map[string]bool{}
	if len(moduleIDs) > 0 {
		catalog, err := s.GetFullCatalog(ctx)
		if err != nil {
			return nil, err
		}
		if mine, _, err = engine.BuildCatalogPublication(catalog, moduleIDs); err != nil {
			return nil, err
		}
		productIDs, recipes := make([]string, len(mine.Items)), make([]string, len(mine.Items))
		for i, item := range mine.Items {
			productIDs[i], recipes[i] = decisions[item.Product.ProductID].ProductID, item.RecipeFingerprint
		}
		matches, err := s.MatchStoreCatalogRecipes(ctx, pin.PublicationID, productIDs, recipes)
		if err != nil {
			return nil, err
		}
		for i, item := range mine.Items {
			if product, ok := products[productIDs[i]]; ok {
				class, _ := domain.CompareCatalogCopy(mine, item, *published, product, matches[i])
				linkable[item.Product.ProductID] = class.Linkable()
			}
		}
	}
	units := make([]domain.QuoteCatalogUnit, 0, len(items))
	for _, item := range items {
		unit := domain.QuoteCatalogUnit{FurnitureInstanceID: item.FurnitureInstanceID, Options: []domain.QuoteCatalogOption{}}
		decision := decisions[item.FurnitureDefinitionID]
		product, isPublished := products[decision.ProductID]
		switch {
		case decision.Decision == domain.CatalogCopyOwn:
			unit.Reason = domain.QuoteCatalogOwnProduct
		case decision.Decision != domain.CatalogCopyLinked:
			unit.Reason = domain.QuoteCatalogNotLinked
		case !isPublished:
			unit.Reason = domain.QuoteCatalogProductNotPublished
		case !linkable[item.FurnitureDefinitionID]:
			unit.Reason = domain.QuoteCatalogCopyChanged
		default:
			if options, ok := domain.PublishedQuoteOptions(mine.Manifest, published.Manifest, product.Product, item.MaterialChoices); ok {
				unit.ProductID, unit.Options = decision.ProductID, options
			} else {
				unit.Reason = domain.QuoteCatalogOptionNotPublished
			}
		}
		units = append(units, unit)
	}
	return units, nil
}

// quoteRevisionCatalogs reads what each revision was made with. A revision
// that is missing was made without the catalog of a factory.
func (s *PostgresStore) quoteRevisionCatalogs(ctx context.Context, revisionIDs []string) (map[string]*domain.QuoteCatalog, error) {
	out := map[string]*domain.QuoteCatalog{}
	rows, err := s.db(ctx).Query(ctx, `
		SELECT quote_revision_id, factory_organization_id, relationship_id, subscription_id, publication_id, catalog_version
		  FROM quote_revision_catalogs WHERE quote_revision_id = ANY($1)`, revisionIDs)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var id string
		catalog := domain.QuoteCatalog{Units: []domain.QuoteCatalogUnit{}}
		if err := rows.Scan(&id, &catalog.FactoryOrganizationID, &catalog.RelationshipID, &catalog.SubscriptionID, &catalog.PublicationID, &catalog.CatalogVersion); err != nil {
			return nil, err
		}
		out[id] = &catalog
	}
	if err := rows.Err(); err != nil || len(out) == 0 {
		return out, err
	}
	units, err := s.db(ctx).Query(ctx, `
		SELECT quote_revision_id, furniture_instance_id, COALESCE(unpinned_reason, ''), COALESCE(product_id::text, ''), COALESCE(source_version, 0), COALESCE(checksum, ''), options
		  FROM quote_revision_catalog_items WHERE quote_revision_id = ANY($1) ORDER BY quote_revision_id, furniture_instance_id`, revisionIDs)
	if err != nil {
		return nil, err
	}
	defer units.Close()
	for units.Next() {
		var id string
		var unit domain.QuoteCatalogUnit
		var options []byte
		if err := units.Scan(&id, &unit.FurnitureInstanceID, &unit.Reason, &unit.ProductID, &unit.SourceVersion, &unit.Checksum, &options); err != nil {
			return nil, err
		}
		if err := json.Unmarshal(options, &unit.Options); err != nil {
			return nil, fmt.Errorf("%w: catalog options of %s", domain.ErrInvalidRevisionSnapshot, unit.FurnitureInstanceID)
		}
		if catalog, ok := out[id]; ok {
			catalog.Units = append(catalog.Units, unit)
		}
	}
	return out, units.Err()
}
