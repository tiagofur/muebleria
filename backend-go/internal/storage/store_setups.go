package storage

import (
	"context"

	"github.com/jackc/pgx/v5"

	"github.com/tiagofur/muebles-backend/internal/domain"
)

// ListStoreSetups answers the open relationships between factories and stores
// of the active organization, by the name of the other side (#459).
func (s *PostgresStore) ListStoreSetups(ctx context.Context) ([]domain.StoreSetup, error) {
	return runInTenantTx(s, ctx, func(ctx context.Context) ([]domain.StoreSetup, error) {
		rows, err := s.db(ctx).Query(ctx, `SELECT relationship_id, store_id, store_name, factory_id, factory_name, can_enter, invited, usable, team_joined, team_invited,
			published, subscribed, product_count, linked_count, purchase_current, purchase_scheduled, priced_count, sellable_count, retail_current, retail_scheduled, costs_withheld
			FROM store_setups()`)
		if err != nil {
			return nil, err
		}
		return pgx.CollectRows(rows, func(row pgx.CollectableRow) (domain.StoreSetup, error) {
			var out domain.StoreSetup
			err := row.Scan(&out.RelationshipID, &out.StoreID, &out.StoreName, &out.FactoryID, &out.FactoryName, &out.CanEnter, &out.Invited, &out.Usable, &out.TeamJoined, &out.TeamInvited,
				&out.Published, &out.Subscribed, &out.Products, &out.Linked, &out.PurchaseCurrent, &out.PurchaseScheduled, &out.Priced, &out.Sellable, &out.RetailCurrent, &out.RetailScheduled, &out.CostsWithheld)
			return out, err
		})
	})
}
