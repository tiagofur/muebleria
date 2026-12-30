package domain

import (
	"errors"
	"slices"
	"strings"
	"time"
	"unicode/utf8"
)

// Contrato: qué taller instala una obra (#457). No es el trabajo de
// instalación: visitas, incidencias, pendientes y cierre siguen en
// InstallationJob. Sin una asignación viva instala quien fabrica.

type InstallationOrderStatus string

const (
	// InstallationOrderPlanning: nobody installs yet, or the last one gave it back.
	InstallationOrderPlanning  InstallationOrderStatus = "planning"
	InstallationOrderAssigned  InstallationOrderStatus = "assigned"
	InstallationOrderAccepted  InstallationOrderStatus = "accepted"
	InstallationOrderCancelled InstallationOrderStatus = "cancelled"
)

type InstallationOrderAction string

const (
	InstallationOrderCreate  InstallationOrderAction = "create"
	InstallationOrderAssign  InstallationOrderAction = "assign"
	InstallationOrderAccept  InstallationOrderAction = "accept"
	InstallationOrderDecline InstallationOrderAction = "decline"
	InstallationOrderPlan    InstallationOrderAction = "plan"
	InstallationOrderCancel  InstallationOrderAction = "cancel"
	// InstallationOrderBackfill is what the migration recorded; nobody did it.
	InstallationOrderBackfill InstallationOrderAction = "backfill"
)

// InstallationInstaller says which workshop installs. A partner comes by its
// relationship; the other two, from the project.
type InstallationInstaller string

const (
	InstallationBySeller       InstallationInstaller = "seller"
	InstallationByManufacturer InstallationInstaller = "manufacturer"
	InstallationByPartner      InstallationInstaller = "partner"
)

// Valid checks that the relationship comes only with a partner.
func (i InstallationInstaller) Valid(relationshipID string) bool {
	switch i {
	case InstallationBySeller, InstallationByManufacturer:
		return relationshipID == ""
	case InstallationByPartner:
		return relationshipID != ""
	}
	return false
}

type installationOrderMove struct {
	action InstallationOrderAction
	// installer: the step belongs to who installs, and not to who assigns.
	installer bool
	from      []InstallationOrderStatus
}

// The database has the same list in move_installation_order (000237).
var installationOrderMoves = []installationOrderMove{
	{InstallationOrderAssign, false, []InstallationOrderStatus{InstallationOrderPlanning, InstallationOrderAssigned, InstallationOrderAccepted}},
	{InstallationOrderPlan, false, []InstallationOrderStatus{InstallationOrderPlanning, InstallationOrderAssigned, InstallationOrderAccepted}},
	{InstallationOrderCancel, false, []InstallationOrderStatus{InstallationOrderPlanning, InstallationOrderAssigned, InstallationOrderAccepted}},
	{InstallationOrderAccept, true, []InstallationOrderStatus{InstallationOrderAssigned}},
	{InstallationOrderDecline, true, []InstallationOrderStatus{InstallationOrderAssigned, InstallationOrderAccepted}},
}

type InstallationOrderParty struct {
	ID   string
	Name string
}

type InstallationOrderEvent struct {
	Version int64
	Action  InstallationOrderAction
	From    InstallationOrderStatus
	To      InstallationOrderStatus
	Note    string
	At      time.Time
}

type InstallationOrder struct {
	ID          string
	ProjectID   string
	ProjectName string
	Seller      InstallationOrderParty
	// Manufacturer is nil for an installer from outside the project.
	Manufacturer *InstallationOrderParty
	AssigningID  string
	// Installer is nil while nobody installs.
	Installer            *InstallationOrderParty
	RelationshipID       string
	ManufacturingOrderID string
	Status               InstallationOrderStatus
	ServiceScope         string
	ScheduledFrom        *time.Time
	ScheduledTo          *time.Time
	Version              int64
	CreatedAt            time.Time
	UpdatedAt            time.Time
	// Events only come with one order, not in a list.
	Events []InstallationOrderEvent
}

// Assigns says whether this workshop decides who installs.
func (o InstallationOrder) Assigns(organizationID string) bool {
	return organizationID != "" && organizationID == o.AssigningID
}

// Installs says whether this workshop is the one in charge.
func (o InstallationOrder) Installs(organizationID string) bool {
	return organizationID != "" && o.Installer != nil && o.Installer.ID == organizationID
}

// CanTake reports whether a person of this workshop takes the step, in any state.
func (o InstallationOrder) CanTake(action InstallationOrderAction, organizationID string, roles []UserRole) bool {
	for _, move := range installationOrderMoves {
		if move.action != action {
			continue
		}
		if move.installer {
			return o.Installs(organizationID) && AnyRole(roles, RoleCanTakeInstallationOrders)
		}
		return o.Assigns(organizationID) && AnyRole(roles, RoleCanAssignInstallation)
	}
	return false
}

// ActionsFor returns what a person can do now. Open visits and the state of the
// relationship are checked when they do it.
func (o InstallationOrder) ActionsFor(organizationID string, roles []UserRole) []InstallationOrderAction {
	out := []InstallationOrderAction{}
	for _, move := range installationOrderMoves {
		if slices.Contains(move.from, o.Status) && o.CanTake(move.action, organizationID, roles) {
			out = append(out, move.action)
		}
	}
	return out
}

// NeedsNote: taking the work from somebody, or giving it back, says why.
func (o InstallationOrder) NeedsNote(action InstallationOrderAction) bool {
	switch action {
	case InstallationOrderDecline, InstallationOrderCancel:
		return true
	case InstallationOrderAssign:
		return o.Status != InstallationOrderPlanning
	}
	return false
}

// NameOf names a workshop of the order.
func (o InstallationOrder) NameOf(organizationID string) string {
	for _, party := range []*InstallationOrderParty{&o.Seller, o.Manufacturer, o.Installer} {
		if party != nil && party.ID == organizationID {
			return party.Name
		}
	}
	return ""
}

// ForReader takes away what is not of this workshop: the relationship of two
// others and, from an installer outside the project, the order to the factory
// and what was said of the installer before.
func (o InstallationOrder) ForReader(organizationID string) InstallationOrder {
	if !o.Assigns(organizationID) && !o.Installs(organizationID) {
		o.RelationshipID = ""
	}
	if o.Seller.ID == organizationID || o.Manufacturer != nil {
		return o
	}
	o.ManufacturingOrderID = ""
	o.Events = slices.Clone(o.Events)
	for i, event := range o.Events {
		if event.Action == InstallationOrderAssign && event.From != InstallationOrderPlanning {
			o.Events[i].From, o.Events[i].Note = "", ""
		}
	}
	return o
}

const installationOrderTextMaxLength = 1000

// NormalizeInstallationOrderText reports false when the text is too long.
func NormalizeInstallationOrderText(text string) (string, bool) {
	text = strings.TrimSpace(text)
	return text, utf8.RuneCountInString(text) <= installationOrderTextMaxLength
}

// ValidInstallationWindow: an end needs a beginning that is not after it.
func ValidInstallationWindow(from, to *time.Time) bool {
	return to == nil || (from != nil && !to.Before(*from))
}

var (
	ErrInvalidInstallationOrder        = errors.New("invalid installation order command")
	ErrInstallationOrderNotFound       = errors.New("installation order not found")
	ErrInstallationOrderExists         = errors.New("the project already has a live installation order")
	ErrInstallationOrderDenied         = errors.New("the role does not decide on this installation order")
	ErrInstallationOrderNotReady       = errors.New("the project is not ready to be installed")
	ErrInstallationOrderInstaller      = errors.New("this workshop cannot install the project")
	ErrInstallationOrderStatusConflict = errors.New("the installation order does not admit this now")
	// ErrInstallationByAnother: the workshop reads the project and another one
	// is in charge, or none accepted yet.
	ErrInstallationByAnother       = errors.New("another workshop is in charge of the installation")
	ErrInstallationUnitsNotReady   = errors.New("these units are not ready to be installed")
	ErrInstallationWorkClosed      = errors.New("the installation does not admit this")
	ErrInstallationOrderOpenVisits = errors.New("the installation has open visits")
)
