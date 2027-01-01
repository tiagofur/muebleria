package storage

import (
	"context"
	"errors"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"github.com/tiagofur/muebles-backend/internal/domain"
)

// Contrato: ocultar las recetas de la fábrica a una tienda que ya existía (#454).
// The factory never reads the rows of the store: two functions answer and act.

// ErrStoreRecipesNotReady: something blocks it, or it is already done.
var ErrStoreRecipesNotReady = errors.New("the recipes of the store cannot be withheld now")

func (s *PostgresStore) ReviewStoreCatalogRecipes(ctx context.Context, relationshipID string) (*domain.StoreRecipesReview, error) {
	return runInTenantTx(s, ctx, func(ctx context.Context) (*domain.StoreRecipesReview, error) {
		var out domain.StoreRecipesReview
		err := s.db(ctx).QueryRow(ctx, `SELECT copied, withheld, usable, costs_withheld, own_recipes, furniture_count
			FROM store_catalog_recipes_review($1)`, relationshipID).
			Scan(&out.Copied, &out.Withheld, &out.Usable, &out.CostsWithheld, &out.OwnRecipes, &out.Furniture)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, ErrRelationshipNotFound
		}
		if err != nil {
			return nil, err
		}
		return &out, nil
	})
}

// WithholdStoreCatalogRecipes has no way back. The database checks everything again.
func (s *PostgresStore) WithholdStoreCatalogRecipes(ctx context.Context, relationshipID string) error {
	_, err := runInTenantTx(s, ctx, func(ctx context.Context) (struct{}, error) {
		_, err := s.db(ctx).Exec(ctx, `SELECT withhold_store_catalog_recipes($1)`, relationshipID)
		var refused *pgconn.PgError
		if errors.As(err, &refused) && refused.ConstraintName == "store_catalog_recipes_ready" {
			err = ErrStoreRecipesNotReady
		}
		return struct{}{}, err
	})
	return err
}
