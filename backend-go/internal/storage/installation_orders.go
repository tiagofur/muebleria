package storage

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgconn"

	"github.com/tiagofur/muebles-backend/internal/audit"
	"github.com/tiagofur/muebles-backend/internal/domain"
)

// Contrato: qué taller instala cada obra (#457). La base escribe por
// create_installation_order y move_installation_order, y por nada más.

var ErrInstallationOrderCursorInvalid = errors.New("invalid installation order cursor")

type InstallationOrderQuery struct {
	ProjectID string
	// State is "open", "closed" or empty.
	State string
	// Side is "assigner", "installer" or empty.
	Side   string
	Cursor string
	Limit  int
}

type InstallationOrderPage struct {
	Items      []domain.InstallationOrder
	NextCursor string
}

// InstallationOrderPlanInput is what the installer is asked to do, and when.
type InstallationOrderPlanInput struct {
	ServiceScope  string
	ScheduledFrom *time.Time
	ScheduledTo   *time.Time
}

type InstallationOrderCreateCommand struct {
	InstallationOrderPlanInput
	ProjectID      string
	Installer      domain.InstallationInstaller
	RelationshipID string
	Note           string
}

type InstallationOrderMoveCommand struct {
	InstallationOrderPlanInput
	OrderID         string
	ExpectedVersion int64
	Action          domain.InstallationOrderAction
	Installer       domain.InstallationInstaller
	RelationshipID  string
	Note            string
}

func (s *PostgresStore) installationOrders(ctx context.Context, whole bool, where string, args ...any) ([]domain.InstallationOrder, error) {
	rows, err := s.db(ctx).Query(ctx, `
		WITH page AS MATERIALIZED (
			SELECT o.* FROM installation_orders o
			 WHERE app_current_organization_id() IN (o.sales_organization_id, o.manufacturing_organization_id, o.installer_organization_id)`+where+`
		)
		SELECT o.id, o.project_id, n.project_name, o.sales_organization_id, n.seller_name, COALESCE(n.manufacturer_id::text, ''), COALESCE(n.manufacturer_name, ''),
		       o.assigning_organization_id, COALESCE(o.installer_organization_id::text, ''), COALESCE(n.installer_name, ''),
		       COALESCE(o.relationship_id::text, ''), COALESCE(o.manufacturing_order_id::text, ''), o.status, COALESCE(o.service_scope, ''),
		       o.scheduled_from, o.scheduled_to, o.version, o.created_at, o.updated_at
		  FROM page o
		  JOIN installation_order_names(ARRAY(SELECT id FROM page)) n ON n.order_id = o.id
		 ORDER BY o.created_at DESC, o.id DESC`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out, ids, index := []domain.InstallationOrder{}, []string{}, map[string]int{}
	for rows.Next() {
		var o domain.InstallationOrder
		var manufacturer, installer domain.InstallationOrderParty
		if err := rows.Scan(&o.ID, &o.ProjectID, &o.ProjectName, &o.Seller.ID, &o.Seller.Name, &manufacturer.ID, &manufacturer.Name,
			&o.AssigningID, &installer.ID, &installer.Name, &o.RelationshipID, &o.ManufacturingOrderID, &o.Status, &o.ServiceScope,
			&o.ScheduledFrom, &o.ScheduledTo, &o.Version, &o.CreatedAt, &o.UpdatedAt); err != nil {
			return nil, err
		}
		if manufacturer.ID != "" {
			o.Manufacturer = &manufacturer
		}
		if installer.ID != "" {
			o.Installer = &installer
		}
		index[o.ID] = len(out)
		out, ids = append(out, o), append(ids, o.ID)
	}
	if err := rows.Err(); err != nil || !whole || len(out) == 0 {
		return out, err
	}
	events, err := s.db(ctx).Query(ctx, `
		SELECT order_id, version, action, COALESCE(from_status, ''), to_status, COALESCE(note, ''), created_at
		  FROM installation_order_events WHERE order_id = ANY($1) ORDER BY order_id, version`, ids)
	if err != nil {
		return nil, err
	}
	defer events.Close()
	for events.Next() {
		var id string
		var e domain.InstallationOrderEvent
		if err := events.Scan(&id, &e.Version, &e.Action, &e.From, &e.To, &e.Note, &e.At); err != nil {
			return nil, err
		}
		out[index[id]].Events = append(out[index[id]].Events, e)
	}
	return out, events.Err()
}

func (s *PostgresStore) ListInstallationOrders(ctx context.Context, q InstallationOrderQuery) (*InstallationOrderPage, error) {
	return runInTenantTx(s, ctx, func(ctx context.Context) (*InstallationOrderPage, error) {
		where, args := "", []any{q.Limit + 1}
		add := func(sql string, values ...any) {
			for _, value := range values {
				args = append(args, value)
				sql = strings.Replace(sql, "?", fmt.Sprintf("$%d", len(args)), 1)
			}
			where += " AND " + sql
		}
		switch q.State {
		case "open":
			add("o.status <> 'cancelled'")
		case "closed":
			add("o.status = 'cancelled'")
		}
		switch q.Side {
		case "assigner":
			add("o.assigning_organization_id = app_current_organization_id()")
		case "installer":
			add("o.installer_organization_id = app_current_organization_id()")
		}
		if q.ProjectID != "" {
			add("o.project_id = ?", q.ProjectID)
		}
		if q.Cursor != "" {
			at, id, err := decodeAuditCursor(q.Cursor)
			if err != nil {
				return nil, ErrInstallationOrderCursorInvalid
			}
			add("(o.created_at, o.id) < (?, ?::uuid)", at, id)
		}
		items, err := s.installationOrders(ctx, false, where+" ORDER BY o.created_at DESC, o.id DESC LIMIT $1", args...)
		if err != nil {
			return nil, err
		}
		page := &InstallationOrderPage{Items: items}
		if len(items) > q.Limit {
			page.Items = items[:q.Limit]
			page.NextCursor = encodeAuditCursor(items[q.Limit-1].CreatedAt, items[q.Limit-1].ID)
		}
		return page, nil
	})
}

func (s *PostgresStore) GetInstallationOrder(ctx context.Context, id string) (*domain.InstallationOrder, error) {
	return runInTenantTx(s, ctx, func(ctx context.Context) (*domain.InstallationOrder, error) {
		items, err := s.installationOrders(ctx, true, " AND o.id = $1", id)
		if err != nil {
			return nil, err
		}
		if len(items) == 0 {
			return nil, domain.ErrInstallationOrderNotFound
		}
		return &items[0], nil
	})
}

func (s *PostgresStore) CreateInstallationOrder(ctx context.Context, cmd InstallationOrderCreateCommand) (*domain.InstallationOrder, error) {
	return runInTenantTx(s, ctx, func(ctx context.Context) (*domain.InstallationOrder, error) {
		var id string
		if err := s.db(ctx).QueryRow(ctx, `SELECT create_installation_order($1, $2, NULLIF($3, '')::uuid, $4, $5::date, $6::date, $7)`,
			cmd.ProjectID, string(cmd.Installer), cmd.RelationshipID, cmd.ServiceScope, cmd.ScheduledFrom, cmd.ScheduledTo, cmd.Note).Scan(&id); err != nil {
			return nil, installationOrderError(err)
		}
		return s.GetInstallationOrder(ctx, id)
	})
}

// MoveInstallationOrder takes a step. left is true, and there is no order, when a
// workshop from outside the project gave the work back: it no longer reads it.
func (s *PostgresStore) MoveInstallationOrder(ctx context.Context, cmd InstallationOrderMoveCommand) (order *domain.InstallationOrder, left bool, err error) {
	order, err = runInTenantTx(s, ctx, func(ctx context.Context) (*domain.InstallationOrder, error) {
		if _, err := s.db(ctx).Exec(ctx, `SELECT move_installation_order($1, $2, $3, NULLIF($4, ''), NULLIF($5, '')::uuid, $6, $7::date, $8::date, $9)`,
			cmd.OrderID, cmd.ExpectedVersion, string(cmd.Action), string(cmd.Installer), cmd.RelationshipID,
			cmd.ServiceScope, cmd.ScheduledFrom, cmd.ScheduledTo, cmd.Note); err != nil {
			return nil, installationOrderError(err)
		}
		moved, err := s.GetInstallationOrder(ctx, cmd.OrderID)
		if errors.Is(err, domain.ErrInstallationOrderNotFound) && cmd.Action == domain.InstallationOrderDecline {
			left = true
			return nil, nil
		}
		return moved, err
	})
	return order, left, err
}

// RecordInstallationAudit leaves the evidence of the last step in the workshops
// it was about: the acting one writes its own, with the address it came from.
func (s *PostgresStore) RecordInstallationAudit(ctx context.Context, orderID string, event SecurityAuditEvent) error {
	details, _, err := audit.Encode(event.EventType, event.Details)
	if err != nil {
		return err
	}
	_, err = runInTenantTx(s, ctx, func(ctx context.Context) (struct{}, error) {
		if err := s.InsertSecurityAuditEvent(ctx, event); err != nil {
			return struct{}{}, err
		}
		_, err := s.db(ctx).Exec(ctx, `SELECT record_installation_audit($1, $2, $3, $4::jsonb)`, orderID, event.EventType, event.RequestID, details)
		return struct{}{}, err
	})
	return err
}

func installationOrderError(err error) error {
	var refused *pgconn.PgError
	if !errors.As(err, &refused) {
		return err
	}
	switch refused.ConstraintName {
	case "installation_orders_one_live":
		return domain.ErrInstallationOrderExists
	case "installation_orders_project":
		return domain.ErrInstallationOrderNotFound
	case "installation_orders_actor":
		return domain.ErrInstallationOrderDenied
	case "installation_orders_not_ready":
		return domain.ErrInstallationOrderNotReady
	case "installation_orders_installer":
		return domain.ErrInstallationOrderInstaller
	case "installation_orders_open_visits":
		return domain.ErrInstallationOrderOpenVisits
	case "installation_orders_status":
		return domain.ErrInstallationOrderStatusConflict
	case "installation_orders_version":
		return ErrVersionConflict
	case "installation_work_charge":
		return domain.ErrInstallationByAnother
	case "installation_work_closed":
		return domain.ErrInstallationWorkClosed
	case "installation_work_units":
		return domain.ErrInstallationUnitsNotReady
	case "installation_orders_note":
		return domain.ErrInvalidInstallationOrder
	}
	return err
}
