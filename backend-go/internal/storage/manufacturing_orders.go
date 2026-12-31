package storage

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgconn"

	"github.com/tiagofur/muebles-backend/internal/domain"
)

// Contrato: pedidos de fabricación (#456). Only the two workshops of an order
// read it, and only the functions of the migration write it.

var (
	ErrManufacturingOrderCursorInvalid = errors.New("invalid manufacturing order cursor")
	// ErrManufacturingOrderFactory: the relationship does not allow it now.
	ErrManufacturingOrderFactory = errors.New("the relationship does not allow this order")
)

type ManufacturingOrderQuery struct {
	// Sides the person may read, at least one.
	Sides []domain.ManufacturingOrderSide
	// Open or closed; both when empty.
	State          string
	ProjectID      string
	RelationshipID string
	Cursor         string
	Limit          int
}

type ManufacturingOrderPage struct {
	Items      []domain.ManufacturingOrder
	NextCursor string
}

// ManufacturingOrderMoveCommand is one step. QuoteRevisionID and RequestedDate
// only come with the answer to a question.
type ManufacturingOrderMoveCommand struct {
	OrderID         string
	ExpectedVersion int64
	To              domain.ManufacturingOrderStatus
	Note            string
	QuoteRevisionID string
	RequestedDate   *time.Time
	// CommittedDate only comes with a schedule.
	CommittedDate *time.Time
}

// A store that does not follow the progress does not learn from the list that
// its order was completed.
const manufacturingOrderClosed = `(o.status IN ('rejected', 'cancelled') OR (o.status = 'completed'
	AND (o.manufacturing_organization_id = app_current_organization_id() OR 'manufacturing_order:view_status' = ANY (r.capabilities))))`

// The orders are chosen before their details are read: a page of a factory with
// thousands costs what the page does.
const manufacturingOrderSelect = `
	SELECT o.id, o.project_id, p.name, o.relationship_id, o.sales_organization_id, store.name, o.manufacturing_organization_id, factory.name,
	       o.status, o.version, o.submission_number, q.status <> 'accepted', o.created_at, o.updated_at, COALESCE(last.note, ''),
	       o.committed_date, 'manufacturing_order:view_status' = ANY (o.capabilities), COALESCE(said.version, 0), said.created_at, COALESCE(said.note, '')
	  FROM (SELECT o.*, r.capabilities
	          FROM manufacturing_orders o
	          JOIN organization_relationships r ON r.id = o.relationship_id
	         WHERE app_current_organization_id() IN (o.sales_organization_id, o.manufacturing_organization_id) %s) o
	  JOIN projects p ON p.id = o.project_id
	  JOIN organizations store ON store.id = o.sales_organization_id
	  JOIN organizations factory ON factory.id = o.manufacturing_organization_id
	  JOIN manufacturing_order_submissions s ON s.order_id = o.id AND s.number = o.submission_number
	  JOIN quote_revisions q ON q.id = s.quote_revision_id
	  LEFT JOIN manufacturing_order_events said ON said.order_id = o.id AND said.to_status = 'accepted'
	  JOIN manufacturing_order_events last ON last.order_id = o.id AND last.version = o.version
	 ORDER BY o.created_at DESC, o.id DESC`

// manufacturingOrders reads the orders with their last submission, or with all
// of them and the conversation.
func (s *PostgresStore) manufacturingOrders(ctx context.Context, whole bool, where string, args ...any) ([]domain.ManufacturingOrder, error) {
	rows, err := s.db(ctx).Query(ctx, fmt.Sprintf(manufacturingOrderSelect, where), args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out, ids, index := []domain.ManufacturingOrder{}, []string{}, map[string]int{}
	for rows.Next() {
		var o domain.ManufacturingOrder
		if err := rows.Scan(&o.ID, &o.ProjectID, &o.ProjectName, &o.RelationshipID, &o.StoreID, &o.StoreName, &o.FactoryID, &o.FactoryName,
			&o.Status, &o.Version, &o.Current.Number, &o.QuoteReplaced, &o.CreatedAt, &o.UpdatedAt, &o.LastNote,
			&o.CommittedDate, &o.ProgressShared, &o.AcceptedVersion, &o.AcceptedAt, &o.AcceptedNote); err != nil {
			return nil, err
		}
		index[o.ID] = len(out)
		out, ids = append(out, o), append(ids, o.ID)
	}
	if err := rows.Err(); err != nil || len(out) == 0 {
		return out, err
	}

	items := map[string][]domain.ManufacturingOrderItem{}
	units, err := s.db(ctx).Query(ctx, `
		SELECT i.order_id || ':' || i.submission_number, i.furniture_instance_id, i.product_id, i.product_code, i.product_name, i.source_version, i.price::float8
		  FROM manufacturing_order_items i JOIN manufacturing_orders o ON o.id = i.order_id
		 WHERE i.order_id = ANY($1) AND ($2 OR i.submission_number = o.submission_number)
		 ORDER BY i.product_code, i.furniture_instance_id`, ids, whole)
	if err != nil {
		return nil, err
	}
	defer units.Close()
	for units.Next() {
		var key string
		var item domain.ManufacturingOrderItem
		if err := units.Scan(&key, &item.FurnitureInstanceID, &item.ProductID, &item.ProductCode, &item.ProductName, &item.SourceVersion, &item.Price); err != nil {
			return nil, err
		}
		items[key] = append(items[key], item)
	}
	if err := units.Err(); err != nil {
		return nil, err
	}

	sent, err := s.db(ctx).Query(ctx, `
		SELECT s.order_id, s.number, s.quote_revision_id, q.revision_number, s.catalog_publication_id, s.catalog_version, s.price_policy_id, s.price_version,
		       s.currency, s.tax_included, s.visible_to_sellers, s.total::float8, s.requested_date, COALESCE(s.note, ''), s.submitted_by_name, s.submitted_at
		  FROM manufacturing_order_submissions s
		  JOIN manufacturing_orders o ON o.id = s.order_id
		  JOIN quote_revisions q ON q.id = s.quote_revision_id
		 WHERE s.order_id = ANY($1) AND ($2 OR s.number = o.submission_number)
		 ORDER BY s.order_id, s.number`, ids, whole)
	if err != nil {
		return nil, err
	}
	defer sent.Close()
	for sent.Next() {
		var id string
		var v domain.ManufacturingOrderSubmission
		if err := sent.Scan(&id, &v.Number, &v.QuoteRevisionID, &v.QuoteRevisionNumber, &v.CatalogPublicationID, &v.CatalogVersion, &v.PricePolicyID, &v.PriceVersion,
			&v.Currency, &v.TaxIncluded, &v.VisibleToSellers, &v.Total, &v.RequestedDate, &v.Note, &v.SubmittedBy, &v.SubmittedAt); err != nil {
			return nil, err
		}
		v.Items = items[fmt.Sprintf("%s:%d", id, v.Number)]
		order := &out[index[id]]
		if v.Number == order.Current.Number {
			order.Current = v
		}
		if whole {
			order.Submissions = append(order.Submissions, v)
		}
	}
	if err := sent.Err(); err != nil || !whole {
		return out, err
	}

	told, err := s.db(ctx).Query(ctx, `
		SELECT order_id, version, COALESCE(from_status, ''), to_status, submission_number, COALESCE(note, ''),
		       CASE acting_organization_id WHEN manufacturing_organization_id THEN 'factory' ELSE 'store' END, created_at, committed_date
		  FROM manufacturing_order_events WHERE order_id = ANY($1) ORDER BY order_id, version`, ids)
	if err != nil {
		return nil, err
	}
	defer told.Close()
	for told.Next() {
		var id string
		var v domain.ManufacturingOrderEvent
		if err := told.Scan(&id, &v.Version, &v.From, &v.To, &v.SubmissionNumber, &v.Note, &v.By, &v.At, &v.CommittedDate); err != nil {
			return nil, err
		}
		out[index[id]].Events = append(out[index[id]].Events, v)
	}
	return out, told.Err()
}

func (s *PostgresStore) ListManufacturingOrders(ctx context.Context, q ManufacturingOrderQuery) (*ManufacturingOrderPage, error) {
	return runInTenantTx(s, ctx, func(ctx context.Context) (*ManufacturingOrderPage, error) {
		where, args := "", []any{q.Limit + 1}
		add := func(sql string, values ...any) {
			for _, value := range values {
				args = append(args, value)
				sql = strings.Replace(sql, "?", fmt.Sprintf("$%d", len(args)), 1)
			}
			where += " AND " + sql
		}
		sides := []string{}
		for _, side := range q.Sides {
			sides = append(sides, string(side))
		}
		add("CASE o.manufacturing_organization_id WHEN app_current_organization_id() THEN 'factory' ELSE 'store' END = ANY(?)", sides)
		switch q.State {
		case "open":
			add("NOT " + manufacturingOrderClosed)
		case "closed":
			add(manufacturingOrderClosed)
		}
		if q.ProjectID != "" {
			add("o.project_id = ?", q.ProjectID)
		}
		if q.RelationshipID != "" {
			add("o.relationship_id = ?", q.RelationshipID)
		}
		if q.Cursor != "" {
			at, id, err := decodeAuditCursor(q.Cursor)
			if err != nil {
				return nil, ErrManufacturingOrderCursorInvalid
			}
			add("(o.created_at, o.id) < (?, ?::uuid)", at, id)
		}
		items, err := s.manufacturingOrders(ctx, false, where+" ORDER BY o.created_at DESC, o.id DESC LIMIT $1", args...)
		if err != nil {
			return nil, err
		}
		page := &ManufacturingOrderPage{Items: items}
		if len(items) > q.Limit {
			page.Items = items[:q.Limit]
			page.NextCursor = encodeAuditCursor(items[q.Limit-1].CreatedAt, items[q.Limit-1].ID)
		}
		return page, nil
	})
}

type ProjectWithoutOrderPage struct {
	Items      []domain.ProjectWithoutOrder
	NextCursor string
}

// ListProjectsWithoutOrder lists for the factory what stores sold or released
// and never ordered. A project still being quoted, lost or cancelled is not one.
func (s *PostgresStore) ListProjectsWithoutOrder(ctx context.Context, cursor string, limit int) (*ProjectWithoutOrderPage, error) {
	return runInTenantTx(s, ctx, func(ctx context.Context) (*ProjectWithoutOrderPage, error) {
		var before *time.Time
		var beforeID *string
		if cursor != "" {
			at, id, err := decodeAuditCursor(cursor)
			if err != nil {
				return nil, ErrManufacturingOrderCursorInvalid
			}
			before, beforeID = &at, &id
		}
		rows, err := s.db(ctx).Query(ctx, `
			SELECT p.id, p.name, store.id, store.name, COALESCE(q.revision_number, 0), c.quote_revision_id IS NOT NULL, released.at, p.created_at
			  FROM projects p
			  JOIN organizations store ON store.id = p.sales_organization_id
			  LEFT JOIN quote_revisions q ON q.project_id = p.id AND q.status = 'accepted'
			  LEFT JOIN quote_revision_catalogs c ON c.quote_revision_id = q.id AND c.factory_organization_id = p.manufacturing_organization_id
			  LEFT JOIN LATERAL (SELECT max(r.released_at) AS at FROM production_releases r WHERE r.project_id = p.id) released ON TRUE
			 WHERE p.manufacturing_organization_id = app_current_organization_id() AND p.sales_organization_id <> p.manufacturing_organization_id
			   AND NOT EXISTS (SELECT 1 FROM manufacturing_orders o WHERE o.project_id = p.id)
			   AND COALESCE(p.commercial_status, '') NOT IN ('lost', 'cancelled')
			   AND (q.id IS NOT NULL OR released.at IS NOT NULL OR p.commercial_status = 'won' OR p.status = 'accepted')
			   AND ($2::timestamptz IS NULL OR (p.created_at, p.id) < ($2, $3::uuid))
			 ORDER BY p.created_at DESC, p.id DESC LIMIT $1`, limit+1, before, beforeID)
		if err != nil {
			return nil, err
		}
		defer rows.Close()
		page := &ProjectWithoutOrderPage{Items: []domain.ProjectWithoutOrder{}}
		for rows.Next() {
			var p domain.ProjectWithoutOrder
			if err := rows.Scan(&p.ProjectID, &p.ProjectName, &p.StoreID, &p.StoreName, &p.QuoteRevisionNumber, &p.UsesFactoryCatalog, &p.ReleasedAt, &p.CreatedAt); err != nil {
				return nil, err
			}
			page.Items = append(page.Items, p)
		}
		if len(page.Items) > limit {
			page.Items = page.Items[:limit]
			page.NextCursor = encodeAuditCursor(page.Items[limit-1].CreatedAt, page.Items[limit-1].ProjectID)
		}
		return page, rows.Err()
	})
}

func (s *PostgresStore) GetManufacturingOrder(ctx context.Context, id string) (*domain.ManufacturingOrder, error) {
	return runInTenantTx(s, ctx, func(ctx context.Context) (*domain.ManufacturingOrder, error) {
		items, err := s.manufacturingOrders(ctx, true, " AND o.id = $1", id)
		if err != nil {
			return nil, err
		}
		if len(items) == 0 {
			return nil, domain.ErrManufacturingOrderNotFound
		}
		return &items[0], nil
	})
}

// CheckManufacturingOrderQuote says why a quote of the store cannot be ordered,
// with the furniture that stops it.
func (s *PostgresStore) CheckManufacturingOrderQuote(ctx context.Context, relationshipID, quoteRevisionID string) error {
	_, err := runInTenantTx(s, ctx, func(ctx context.Context) (struct{}, error) {
		none := struct{}{}
		var accepted, complete bool
		err := s.db(ctx).QueryRow(ctx, `
			SELECT COALESCE(bool_or(q.status = 'accepted'), FALSE),
			       COALESCE(bool_or(c.relationship_id = $2 AND p.purchase_policy_id IS NOT NULL), FALSE)
			  FROM quote_revisions q
			  LEFT JOIN quote_revision_catalogs c ON c.quote_revision_id = q.id
			  LEFT JOIN quote_revision_prices p ON p.quote_revision_id = q.id
			 WHERE q.id = $1 AND q.organization_id = app_current_organization_id()`, quoteRevisionID, relationshipID).Scan(&accepted, &complete)
		if err != nil {
			return none, err
		}
		if !accepted {
			return none, domain.ErrManufacturingOrderQuote
		}
		if !complete {
			return none, &domain.ManufacturingOrderNotReadyError{}
		}
		rows, err := s.db(ctx).Query(ctx, `
			SELECT unit.furniture_instance_id, COALESCE(m.name, ''), CASE WHEN used.product_id IS NULL THEN 'not_in_catalog' ELSE COALESCE(i.purchase_missing, 'no_purchase_price') END
			  FROM quote_revision_items unit
			  LEFT JOIN quote_revision_catalog_items used USING (quote_revision_id, furniture_instance_id)
			  LEFT JOIN quote_revision_price_items i USING (quote_revision_id, furniture_instance_id)
			  LEFT JOIN modules m ON m.id = unit.furniture_definition_id
			 WHERE unit.quote_revision_id = $1 AND unit.lifecycle_status = 'active' AND (used.product_id IS NULL OR i.purchase_price IS NULL)
			 ORDER BY 2, 1`, quoteRevisionID)
		if err != nil {
			return none, err
		}
		defer rows.Close()
		stopped := &domain.ManufacturingOrderNotReadyError{}
		for rows.Next() {
			var unit domain.ManufacturingOrderBlocker
			if err := rows.Scan(&unit.FurnitureInstanceID, &unit.Name, &unit.Reason); err != nil {
				return none, err
			}
			stopped.Units = append(stopped.Units, unit)
		}
		if err := rows.Err(); err != nil || len(stopped.Units) == 0 {
			return none, err
		}
		return none, stopped
	})
	return err
}

// SubmitManufacturingOrder gives an accepted quote to the factory of its project.
func (s *PostgresStore) SubmitManufacturingOrder(ctx context.Context, relationshipID, quoteRevisionID string, requestedDate *time.Time, note string) (*domain.ManufacturingOrder, error) {
	return runInTenantTx(s, ctx, func(ctx context.Context) (*domain.ManufacturingOrder, error) {
		var id string
		if err := s.db(ctx).QueryRow(ctx, `SELECT submit_manufacturing_order($1, $2, $3::date, $4)`,
			relationshipID, quoteRevisionID, requestedDate, note).Scan(&id); err != nil {
			return nil, manufacturingOrderError(err)
		}
		return s.GetManufacturingOrder(ctx, id)
	})
}

func (s *PostgresStore) MoveManufacturingOrder(ctx context.Context, cmd ManufacturingOrderMoveCommand) (*domain.ManufacturingOrder, error) {
	return runInTenantTx(s, ctx, func(ctx context.Context) (*domain.ManufacturingOrder, error) {
		if _, err := s.db(ctx).Exec(ctx, `SELECT move_manufacturing_order($1, $2, $3, $4, NULLIF($5, '')::uuid, $6::date, $7::date)`,
			cmd.OrderID, cmd.ExpectedVersion, string(cmd.To), cmd.Note, cmd.QuoteRevisionID, cmd.RequestedDate, cmd.CommittedDate); err != nil {
			err = manufacturingOrderError(err)
			if errors.Is(err, domain.ErrManufacturingOrderQuote) && cmd.To == domain.ManufacturingOrderAccepted {
				err = domain.ErrManufacturingOrderQuoteReplaced
			}
			return nil, err
		}
		return s.GetManufacturingOrder(ctx, cmd.OrderID)
	})
}

func manufacturingOrderError(err error) error {
	var refused *pgconn.PgError
	if !errors.As(err, &refused) {
		return err
	}
	switch refused.ConstraintName {
	case "manufacturing_orders_one_live":
		return domain.ErrManufacturingOrderExists
	case "manufacturing_orders_quote":
		return domain.ErrManufacturingOrderQuote
	case "manufacturing_orders_units":
		return &domain.ManufacturingOrderNotReadyError{}
	case "manufacturing_orders_version":
		return ErrVersionConflict
	case "manufacturing_orders_status":
		return domain.ErrManufacturingOrderStatusConflict
	case "manufacturing_orders_note", "manufacturing_orders_date":
		return domain.ErrInvalidManufacturingOrder
	case "manufacturing_orders_factory":
		return ErrManufacturingOrderFactory
	case "manufacturing_orders_actor":
		return domain.ErrManufacturingOrderDenied
	}
	return err
}
