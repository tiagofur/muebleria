package storage

import (
	"context"
	"errors"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"github.com/tiagofur/muebles-backend/internal/domain"
)

// Contrato: cómo presenta la tienda los muebles de su fábrica (#454).

var ErrStoreCatalogProductNotFound = errors.New("the store does not have this product")

const storeCatalogOverlayColumns = `product_id, display_name, description, category_name, sort_order, hidden, unavailable,
	retail_price::float8, COALESCE(retail_currency, ''), notes, updated_at, version`

func scanStoreCatalogOverlay(row pgx.Row) (*domain.StoreCatalogOverlay, error) {
	var out domain.StoreCatalogOverlay
	err := row.Scan(&out.ProductID, &out.DisplayName, &out.Description, &out.CategoryName, &out.SortOrder, &out.Hidden, &out.Unavailable,
		&out.RetailPrice, &out.RetailCurrency, &out.Notes, &out.UpdatedAt, &out.Version)
	return &out, err
}

// ListStoreCatalogOverlays returns what the store of the session says of the
// products of one factory, by product.
func (s *PostgresStore) ListStoreCatalogOverlays(ctx context.Context, factoryID string) (map[string]domain.StoreCatalogOverlay, error) {
	return runInTenantTx(s, ctx, func(ctx context.Context) (map[string]domain.StoreCatalogOverlay, error) {
		rows, err := s.db(ctx).Query(ctx, `SELECT `+storeCatalogOverlayColumns+` FROM store_catalog_overlays WHERE factory_organization_id = $1`, factoryID)
		if err != nil {
			return nil, err
		}
		defer rows.Close()
		out := map[string]domain.StoreCatalogOverlay{}
		for rows.Next() {
			overlay, err := scanStoreCatalogOverlay(rows)
			if err != nil {
				return nil, err
			}
			out[overlay.ProductID] = *overlay
		}
		return out, rows.Err()
	})
}

// SaveStoreCatalogOverlay replaces what the store says of a product.
// expectedVersion is 0 when it said nothing.
func (s *PostgresStore) SaveStoreCatalogOverlay(ctx context.Context, factoryID string, overlay domain.StoreCatalogOverlay, expectedVersion int64) (*domain.StoreCatalogOverlay, error) {
	return runInTenantTx(s, ctx, func(ctx context.Context) (*domain.StoreCatalogOverlay, error) {
		args := []any{factoryID, overlay.ProductID, overlay.DisplayName, overlay.Description, overlay.CategoryName, overlay.SortOrder,
			overlay.Hidden, overlay.Unavailable, overlay.RetailPrice, overlay.RetailCurrency, overlay.Notes}
		sql := `INSERT INTO store_catalog_overlays (store_organization_id, factory_organization_id, product_id, display_name, description,
				category_name, sort_order, hidden, unavailable, retail_price, retail_currency, notes)
			VALUES (app_current_organization_id(), $1, $2, $3, $4, $5, $6, $7, $8, $9::float8::numeric(14, 2), NULLIF($10, ''), $11)
			ON CONFLICT DO NOTHING RETURNING ` + storeCatalogOverlayColumns
		if expectedVersion > 0 {
			args = append(args, expectedVersion)
			sql = `UPDATE store_catalog_overlays SET display_name = $3, description = $4, category_name = $5, sort_order = $6, hidden = $7,
				unavailable = $8, retail_price = $9::float8::numeric(14, 2), retail_currency = NULLIF($10, ''), notes = $11, version = version + 1
				WHERE store_organization_id = app_current_organization_id() AND factory_organization_id = $1 AND product_id = $2 AND version = $12
				RETURNING ` + storeCatalogOverlayColumns
		}
		out, err := scanStoreCatalogOverlay(s.db(ctx).QueryRow(ctx, sql, args...))
		var pgErr *pgconn.PgError
		switch {
		case errors.Is(err, pgx.ErrNoRows):
			return nil, ErrVersionConflict
		case errors.As(err, &pgErr) && pgErr.ConstraintName == "store_catalog_overlay_product":
			return nil, ErrStoreCatalogProductNotFound
		case err != nil:
			return nil, err
		}
		return out, nil
	})
}
