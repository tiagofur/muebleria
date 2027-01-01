package storage

import (
	"context"

	"github.com/jackc/pgx/v5"

	"github.com/tiagofur/muebles-backend/internal/domain"
)

// The stores of the active factory: with an open relationship, or with orders
// that still count after it ended. One row per store, whatever relationships it had.
const salesNetworkPartners = `
	WITH here AS (
		SELECT NOW() - make_interval(days => $1) AS since,
		       -- The day is over where the factory is.
		       (NOW() AT TIME ZONE COALESCE((SELECT w.time_zone FROM workshop_settings w WHERE w.organization_id = app_current_organization_id()), 'America/Mexico_City'))::date AS today
	), mine AS (
		SELECT DISTINCT ON (store_id) *
		  FROM (SELECT CASE r.type WHEN 'sales_channel' THEN r.target_organization_id ELSE r.source_organization_id END AS store_id,
		               CASE WHEN r.status = 'active' AND r.valid_to <= NOW() THEN 'expired' ELSE r.status END AS status, r.id
		          FROM organization_relationships r
		         WHERE (r.type = 'sales_channel' AND r.source_organization_id = app_current_organization_id())
		            OR (r.type = 'manufacturer' AND r.target_organization_id = app_current_organization_id())) r
		 ORDER BY store_id, array_position(ARRAY['active', 'suspended', 'expired', 'invited', 'terminated'], status), id
	), orders AS (
		SELECT o.sales_organization_id AS store_id,
		       count(*) FILTER (WHERE o.status IN ('submitted', 'resubmitted', 'factory_review')) AS needs_answer,
		       count(*) FILTER (WHERE o.status = 'accepted') AS needs_date,
		       count(*) FILTER (WHERE o.status = 'clarification_required') AS waits_store,
		       count(*) FILTER (WHERE o.status IN ('scheduled', 'in_production', 'ready_to_ship')) AS underway,
		       count(*) FILTER (WHERE o.status IN ('scheduled', 'in_production') AND o.committed_date < here.today) AS late,
		       min(s.submitted_at) FILTER (WHERE o.status IN ('submitted', 'resubmitted', 'factory_review')) AS oldest,
		       count(*) FILTER (WHERE o.created_at >= here.since) AS received,
		       count(*) FILTER (WHERE o.created_at >= here.since AND o.status IN ('accepted', 'scheduled', 'in_production', 'ready_to_ship', 'completed')) AS accepted,
		       count(*) FILTER (WHERE o.created_at >= here.since AND o.status = 'rejected') AS rejected,
		       count(*) FILTER (WHERE o.created_at >= here.since AND o.status = 'cancelled') AS cancelled,
		       count(*) FILTER (WHERE o.created_at >= here.since AND o.status IN ('submitted', 'resubmitted', 'factory_review', 'clarification_required')) AS pending,
		       count(*) FILTER (WHERE o.created_at >= here.since AND o.status IN ('accepted', 'scheduled', 'in_production', 'ready_to_ship', 'completed') AND s.total IS NULL) AS without_total,
		       max(o.updated_at) AS moved
		  FROM manufacturing_orders o
		  JOIN manufacturing_order_submissions s ON s.order_id = o.id AND s.number = o.submission_number
		 CROSS JOIN here
		 WHERE o.manufacturing_organization_id = app_current_organization_id()
		 GROUP BY 1
	), answers AS (
		-- What the store takes to answer a question does not count.
		SELECT e.sales_organization_id AS store_id, count(*) AS total, sum(EXTRACT(EPOCH FROM e.created_at - s.submitted_at))::float8 AS seconds
		  FROM manufacturing_order_events e
		  JOIN manufacturing_order_submissions s ON s.order_id = e.order_id AND s.number = e.submission_number
		 WHERE e.manufacturing_organization_id = app_current_organization_id() AND e.created_at >= NOW() - make_interval(days => $1)
		   AND e.from_status = 'factory_review' AND e.to_status IN ('accepted', 'rejected', 'clarification_required')
		 GROUP BY 1
	), installations AS (
		SELECT i.sales_organization_id AS store_id,
		       count(*) FILTER (WHERE i.status = 'planning') AS unassigned, count(*) FILTER (WHERE i.status = 'assigned') AS unanswered,
		       count(*) FILTER (WHERE i.status = 'accepted' AND COALESCE(i.scheduled_to, i.scheduled_from) >= here.today) AS scheduled
		  FROM installation_orders i CROSS JOIN here
		 WHERE i.manufacturing_organization_id = app_current_organization_id() AND i.sales_organization_id <> i.manufacturing_organization_id
		 GROUP BY 1
	)
	SELECT mine.store_id, store.name, mine.status, COALESCE(used.version, 0),
	       COALESCE((SELECT max(c.version) FROM catalog_publications c WHERE c.organization_id = app_current_organization_id() AND c.status = 'published'), 0),
	       COALESCE(o.needs_answer, 0), COALESCE(o.needs_date, 0), COALESCE(o.waits_store, 0), COALESCE(o.underway, 0), COALESCE(o.late, 0), o.oldest,
	       COALESCE(o.received, 0), COALESCE(o.accepted, 0), COALESCE(o.rejected, 0), COALESCE(o.cancelled, 0), COALESCE(o.pending, 0), COALESCE(o.without_total, 0), o.moved,
	       COALESCE(a.total, 0), COALESCE(a.seconds, 0), COALESCE(i.unassigned, 0), COALESCE(i.unanswered, 0), COALESCE(i.scheduled, 0)
	  FROM mine
	  JOIN organizations store ON store.id = mine.store_id
	  LEFT JOIN orders o USING (store_id)
	  LEFT JOIN answers a USING (store_id)
	  LEFT JOIN installations i USING (store_id)
	  LEFT JOIN LATERAL (
		SELECT max(c.version) AS version
		  FROM store_catalog_subscriptions s JOIN catalog_publications c ON c.id = s.current_publication_id
		 WHERE s.store_organization_id = mine.store_id AND s.factory_organization_id = app_current_organization_id() AND s.status = 'active') used ON TRUE
	 WHERE mine.status <> 'terminated' OR o.needs_answer + o.needs_date + o.waits_store + o.underway + o.received > 0 OR a.total > 0
	 ORDER BY store.name, mine.store_id`

// ListSalesNetwork answers the stores of the active factory with their figures
// (#459). A workshop that manufactures for nobody has none.
func (s *PostgresStore) ListSalesNetwork(ctx context.Context, days int) ([]domain.SalesNetworkPartner, error) {
	return runInTenantTx(s, ctx, func(ctx context.Context) ([]domain.SalesNetworkPartner, error) {
		rows, err := s.db(ctx).Query(ctx, salesNetworkPartners, days)
		if err != nil {
			return nil, err
		}
		index := map[string]int{}
		partners, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (domain.SalesNetworkPartner, error) {
			var p domain.SalesNetworkPartner
			err := row.Scan(&p.StoreID, &p.StoreName, &p.Status, &p.CatalogVersion, &p.LatestCatalogVersion,
				&p.NeedsAnswer, &p.NeedsDate, &p.WaitsStore, &p.Underway, &p.Late, &p.OldestUnanswered,
				&p.Received, &p.Accepted, &p.Rejected, &p.Cancelled, &p.Pending, &p.WithoutTotal, &p.LastActivity,
				&p.Answers, &p.AnswerSeconds, &p.InstallationsUnassigned, &p.InstallationsUnanswered, &p.InstallationsScheduled)
			index[p.StoreID] = len(index)
			return p, err
		})
		if err != nil || len(partners) == 0 {
			return partners, err
		}

		setups, err := s.ListStoreSetups(ctx)
		if err != nil {
			return nil, err
		}
		for _, setup := range setups {
			if at, ok := index[setup.StoreID]; ok && setup.Ready() {
				partners[at].Ready = true
			}
		}

		rows, err = s.db(ctx).Query(ctx, `
			SELECT o.sales_organization_id, s.currency, s.tax_included, sum(s.total)::float8, count(*)
			  FROM manufacturing_orders o
			  JOIN manufacturing_order_submissions s ON s.order_id = o.id AND s.number = o.submission_number
			 WHERE o.manufacturing_organization_id = app_current_organization_id() AND o.created_at >= NOW() - make_interval(days => $1)
			   AND o.status IN ('accepted', 'scheduled', 'in_production', 'ready_to_ship', 'completed') AND s.total IS NOT NULL
			 GROUP BY 1, 2, 3 ORDER BY 1, 5 DESC, 2, 3`, days)
		if err != nil {
			return nil, err
		}
		defer rows.Close()
		for rows.Next() {
			var store string
			var amount domain.SalesNetworkAmount
			if err := rows.Scan(&store, &amount.Currency, &amount.TaxIncluded, &amount.Total, &amount.Orders); err != nil {
				return nil, err
			}
			if at, ok := index[store]; ok {
				partners[at].Amounts = append(partners[at].Amounts, amount)
			}
		}
		return partners, rows.Err()
	})
}
