package storage

import (
	"context"
	"errors"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"github.com/tiagofur/muebles-backend/internal/domain"
)

// Contrato: quitar los costos de la fábrica a una tienda que ya existía (#455).
// The factory never reads the rows of the store: two functions answer and act.

var (
	// ErrStoreCostsNotReady: something changed since the review and blocks it.
	ErrStoreCostsNotReady = errors.New("the store is not ready to lose the costs")
	// ErrStoreCostsChanged: the furniture without a price is not what the person confirmed.
	ErrStoreCostsChanged = errors.New("the furniture without a price changed")
)

func (s *PostgresStore) ReviewStoreCatalogCosts(ctx context.Context, relationshipID string) (*domain.StoreCostsReview, error) {
	return runInTenantTx(s, ctx, func(ctx context.Context) (*domain.StoreCostsReview, error) {
		var out domain.StoreCostsReview
		err := s.db(ctx).QueryRow(ctx, `SELECT copied, withheld, usable, priced, store_ready, cost_count, furniture_count, priced_furniture_count
			FROM store_catalog_costs_review($1)`, relationshipID).
			Scan(&out.Copied, &out.Withheld, &out.Usable, &out.Priced, &out.StoreReady, &out.CostCount, &out.Furniture, &out.WithPrice)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, ErrRelationshipNotFound
		}
		if err != nil {
			return nil, err
		}
		return &out, nil
	})
}

// RemoveStoreCatalogCosts cannot be undone. The database checks everything again.
func (s *PostgresStore) RemoveStoreCatalogCosts(ctx context.Context, relationshipID string, unpriced int64) (removed int64, err error) {
	return runInTenantTx(s, ctx, func(ctx context.Context) (int64, error) {
		var removed int64
		err := s.db(ctx).QueryRow(ctx, `SELECT remove_store_catalog_costs($1, $2)`, relationshipID, unpriced).Scan(&removed)
		var refused *pgconn.PgError
		if errors.As(err, &refused) {
			switch refused.ConstraintName {
			case "store_catalog_costs_ready":
				return 0, ErrStoreCostsNotReady
			case "store_catalog_costs_seen":
				return 0, ErrStoreCostsChanged
			}
		}
		return removed, err
	})
}
