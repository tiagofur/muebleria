package storage

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"

	"github.com/jackc/pgx/v5/pgconn"

	"github.com/tiagofur/muebles-backend/internal/domain"
)

// Contrato: precios de compra de cada tienda (#455). The factory reads its
// rows; a store only reaches the function that gives it its own prices.

// ErrPartnerPriceBookUnavailable is the answer for a price book that is not
// active, is over or belongs to somebody else.
var ErrPartnerPriceBookUnavailable = errors.New("this price book is not on offer")

type PartnerPricePolicyQuery struct {
	RelationshipID string
	Cursor         string
	Limit          int
}

// PartnerPricePolicyPage is one page, newest first.
type PartnerPricePolicyPage struct {
	Items      []domain.PartnerPricePolicy
	NextCursor string
}

func (s *PostgresStore) ListPartnerPricePolicies(ctx context.Context, q PartnerPricePolicyQuery) (*PartnerPricePolicyPage, error) {
	return runInTenantTx(s, ctx, func(ctx context.Context) (*PartnerPricePolicyPage, error) {
		where, args := []string{"p.factory_organization_id = $1"}, []any{OrgFromCtx(ctx)}
		arg := func(value any) string {
			args = append(args, value)
			return fmt.Sprintf("$%d", len(args))
		}
		if q.RelationshipID != "" {
			where = append(where, "p.relationship_id = "+arg(q.RelationshipID))
		}
		if q.Cursor != "" {
			at, id, err := decodeAuditCursor(q.Cursor)
			if err != nil {
				return nil, ErrFactoryPriceBookCursorInvalid
			}
			where = append(where, "(p.created_at, p.id) < ("+arg(at)+", "+arg(id)+"::uuid)")
		}
		items, err := s.partnerPricePolicies(ctx, strings.Join(where, " AND ")+" ORDER BY p.created_at DESC, p.id DESC LIMIT "+arg(q.Limit+1), args...)
		if err != nil {
			return nil, err
		}
		page := &PartnerPricePolicyPage{Items: items}
		if len(items) > q.Limit {
			page.Items = items[:q.Limit]
			page.NextCursor = encodeAuditCursor(items[q.Limit-1].CreatedAt, items[q.Limit-1].ID)
		}
		return page, nil
	})
}

func (s *PostgresStore) partnerPricePolicies(ctx context.Context, where string, args ...any) ([]domain.PartnerPricePolicy, error) {
	// The last version already started rules; a later one waits for its date.
	rows, err := s.db(ctx).Query(ctx, `
		SELECT p.id, p.relationship_id, p.version, COALESCE(p.price_book_id::text, ''), COALESCE(b.name, ''), COALESCE(b.version, 0),
		       p.discount_percent::float8, p.minimum_markup_percent::float8, p.payment_terms, p.tax_included, p.visible_to_sellers,
		       p.effective_from, jsonb_array_length(p.prices), p.created_at,
		       CASE WHEN p.version = COALESCE(ruling.version, 0) THEN 'in_force'
		            WHEN p.version > COALESCE(ruling.version, 0) THEN 'scheduled' ELSE 'replaced' END
		  FROM partner_price_policies p
		  LEFT JOIN factory_price_books b ON b.id = p.price_book_id
		  LEFT JOIN LATERAL (SELECT max(version) AS version FROM partner_price_policies r
		                      WHERE r.relationship_id = p.relationship_id AND r.effective_from <= NOW()) ruling ON TRUE
		 WHERE `+where, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items, relationshipIDs := []domain.PartnerPricePolicy{}, []string{}
	for rows.Next() {
		var item domain.PartnerPricePolicy
		if err := rows.Scan(&item.ID, &item.Relationship.ID, &item.Version, &item.PriceBookID, &item.PriceBookName, &item.PriceBookVersion,
			&item.DiscountPercent, &item.MinimumMarkupPercent, &item.PaymentTerms, &item.TaxIncluded, &item.VisibleToSellers,
			&item.EffectiveFrom, &item.ProductCount, &item.CreatedAt, &item.State); err != nil {
			return nil, err
		}
		items, relationshipIDs = append(items, item), append(relationshipIDs, item.Relationship.ID)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	rows.Close()
	relationships, err := s.relationshipsByID(ctx, relationshipIDs)
	if err != nil {
		return nil, err
	}
	for i := range items {
		items[i].Relationship = relationships[items[i].Relationship.ID]
	}
	return items, nil
}

// CreatePartnerPricePolicy adds the version after expectedVersion. The database
// refuses it when another one arrived first or the price book is not on offer.
func (s *PostgresStore) CreatePartnerPricePolicy(ctx context.Context, relationship domain.OrganizationRelationship, terms domain.PartnerPriceTerms,
	prices []domain.PartnerPrice, expectedVersion int64,
) (*domain.PartnerPricePolicy, error) {
	raw, err := json.Marshal(prices)
	if err != nil {
		return nil, err
	}
	return runInTenantTx(s, ctx, func(ctx context.Context) (*domain.PartnerPricePolicy, error) {
		factory := OrgFromCtx(ctx)
		var id string
		err := s.db(ctx).QueryRow(ctx, `
			INSERT INTO partner_price_policies (factory_organization_id, store_organization_id, relationship_id, version, price_book_id,
				discount_percent, minimum_markup_percent, payment_terms, tax_included, visible_to_sellers, prices, effective_from)
			VALUES ($1, $2, $3, $4, NULLIF($5, '')::uuid, $6, $7, $8, $9, $10, $11::jsonb, COALESCE($12, NOW())) RETURNING id`,
			factory, relationship.Counterparty(factory).ID, relationship.ID, expectedVersion+1, terms.PriceBookID,
			terms.DiscountPercent, terms.MinimumMarkupPercent, terms.PaymentTerms, terms.TaxIncluded, terms.VisibleToSellers, raw, terms.EffectiveFrom).Scan(&id)
		var refused *pgconn.PgError
		if errors.As(err, &refused) {
			switch refused.ConstraintName {
			case "partner_price_policies_number":
				return nil, ErrVersionConflict
			case "partner_price_book_offered":
				return nil, ErrPartnerPriceBookUnavailable
			}
		}
		if err != nil {
			return nil, err
		}
		items, err := s.partnerPricePolicies(ctx, "p.id = $1", id)
		if err != nil {
			return nil, err
		}
		if len(items) != 1 {
			return nil, errors.New("the new prices of the store are not visible")
		}
		return &items[0], nil
	})
}

// ListStorePrices is what the active store pays now, by factory.
func (s *PostgresStore) ListStorePrices(ctx context.Context) ([]domain.StorePriceList, error) {
	return runInTenantTx(s, ctx, func(ctx context.Context) ([]domain.StorePriceList, error) {
		rows, err := s.db(ctx).Query(ctx, `SELECT relationship_id, policy_id, version, effective_from, valid_to, currency, tax_included,
			payment_terms, visible_to_sellers, prices FROM store_partner_prices()`)
		if err != nil {
			return nil, err
		}
		defer rows.Close()
		out, relationshipIDs := []domain.StorePriceList{}, []string{}
		for rows.Next() {
			var item domain.StorePriceList
			var prices []byte
			if err := rows.Scan(&item.Relationship.ID, &item.PolicyID, &item.Version, &item.EffectiveFrom, &item.ValidTo, &item.Currency, &item.TaxIncluded,
				&item.PaymentTerms, &item.VisibleToSellers, &prices); err != nil {
				return nil, err
			}
			if err := json.Unmarshal(prices, &item.Prices); err != nil {
				return nil, fmt.Errorf("store prices: %w", err)
			}
			out, relationshipIDs = append(out, item), append(relationshipIDs, item.Relationship.ID)
		}
		if err := rows.Err(); err != nil {
			return nil, err
		}
		rows.Close()
		relationships, err := s.relationshipsByID(ctx, relationshipIDs)
		if err != nil {
			return nil, err
		}
		for i := range out {
			out[i].Relationship = relationships[out[i].Relationship.ID]
		}
		return out, nil
	})
}
