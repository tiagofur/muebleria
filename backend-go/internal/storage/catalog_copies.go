package storage

import (
	"context"
	"errors"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"github.com/tiagofur/muebles-backend/internal/domain"
)

// Contrato: qué mueble copiado de la tienda es cuál de su fábrica (#454).

// ErrCatalogCopyProductTaken: another copy already is this product.
var ErrCatalogCopyProductTaken = errors.New("another copy is already this product")

// MatchStoreCatalogRecipes compares recipes of the store with products of a
// version it may read. A product that is missing in the answer is not said.
func (s *PostgresStore) MatchStoreCatalogRecipes(ctx context.Context, publicationID string, productIDs, fingerprints []string) ([]*bool, error) {
	return runInTenantTx(s, ctx, func(ctx context.Context) ([]*bool, error) {
		out := make([]*bool, len(productIDs))
		rows, err := s.db(ctx).Query(ctx, `SELECT item_index, matches FROM store_catalog_recipe_matches($1, $2::uuid[], $3::text[])`, publicationID, productIDs, fingerprints)
		if err != nil {
			return nil, err
		}
		defer rows.Close()
		for rows.Next() {
			var index int
			var matches *bool
			if err := rows.Scan(&index, &matches); err != nil {
				return nil, err
			}
			out[index-1] = matches
		}
		return out, rows.Err()
	})
}

// ListStoreCatalogCopyDecisions returns what the store of the session decided
// about its copies of one factory, by furniture.
func (s *PostgresStore) ListStoreCatalogCopyDecisions(ctx context.Context, factoryID string) (map[string]domain.StoreCatalogCopyDecision, error) {
	return runInTenantTx(s, ctx, func(ctx context.Context) (map[string]domain.StoreCatalogCopyDecision, error) {
		rows, err := s.db(ctx).Query(ctx, `SELECT module_id, decision, COALESCE(product_id::text, ''), version FROM store_catalog_copies WHERE factory_organization_id = $1`, factoryID)
		if err != nil {
			return nil, err
		}
		defer rows.Close()
		out := map[string]domain.StoreCatalogCopyDecision{}
		for rows.Next() {
			var item domain.StoreCatalogCopyDecision
			if err := rows.Scan(&item.ModuleID, &item.Decision, &item.ProductID, &item.Version); err != nil {
				return nil, err
			}
			out[item.ModuleID] = item
		}
		return out, rows.Err()
	})
}

// SaveStoreCatalogCopyDecisions keeps all the decisions or none.
func (s *PostgresStore) SaveStoreCatalogCopyDecisions(ctx context.Context, factoryID, publicationID string, decisions []domain.StoreCatalogCopyDecision) error {
	_, err := runInTenantTx(s, ctx, func(ctx context.Context) (struct{}, error) {
		// First what frees a product, so that one request can move it.
		for _, linking := range []bool{false, true} {
			for _, item := range decisions {
				if (item.Decision == domain.CatalogCopyLinked) != linking {
					continue
				}
				if err := s.saveStoreCatalogCopyDecision(ctx, factoryID, publicationID, item); err != nil {
					return struct{}{}, err
				}
			}
		}
		return struct{}{}, nil
	})
	return err
}

func (s *PostgresStore) saveStoreCatalogCopyDecision(ctx context.Context, factoryID, publicationID string, item domain.StoreCatalogCopyDecision) error {
	args := []any{item.ModuleID, factoryID, item.Decision, item.ProductID, publicationID}
	// Two people may decide the same copy for the first time at once.
	sql := `INSERT INTO store_catalog_copies (store_organization_id, module_id, factory_organization_id, decision, product_id, publication_id)
		VALUES (app_current_organization_id(), $1, $2, $3, NULLIF($4, '')::uuid, $5)
		ON CONFLICT (store_organization_id, factory_organization_id, module_id) DO NOTHING`
	if item.Version > 0 {
		args = append(args, item.Version)
		sql = `UPDATE store_catalog_copies SET decision = $3, product_id = NULLIF($4, '')::uuid, publication_id = $5, version = version + 1
			WHERE store_organization_id = app_current_organization_id() AND module_id = $1 AND factory_organization_id = $2 AND version = $6`
	}
	tag, err := s.db(ctx).Exec(ctx, sql, args...)
	var pgErr *pgconn.PgError
	switch {
	case errors.As(err, &pgErr) && pgErr.ConstraintName == "store_catalog_copies_product":
		return ErrCatalogCopyProductTaken
	case errors.Is(err, pgx.ErrNoRows) || isSerializationFailure(err):
		return ErrVersionConflict
	case err != nil:
		return err
	case tag.RowsAffected() == 0:
		return ErrVersionConflict
	}
	return nil
}
