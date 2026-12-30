package application

import (
	"context"
	"time"

	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/storage"
)

// Contrato: comandos sobre qué taller instala una obra (#457). Cada paso queda
// en el historial de los talleres que toca, en la misma transacción.

type InstallationOrderStore interface {
	WithinTenantTx(context.Context, storage.TenantActor, func(context.Context) error) error
	ListInstallationOrders(context.Context, storage.InstallationOrderQuery) (*storage.InstallationOrderPage, error)
	GetInstallationOrder(context.Context, string) (*domain.InstallationOrder, error)
	CreateInstallationOrder(context.Context, storage.InstallationOrderCreateCommand) (*domain.InstallationOrder, error)
	MoveInstallationOrder(context.Context, storage.InstallationOrderMoveCommand) (order *domain.InstallationOrder, left bool, err error)
	GetInstallationWork(ctx context.Context, orderID string) (*domain.InstallationWork, error)
	MutateInstallationWork(ctx context.Context, orderID string, mutate func(*domain.InstallationSnapshot) (*domain.InstallationMutation, error)) (*domain.InstallationWork, error)
	InstallInstallationUnits(ctx context.Context, orderID string, unitIDs []string) (*domain.InstallationWork, error)
	RecordInstallationAudit(ctx context.Context, orderID string, event storage.SecurityAuditEvent) error
}

type InstallationOrderActor struct {
	RelationshipActor
	Roles []domain.UserRole
}

type InstallationOrderService struct{ store InstallationOrderStore }

func NewInstallationOrderService(store InstallationOrderStore) *InstallationOrderService {
	return &InstallationOrderService{store: store}
}

func (s *InstallationOrderService) List(ctx context.Context, actor InstallationOrderActor, q storage.InstallationOrderQuery) (*storage.InstallationOrderPage, error) {
	if !domain.AnyRole(actor.Roles, domain.RoleCanReadInstallationOrders) {
		return nil, domain.ErrInstallationOrderDenied
	}
	var page *storage.InstallationOrderPage
	err := s.store.WithinTenantTx(ctx, tenantOf(ctx, actor.RelationshipActor), func(ctx context.Context) error {
		var err error
		page, err = s.store.ListInstallationOrders(ctx, q)
		return err
	})
	if err != nil {
		return nil, err
	}
	for i, item := range page.Items {
		page.Items[i] = item.ForReader(actor.OrganizationID)
	}
	return page, nil
}

func (s *InstallationOrderService) Get(ctx context.Context, actor InstallationOrderActor, id string) (*domain.InstallationOrder, error) {
	if !domain.AnyRole(actor.Roles, domain.RoleCanReadInstallationOrders) {
		return nil, domain.ErrInstallationOrderDenied
	}
	var out *domain.InstallationOrder
	err := s.store.WithinTenantTx(ctx, tenantOf(ctx, actor.RelationshipActor), func(ctx context.Context) error {
		var err error
		out, err = s.store.GetInstallationOrder(ctx, id)
		return err
	})
	return readInstallationOrder(out, err, actor)
}

func readInstallationOrder(order *domain.InstallationOrder, err error, actor InstallationOrderActor) (*domain.InstallationOrder, error) {
	if err != nil {
		return nil, err
	}
	out := order.ForReader(actor.OrganizationID)
	return &out, nil
}

// normalizeInstallationOrder trims the texts and refuses what no order admits.
func normalizeInstallationOrder(plan *storage.InstallationOrderPlanInput, note *string) error {
	var scopeOK, noteOK bool
	plan.ServiceScope, scopeOK = domain.NormalizeInstallationOrderText(plan.ServiceScope)
	*note, noteOK = domain.NormalizeInstallationOrderText(*note)
	if !scopeOK || !noteOK || !domain.ValidInstallationWindow(plan.ScheduledFrom, plan.ScheduledTo) {
		return domain.ErrInvalidInstallationOrder
	}
	return nil
}

// Create says for the first time who installs a project this workshop sold.
func (s *InstallationOrderService) Create(ctx context.Context, actor InstallationOrderActor, cmd storage.InstallationOrderCreateCommand) (*domain.InstallationOrder, error) {
	if !domain.AnyRole(actor.Roles, domain.RoleCanAssignInstallation) {
		return nil, domain.ErrInstallationOrderDenied
	}
	if err := normalizeInstallationOrder(&cmd.InstallationOrderPlanInput, &cmd.Note); err != nil {
		return nil, err
	}
	if !cmd.Installer.Valid(cmd.RelationshipID) {
		return nil, domain.ErrInvalidInstallationOrder
	}
	var out *domain.InstallationOrder
	err := s.store.WithinTenantTx(ctx, tenantOf(ctx, actor.RelationshipActor), func(ctx context.Context) error {
		var err error
		if out, err = s.store.CreateInstallationOrder(ctx, cmd); err != nil {
			return err
		}
		return s.record(ctx, actor, out.NameOf(actor.OrganizationID), *out, "created", cmd.Note)
	})
	return readInstallationOrder(out, err, actor)
}

var installationOrderEventNames = map[domain.InstallationOrderAction]string{
	domain.InstallationOrderAssign: "assigned", domain.InstallationOrderAccept: "accepted", domain.InstallationOrderDecline: "declined",
	domain.InstallationOrderPlan: "planned", domain.InstallationOrderCancel: "cancelled",
}

// Move is one step of an order that exists.
func (s *InstallationOrderService) Move(ctx context.Context, actor InstallationOrderActor, cmd storage.InstallationOrderMoveCommand) (*domain.InstallationOrder, error) {
	if err := normalizeInstallationOrder(&cmd.InstallationOrderPlanInput, &cmd.Note); err != nil {
		return nil, err
	}
	event, known := installationOrderEventNames[cmd.Action]
	if !known || (cmd.Action == domain.InstallationOrderAssign && !cmd.Installer.Valid(cmd.RelationshipID)) {
		return nil, domain.ErrInvalidInstallationOrder
	}
	var out *domain.InstallationOrder
	err := s.store.WithinTenantTx(ctx, tenantOf(ctx, actor.RelationshipActor), func(ctx context.Context) error {
		order, err := s.store.GetInstallationOrder(ctx, cmd.OrderID)
		if err != nil {
			return err
		}
		if !order.CanTake(cmd.Action, actor.OrganizationID, actor.Roles) {
			return domain.ErrInstallationOrderDenied
		}
		if order.Version != cmd.ExpectedVersion {
			return storage.ErrVersionConflict
		}
		if order.NeedsNote(cmd.Action) && cmd.Note == "" {
			return domain.ErrInvalidInstallationOrder
		}
		acting := order.NameOf(actor.OrganizationID)
		moved, left, err := s.store.MoveInstallationOrder(ctx, cmd)
		if err != nil {
			return err
		}
		if left {
			// It answers what it did, and from here on it does not read the order.
			order.Status, order.Installer, order.RelationshipID, order.Events = domain.InstallationOrderPlanning, nil, "", nil
			order.Version++
			moved = order
		}
		out = moved
		return s.record(ctx, actor, acting, *out, event, cmd.Note)
	})
	return readInstallationOrder(out, err, actor)
}

// record tells each workshop of the order what happened. The manufacturer is not
// named: an installer from outside the project reads this too.
func (s *InstallationOrderService) record(ctx context.Context, actor InstallationOrderActor, acting string, order domain.InstallationOrder, event, note string) error {
	details := map[string]any{"installation_order_id": order.ID, "project_id": order.ProjectID, "project_name": order.ProjectName,
		"acting_organization": acting, "acting_organization_id": actor.OrganizationID, "order_version": order.Version, "order_status": string(order.Status)}
	if order.Installer != nil {
		details["installer_organization_id"], details["installer_organization"] = order.Installer.ID, order.Installer.Name
	}
	if note != "" {
		details["reason"] = note
	}
	if order.ScheduledFrom != nil {
		details["scheduled_from"] = order.ScheduledFrom.Format(time.DateOnly)
	}
	if order.ScheduledTo != nil {
		details["scheduled_to"] = order.ScheduledTo.Format(time.DateOnly)
	}
	return s.store.RecordInstallationAudit(ctx, order.ID, storage.SecurityAuditEvent{EventType: "installation_order_" + event,
		ActorUserID: actor.UserID, OrganizationID: actor.OrganizationID, IP: actor.IP, RequestID: actor.RequestID, Details: details})
}

// ReadWork gives the workshop in charge what it needs to install.
func (s *InstallationOrderService) ReadWork(ctx context.Context, actor InstallationOrderActor, orderID string) (*domain.InstallationWork, error) {
	return s.work(ctx, actor, func(ctx context.Context) (*domain.InstallationWork, error) {
		return s.store.GetInstallationWork(ctx, orderID)
	})
}

// ChangeWork changes the job with the same rules as in the project.
func (s *InstallationOrderService) ChangeWork(ctx context.Context, actor InstallationOrderActor, orderID string,
	mutate func(*domain.InstallationSnapshot) (*domain.InstallationMutation, error),
) (*domain.InstallationWork, error) {
	return s.work(ctx, actor, func(ctx context.Context) (*domain.InstallationWork, error) {
		return s.store.MutateInstallationWork(ctx, orderID, mutate)
	})
}

// InstallUnits marks furniture that left the factory as installed.
func (s *InstallationOrderService) InstallUnits(ctx context.Context, actor InstallationOrderActor, orderID string, unitIDs []string) (*domain.InstallationWork, error) {
	return s.work(ctx, actor, func(ctx context.Context) (*domain.InstallationWork, error) {
		return s.store.InstallInstallationUnits(ctx, orderID, unitIDs)
	})
}

func (s *InstallationOrderService) work(ctx context.Context, actor InstallationOrderActor, run func(context.Context) (*domain.InstallationWork, error)) (*domain.InstallationWork, error) {
	if !domain.AnyRole(actor.Roles, domain.RoleCanWorkInstallation) {
		return nil, domain.ErrInstallationOrderDenied
	}
	var out *domain.InstallationWork
	err := s.store.WithinTenantTx(ctx, tenantOf(ctx, actor.RelationshipActor), func(ctx context.Context) error {
		var err error
		out, err = run(ctx)
		return err
	})
	if err != nil {
		return nil, err
	}
	out.Order = out.Order.ForReader(actor.OrganizationID)
	return out, nil
}
