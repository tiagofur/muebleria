package storage

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"

	"github.com/jackc/pgx/v5/pgconn"

	"github.com/tiagofur/muebles-backend/internal/domain"
)

// Contrato: precios al público de la tienda (#455). Only the store reads them.

var ErrStoreRetailPolicyCursorInvalid = errors.New("invalid retail policy cursor")

type StoreRetailPolicyQuery struct {
	FactoryID string
	Cursor    string
	Limit     int
}

// StoreRetailPolicyPage is one page, newest first.
type StoreRetailPolicyPage struct {
	Items      []domain.StoreRetailPolicy
	NextCursor string
}

func (s *PostgresStore) ListStoreRetailPolicies(ctx context.Context, q StoreRetailPolicyQuery) (*StoreRetailPolicyPage, error) {
	return runInTenantTx(s, ctx, func(ctx context.Context) (*StoreRetailPolicyPage, error) {
		where, args := "p.factory_organization_id = $1", []any{q.FactoryID, q.Limit + 1}
		if q.Cursor != "" {
			at, id, err := decodeAuditCursor(q.Cursor)
			if err != nil {
				return nil, ErrStoreRetailPolicyCursorInvalid
			}
			where, args = where+" AND (p.created_at, p.id) < ($3, $4::uuid)", append(args, at, id)
		}
		items, err := s.storeRetailPolicies(ctx, where+" ORDER BY p.created_at DESC, p.id DESC LIMIT $2", args...)
		if err != nil {
			return nil, err
		}
		page := &StoreRetailPolicyPage{Items: items}
		if len(items) > q.Limit {
			page.Items = items[:q.Limit]
			page.NextCursor = encodeAuditCursor(items[q.Limit-1].CreatedAt, items[q.Limit-1].ID)
		}
		return page, nil
	})
}

// GetStoreRetailPolicyInForce is the last version already started, or nil.
func (s *PostgresStore) GetStoreRetailPolicyInForce(ctx context.Context, factoryID string) (*domain.StoreRetailPolicy, error) {
	return runInTenantTx(s, ctx, func(ctx context.Context) (*domain.StoreRetailPolicy, error) {
		items, err := s.storeRetailPolicies(ctx, "p.factory_organization_id = $1 AND p.effective_from <= NOW() ORDER BY p.version DESC LIMIT 1", factoryID)
		if err != nil || len(items) == 0 {
			return nil, err
		}
		return &items[0], nil
	})
}

func (s *PostgresStore) storeRetailPolicies(ctx context.Context, where string, args ...any) ([]domain.StoreRetailPolicy, error) {
	rows, err := s.db(ctx).Query(ctx, `
		SELECT p.id, p.factory_organization_id, p.version, p.currency, p.markup_percent::float8, p.products, p.promotions, p.rounding::float8,
		       p.tax_percent::float8, p.tax_included, p.seller_discount_percent::float8, p.manager_discount_percent::float8,
		       p.effective_from, p.created_at,
		       CASE WHEN p.version = COALESCE(ruling.version, 0) THEN 'in_force'
		            WHEN p.version > COALESCE(ruling.version, 0) THEN 'scheduled' ELSE 'replaced' END
		  FROM store_retail_policies p
		  LEFT JOIN LATERAL (SELECT max(version) AS version FROM store_retail_policies r
		                      WHERE r.store_organization_id = p.store_organization_id AND r.factory_organization_id = p.factory_organization_id
		                        AND r.effective_from <= NOW()) ruling ON TRUE
		 WHERE p.store_organization_id = app_current_organization_id() AND `+where, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []domain.StoreRetailPolicy{}
	for rows.Next() {
		var item domain.StoreRetailPolicy
		var products, promotions []byte
		if err := rows.Scan(&item.ID, &item.FactoryID, &item.Version, &item.Currency, &item.MarkupPercent, &products, &promotions, &item.Rounding,
			&item.TaxPercent, &item.TaxIncluded, &item.SellerDiscountPercent, &item.ManagerDiscountPercent,
			&item.EffectiveFrom, &item.CreatedAt, &item.State); err != nil {
			return nil, err
		}
		if err := errors.Join(json.Unmarshal(products, &item.Products), json.Unmarshal(promotions, &item.Promotions)); err != nil {
			return nil, fmt.Errorf("retail policy: %w", err)
		}
		items = append(items, item)
	}
	return items, rows.Err()
}

// CreateStoreRetailPolicy adds the version after expectedVersion. The database
// refuses it when another one arrived first or a product is not of the store.
func (s *PostgresStore) CreateStoreRetailPolicy(ctx context.Context, factoryID string, terms domain.StoreRetailTerms, expectedVersion int64) (*domain.StoreRetailPolicy, error) {
	products, err := json.Marshal(terms.Products)
	if err != nil {
		return nil, err
	}
	promotions, err := json.Marshal(terms.Promotions)
	if err != nil {
		return nil, err
	}
	return runInTenantTx(s, ctx, func(ctx context.Context) (*domain.StoreRetailPolicy, error) {
		var id string
		err := s.db(ctx).QueryRow(ctx, `
			INSERT INTO store_retail_policies (store_organization_id, factory_organization_id, version, currency, markup_percent, products, promotions,
				rounding, tax_percent, tax_included, seller_discount_percent, manager_discount_percent, effective_from)
			VALUES (app_current_organization_id(), $1, $2, $3, $4, $5::jsonb, $6::jsonb, $7::float8::numeric(6, 2), $8, $9, $10, $11, COALESCE($12, NOW())) RETURNING id`,
			factoryID, expectedVersion+1, terms.Currency, terms.MarkupPercent, products, promotions, terms.Rounding,
			terms.TaxPercent, terms.TaxIncluded, terms.SellerDiscountPercent, terms.ManagerDiscountPercent, terms.EffectiveFrom).Scan(&id)
		var refused *pgconn.PgError
		if errors.As(err, &refused) {
			switch refused.ConstraintName {
			case "store_retail_policies_number":
				return nil, ErrVersionConflict
			case "store_retail_policy_product":
				return nil, ErrStoreCatalogProductNotFound
			}
		}
		if err != nil {
			return nil, err
		}
		items, err := s.storeRetailPolicies(ctx, "p.id = $1", id)
		if err != nil {
			return nil, err
		}
		if len(items) != 1 {
			return nil, errors.New("the new retail prices are not visible")
		}
		return &items[0], nil
	})
}

// GetCatalogSubscriptionOf is the catalog a store uses now under a
// relationship.
func (s *PostgresStore) GetCatalogSubscriptionOf(ctx context.Context, relationshipID string) (*domain.StoreCatalogSubscription, error) {
	return runInTenantTx(s, ctx, func(ctx context.Context) (*domain.StoreCatalogSubscription, error) {
		items, err := s.catalogSubscriptions(ctx, "s.relationship_id = $1 AND s.status <> 'ended'", relationshipID)
		if err != nil {
			return nil, err
		}
		if len(items) == 0 {
			return nil, ErrCatalogSubscriptionNotFound
		}
		return &items[0], nil
	})
}
