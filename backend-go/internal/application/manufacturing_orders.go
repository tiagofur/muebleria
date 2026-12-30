package application

import (
	"context"
	"errors"
	"time"

	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/storage"
)

// Contrato: comandos del pedido de una tienda a su fábrica (#456). Cada cambio
// queda en el historial de los dos talleres, en la misma transacción.

type ManufacturingOrderStore interface {
	RelationshipStore
	ListManufacturingOrders(context.Context, storage.ManufacturingOrderQuery) (*storage.ManufacturingOrderPage, error)
	GetManufacturingOrder(context.Context, string) (*domain.ManufacturingOrder, error)
	ListProjectsWithoutOrder(ctx context.Context, cursor string, limit int) (*storage.ProjectWithoutOrderPage, error)
	CheckManufacturingOrderQuote(ctx context.Context, relationshipID, quoteRevisionID string) error
	SubmitManufacturingOrder(ctx context.Context, relationshipID, quoteRevisionID string, requestedDate *time.Time, note string) (*domain.ManufacturingOrder, error)
	InsertSecurityAuditEvent(context.Context, storage.SecurityAuditEvent) error
	MoveManufacturingOrder(context.Context, storage.ManufacturingOrderMoveCommand) (*domain.ManufacturingOrder, error)
}

type ManufacturingOrderActor struct {
	RelationshipActor
	Roles []domain.UserRole
}

type SubmitManufacturingOrderCommand struct {
	ManufacturingOrderActor
	RelationshipID  string
	QuoteRevisionID string
	// RequestedDate is when the store would like it; it commits nobody.
	RequestedDate *time.Time
	Note          string
}

type ManufacturingOrderCommand struct {
	ManufacturingOrderActor
	OrderID         string
	ExpectedVersion int64
	Action          domain.ManufacturingOrderAction
	Note            string
	QuoteRevisionID string
	RequestedDate   *time.Time
	CommittedDate   *time.Time
}

type ManufacturingOrderService struct {
	store         ManufacturingOrderStore
	relationships *RelationshipService
}

func NewManufacturingOrderService(store ManufacturingOrderStore) *ManufacturingOrderService {
	return &ManufacturingOrderService{store: store, relationships: NewRelationshipService(store)}
}

// List shows the orders of the sides the person may read.
func (s *ManufacturingOrderService) List(ctx context.Context, actor ManufacturingOrderActor, q storage.ManufacturingOrderQuery) (*storage.ManufacturingOrderPage, error) {
	sides := q.Sides
	if len(sides) == 0 {
		sides = []domain.ManufacturingOrderSide{domain.ManufacturingOrderStore, domain.ManufacturingOrderFactory}
	}
	q.Sides = nil
	for _, side := range sides {
		if domain.AnyRole(actor.Roles, side.CanRead) {
			q.Sides = append(q.Sides, side)
		}
	}
	if len(q.Sides) == 0 {
		return nil, domain.ErrManufacturingOrderDenied
	}
	var page *storage.ManufacturingOrderPage
	err := s.store.WithinTenantTx(ctx, tenantOf(ctx, actor.RelationshipActor), func(ctx context.Context) error {
		var err error
		page, err = s.store.ListManufacturingOrders(ctx, q)
		return err
	})
	if err != nil {
		return nil, err
	}
	for i, item := range page.Items {
		page.Items[i] = item.ForReader(item.SideOf(actor.OrganizationID), actor.Roles)
	}
	return page, nil
}

// WithoutOrder reports to the factory the projects its stores never ordered.
func (s *ManufacturingOrderService) WithoutOrder(ctx context.Context, actor ManufacturingOrderActor, cursor string, limit int) (*storage.ProjectWithoutOrderPage, error) {
	if !domain.AnyRole(actor.Roles, domain.ManufacturingOrderFactory.CanRead) {
		return nil, domain.ErrManufacturingOrderDenied
	}
	var page *storage.ProjectWithoutOrderPage
	err := s.store.WithinTenantTx(ctx, tenantOf(ctx, actor.RelationshipActor), func(ctx context.Context) error {
		var err error
		page, err = s.store.ListProjectsWithoutOrder(ctx, cursor, limit)
		return err
	})
	return page, err
}

func (s *ManufacturingOrderService) Get(ctx context.Context, actor ManufacturingOrderActor, id string) (*domain.ManufacturingOrder, error) {
	var out *domain.ManufacturingOrder
	err := s.store.WithinTenantTx(ctx, tenantOf(ctx, actor.RelationshipActor), func(ctx context.Context) error {
		var err error
		out, err = s.store.GetManufacturingOrder(ctx, id)
		return err
	})
	return readManufacturingOrder(out, err, actor)
}

// readManufacturingOrder gives an order to who may see it, without the prices
// they may not.
func readManufacturingOrder(order *domain.ManufacturingOrder, err error, actor ManufacturingOrderActor) (*domain.ManufacturingOrder, error) {
	if err != nil {
		return nil, err
	}
	side := order.SideOf(actor.OrganizationID)
	if !domain.AnyRole(actor.Roles, side.CanRead) {
		return nil, domain.ErrManufacturingOrderDenied
	}
	out := order.ForReader(side, actor.Roles)
	return &out, nil
}

// Submit gives the accepted quote to the factory. The factory comes from the
// relationship and never from the request.
func (s *ManufacturingOrderService) Submit(ctx context.Context, cmd SubmitManufacturingOrderCommand) (*domain.ManufacturingOrder, error) {
	note, ok := domain.NormalizeManufacturingOrderNote(cmd.Note)
	if !ok {
		return nil, domain.ErrInvalidManufacturingOrder
	}
	if !domain.AnyRole(cmd.Roles, domain.ManufacturingOrderStore.CanMove) {
		return nil, domain.ErrManufacturingOrderDenied
	}
	var out *domain.ManufacturingOrder
	err := s.store.WithinTenantTx(ctx, tenantOf(ctx, cmd.RelationshipActor), func(ctx context.Context) error {
		relationship, err := s.authorize(ctx, cmd.RelationshipActor, cmd.RelationshipID, domain.RelationshipQuoteSubmit)
		if err != nil {
			return err
		}
		if !relationship.Grants(cmd.OrganizationID, domain.RelationshipManufacturingCreate) {
			return ErrFactoryNotAuthorized
		}
		if err := s.store.CheckManufacturingOrderQuote(ctx, cmd.RelationshipID, cmd.QuoteRevisionID); err != nil {
			return err
		}
		if out, err = s.store.SubmitManufacturingOrder(ctx, cmd.RelationshipID, cmd.QuoteRevisionID, cmd.RequestedDate, note); err != nil {
			return err
		}
		return s.record(ctx, cmd.RelationshipActor, *relationship, *out, "submitted", note)
	})
	return readManufacturingOrder(out, factoryRefused(err), cmd.ManufacturingOrderActor)
}

var manufacturingOrderEventNames = map[domain.ManufacturingOrderAction]string{
	domain.ManufacturingOrderStartReview: "review_started", domain.ManufacturingOrderRequestClarification: "clarification_requested",
	domain.ManufacturingOrderRespond: "resubmitted", domain.ManufacturingOrderAccept: "accepted",
	domain.ManufacturingOrderReject: "rejected", domain.ManufacturingOrderCancel: "cancelled",
	domain.ManufacturingOrderSchedule: "scheduled", domain.ManufacturingOrderReschedule: "rescheduled",
	domain.ManufacturingOrderStartProduction: "production_started", domain.ManufacturingOrderMarkReady: "ready", domain.ManufacturingOrderComplete: "completed",
}

// Move is one step of an order that exists.
func (s *ManufacturingOrderService) Move(ctx context.Context, cmd ManufacturingOrderCommand) (*domain.ManufacturingOrder, error) {
	// Both sides cancel, each in its time; what an action needs is the same.
	move, known := domain.ManufacturingOrderMoveOf(cmd.Action, domain.ManufacturingOrderFactory)
	if !known {
		move, known = domain.ManufacturingOrderMoveOf(cmd.Action, domain.ManufacturingOrderStore)
	}
	note, ok := domain.NormalizeManufacturingOrderNote(cmd.Note)
	if !known || !ok || (move.NeedsNote && note == "") || move.NeedsDate != (cmd.CommittedDate != nil) {
		return nil, domain.ErrInvalidManufacturingOrder
	}
	// A day of margin: the server does not know the time zone of the workshop.
	if cmd.CommittedDate != nil && cmd.CommittedDate.Before(time.Now().UTC().AddDate(0, 0, -2)) {
		return nil, domain.ErrInvalidManufacturingOrder
	}
	var out *domain.ManufacturingOrder
	err := s.store.WithinTenantTx(ctx, tenantOf(ctx, cmd.RelationshipActor), func(ctx context.Context) error {
		order, err := s.store.GetManufacturingOrder(ctx, cmd.OrderID)
		if err != nil {
			return err
		}
		side := order.SideOf(cmd.OrganizationID)
		move, ok := domain.ManufacturingOrderMoveOf(cmd.Action, side)
		if !ok || !domain.AnyRole(cmd.Roles, side.CanMove) {
			return domain.ErrManufacturingOrderDenied
		}
		if order.Version != cmd.ExpectedVersion {
			return storage.ErrVersionConflict
		}
		to := move.To
		if to == "" {
			to = order.Status
		}
		var relationship *domain.OrganizationRelationship
		if move.Capability != "" {
			relationship, err = s.authorize(ctx, cmd.RelationshipActor, order.RelationshipID, move.Capability)
		} else {
			relationship, err = s.store.GetOrganizationRelationship(ctx, order.RelationshipID)
		}
		if err != nil {
			return err
		}
		if cmd.Action == domain.ManufacturingOrderRespond && order.Status == domain.ManufacturingOrderClarification {
			if err := s.store.CheckManufacturingOrderQuote(ctx, order.RelationshipID, cmd.QuoteRevisionID); err != nil {
				return err
			}
		}
		if out, err = s.store.MoveManufacturingOrder(ctx, storage.ManufacturingOrderMoveCommand{OrderID: order.ID, ExpectedVersion: cmd.ExpectedVersion,
			To: to, Note: note, QuoteRevisionID: cmd.QuoteRevisionID, RequestedDate: cmd.RequestedDate, CommittedDate: cmd.CommittedDate}); err != nil {
			return err
		}
		return s.record(ctx, cmd.RelationshipActor, *relationship, *out, manufacturingOrderEventNames[cmd.Action], note)
	})
	return readManufacturingOrder(out, factoryRefused(err), cmd.ManufacturingOrderActor)
}

func (s *ManufacturingOrderService) authorize(ctx context.Context, actor RelationshipActor, relationshipID string, capability domain.RelationshipCapability) (*domain.OrganizationRelationship, error) {
	return s.relationships.AuthorizeRelationshipAction(ctx, RelationshipAction{RelationshipActor: actor, RelationshipID: relationshipID, Capability: capability})
}

// factoryRefused answers the same for a relationship that does not exist, is not
// of this workshop or does not allow it: knowing the id of a factory is nothing.
func factoryRefused(err error) error {
	if errors.Is(err, storage.ErrRelationshipNotFound) || errors.Is(err, ErrRelationshipCapabilityDenied) || errors.Is(err, storage.ErrManufacturingOrderFactory) {
		return ErrFactoryNotAuthorized
	}
	return err
}

// record leaves the evidence in both workshops, without prices.
func (s *ManufacturingOrderService) record(ctx context.Context, actor RelationshipActor, relationship domain.OrganizationRelationship,
	order domain.ManufacturingOrder, event, note string,
) error {
	details := relationshipAuditDetails(actor, "", relationship)
	delete(details, "reason")
	if note != "" {
		details["reason"] = note
	}
	details["manufacturing_order_id"], details["project_id"], details["project_name"] = order.ID, order.ProjectID, order.ProjectName
	details["quote_revision_id"], details["quote_revision_number"] = order.Current.QuoteRevisionID, order.Current.QuoteRevisionNumber
	details["submission_number"], details["order_version"], details["order_status"] = order.Current.Number, order.Version, string(order.Status)
	if order.CommittedDate != nil {
		details["committed_date"] = order.CommittedDate.Format(time.DateOnly)
	}
	if order.Status == domain.ManufacturingOrderCancelled && order.AcceptedVersion > 0 && !order.ProgressShared {
		// The number would tell how many steps the store did not see.
		delete(details, "order_version")
	}
	evidence := storage.SecurityAuditEvent{EventType: "relationship_order_" + event,
		ActorUserID: actor.UserID, OrganizationID: actor.OrganizationID, IP: actor.IP, RequestID: actor.RequestID, Details: details}
	if order.Status.Progress() && !order.ProgressShared {
		// The trail does not tell the store what the factory does not share.
		return s.store.InsertSecurityAuditEvent(ctx, evidence)
	}
	return s.store.InsertRelationshipAuditEvent(ctx, relationship.ID, evidence)
}
