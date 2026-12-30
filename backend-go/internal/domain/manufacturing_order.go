package domain

import (
	"errors"
	"slices"
	"strings"
	"time"
	"unicode/utf8"
)

// Contrato: el pedido que una tienda le hace a su fábrica (#456). Fija la
// cotización aceptada, la versión del catálogo y el precio de compra. No es el
// estado de la obra ni el del taller, y aceptarlo no libera nada a producción.

type ManufacturingOrderStatus string

const (
	ManufacturingOrderSubmitted     ManufacturingOrderStatus = "submitted"
	ManufacturingOrderFactoryReview ManufacturingOrderStatus = "factory_review"
	ManufacturingOrderClarification ManufacturingOrderStatus = "clarification_required"
	ManufacturingOrderResubmitted   ManufacturingOrderStatus = "resubmitted"
	ManufacturingOrderAccepted      ManufacturingOrderStatus = "accepted"
	ManufacturingOrderRejected      ManufacturingOrderStatus = "rejected"
	ManufacturingOrderCancelled     ManufacturingOrderStatus = "cancelled"
	ManufacturingOrderScheduled     ManufacturingOrderStatus = "scheduled"
	ManufacturingOrderInProduction  ManufacturingOrderStatus = "in_production"
	ManufacturingOrderReadyToShip   ManufacturingOrderStatus = "ready_to_ship"
	ManufacturingOrderCompleted     ManufacturingOrderStatus = "completed"
)

// ManufacturingOrderSide is one of the two workshops of an order.
type ManufacturingOrderSide string

const (
	ManufacturingOrderStore   ManufacturingOrderSide = "store"
	ManufacturingOrderFactory ManufacturingOrderSide = "factory"
)

type ManufacturingOrderAction string

const (
	ManufacturingOrderStartReview          ManufacturingOrderAction = "start_review"
	ManufacturingOrderRequestClarification ManufacturingOrderAction = "request_clarification"
	ManufacturingOrderRespond              ManufacturingOrderAction = "respond"
	ManufacturingOrderAccept               ManufacturingOrderAction = "accept"
	ManufacturingOrderReject               ManufacturingOrderAction = "reject"
	ManufacturingOrderCancel               ManufacturingOrderAction = "cancel"
	ManufacturingOrderSchedule             ManufacturingOrderAction = "schedule"
	ManufacturingOrderReschedule           ManufacturingOrderAction = "reschedule"
	ManufacturingOrderStartProduction      ManufacturingOrderAction = "start_production"
	ManufacturingOrderMarkReady            ManufacturingOrderAction = "mark_ready"
	ManufacturingOrderComplete             ManufacturingOrderAction = "complete"
)

// ManufacturingOrderMove is what an action does: who takes it, from where, what
// it needs of the relationship and whether it must say why. The database has
// the same list in manufacturing_order_mover (000234).
type ManufacturingOrderMove struct {
	Action ManufacturingOrderAction
	Side   ManufacturingOrderSide
	From   []ManufacturingOrderStatus
	// To is empty when the order stays in its state.
	To ManufacturingOrderStatus
	// Capability is empty for what closes an order and for what follows an
	// accepted one: neither needs an active relationship.
	Capability RelationshipCapability
	NeedsNote  bool
	// NeedsDate: the factory commits to a day.
	NeedsDate bool
}

var manufacturingOrderMoves = []ManufacturingOrderMove{
	{Action: ManufacturingOrderStartReview, Side: ManufacturingOrderFactory, To: ManufacturingOrderFactoryReview,
		From: []ManufacturingOrderStatus{ManufacturingOrderSubmitted, ManufacturingOrderResubmitted}, Capability: RelationshipManufacturingReview},
	{Action: ManufacturingOrderRequestClarification, Side: ManufacturingOrderFactory, To: ManufacturingOrderClarification,
		From: []ManufacturingOrderStatus{ManufacturingOrderFactoryReview}, Capability: RelationshipManufacturingReview, NeedsNote: true},
	{Action: ManufacturingOrderAccept, Side: ManufacturingOrderFactory, To: ManufacturingOrderAccepted,
		From: []ManufacturingOrderStatus{ManufacturingOrderFactoryReview}, Capability: RelationshipManufacturingReview},
	{Action: ManufacturingOrderReject, Side: ManufacturingOrderFactory, To: ManufacturingOrderRejected,
		From: []ManufacturingOrderStatus{ManufacturingOrderFactoryReview}, NeedsNote: true},
	{Action: ManufacturingOrderRespond, Side: ManufacturingOrderStore, To: ManufacturingOrderResubmitted,
		From: []ManufacturingOrderStatus{ManufacturingOrderClarification}, Capability: RelationshipQuoteSubmit},
	{Action: ManufacturingOrderCancel, Side: ManufacturingOrderStore, To: ManufacturingOrderCancelled,
		From: []ManufacturingOrderStatus{ManufacturingOrderSubmitted, ManufacturingOrderFactoryReview, ManufacturingOrderClarification, ManufacturingOrderResubmitted}, NeedsNote: true},
	// What the factory accepted only the factory cancels, before it produces.
	{Action: ManufacturingOrderCancel, Side: ManufacturingOrderFactory, To: ManufacturingOrderCancelled,
		From: []ManufacturingOrderStatus{ManufacturingOrderAccepted, ManufacturingOrderScheduled}, NeedsNote: true},
	{Action: ManufacturingOrderSchedule, Side: ManufacturingOrderFactory, To: ManufacturingOrderScheduled,
		From: []ManufacturingOrderStatus{ManufacturingOrderAccepted}, NeedsDate: true},
	{Action: ManufacturingOrderReschedule, Side: ManufacturingOrderFactory,
		From: []ManufacturingOrderStatus{ManufacturingOrderScheduled, ManufacturingOrderInProduction}, NeedsNote: true, NeedsDate: true},
	{Action: ManufacturingOrderStartProduction, Side: ManufacturingOrderFactory, To: ManufacturingOrderInProduction,
		From: []ManufacturingOrderStatus{ManufacturingOrderScheduled}},
	{Action: ManufacturingOrderMarkReady, Side: ManufacturingOrderFactory, To: ManufacturingOrderReadyToShip,
		From: []ManufacturingOrderStatus{ManufacturingOrderInProduction}},
	{Action: ManufacturingOrderComplete, Side: ManufacturingOrderFactory, To: ManufacturingOrderCompleted,
		From: []ManufacturingOrderStatus{ManufacturingOrderReadyToShip}},
}

// Progress says that a state follows an accepted order. The store learns of it
// only when the factory shares it.
func (s ManufacturingOrderStatus) Progress() bool {
	switch s {
	case ManufacturingOrderScheduled, ManufacturingOrderInProduction, ManufacturingOrderReadyToShip, ManufacturingOrderCompleted:
		return true
	}
	return false
}

// ManufacturingOrderMoveOf returns the move of an action for one side.
func ManufacturingOrderMoveOf(action ManufacturingOrderAction, side ManufacturingOrderSide) (ManufacturingOrderMove, bool) {
	for _, move := range manufacturingOrderMoves {
		if move.Action == action && move.Side == side {
			return move, true
		}
	}
	return ManufacturingOrderMove{}, false
}

const manufacturingOrderNoteMaxLength = 1000

// NormalizeManufacturingOrderNote reports false when the text is too long.
func NormalizeManufacturingOrderNote(note string) (string, bool) {
	note = strings.TrimSpace(note)
	return note, utf8.RuneCountInString(note) <= manufacturingOrderNoteMaxLength
}

// ManufacturingOrderItem is one unit, with the published product and what the
// store pays. Price is nil for who may not see it.
type ManufacturingOrderItem struct {
	FurnitureInstanceID string
	ProductID           string
	ProductCode         string
	ProductName         string
	SourceVersion       int64
	Price               *float64
}

// ManufacturingOrderSubmission is what the store sent once. It never changes.
type ManufacturingOrderSubmission struct {
	Number               int
	QuoteRevisionID      string
	QuoteRevisionNumber  int
	CatalogPublicationID string
	CatalogVersion       int64
	PricePolicyID        string
	PriceVersion         int64
	Currency             string
	TaxIncluded          bool
	VisibleToSellers     bool
	Total                *float64
	RequestedDate        *time.Time
	Note                 string
	SubmittedBy          string
	SubmittedAt          time.Time
	Items                []ManufacturingOrderItem
}

type ManufacturingOrderEvent struct {
	Version          int64
	From             ManufacturingOrderStatus
	To               ManufacturingOrderStatus
	SubmissionNumber int
	Note             string
	By               ManufacturingOrderSide
	CommittedDate    *time.Time
	At               time.Time
}

type ManufacturingOrder struct {
	ID             string
	ProjectID      string
	ProjectName    string
	RelationshipID string
	StoreID        string
	StoreName      string
	FactoryID      string
	FactoryName    string
	Status         ManufacturingOrderStatus
	Version        int64
	// QuoteReplaced says that the store accepted another quote after sending
	// this one. The order keeps the one it has.
	QuoteReplaced bool
	// CommittedDate is the day the factory committed to.
	CommittedDate *time.Time
	// ProgressShared says that the relationship lets the store follow the order
	// after it is accepted, also when the relationship is stopped.
	ProgressShared bool
	// AcceptedVersion, AcceptedAt and AcceptedNote are the order as the factory
	// left it when it accepted.
	AcceptedVersion int64
	AcceptedAt      *time.Time
	AcceptedNote    string
	CreatedAt       time.Time
	UpdatedAt       time.Time
	// Current is the last submission.
	Current ManufacturingOrderSubmission
	// Submissions and Events only come with one order, not in a list.
	Submissions []ManufacturingOrderSubmission
	Events      []ManufacturingOrderEvent
	// LastNote is what the last event said.
	LastNote string
}

// OrderEvidence is what is recorded of a project that has no order.
type OrderEvidence string

const (
	OrderEvidenceReleased            OrderEvidence = "released"
	OrderEvidenceReadyToSend         OrderEvidence = "ready_to_send"
	OrderEvidenceQuoteWithoutCatalog OrderEvidence = "quote_without_catalog"
	OrderEvidenceSoldWithoutQuote    OrderEvidence = "sold_without_quote"
)

// ProjectWithoutOrder is a project a store sold or released and never ordered.
type ProjectWithoutOrder struct {
	ProjectID   string
	ProjectName string
	StoreID     string
	StoreName   string
	// QuoteRevisionNumber is the accepted quote, or 0.
	QuoteRevisionNumber int
	// UsesFactoryCatalog says that the quote pinned the catalog of this factory.
	UsesFactoryCatalog bool
	ReleasedAt         *time.Time
	CreatedAt          time.Time
}

// Evidence says how far the project went, and no more than what is recorded.
func (p ProjectWithoutOrder) Evidence() OrderEvidence {
	switch {
	case p.ReleasedAt != nil:
		return OrderEvidenceReleased
	case p.QuoteRevisionNumber == 0:
		return OrderEvidenceSoldWithoutQuote
	case p.UsesFactoryCatalog:
		return OrderEvidenceReadyToSend
	default:
		return OrderEvidenceQuoteWithoutCatalog
	}
}

// SideOf returns the side of a workshop, or "" when it is neither.
func (o ManufacturingOrder) SideOf(organizationID string) ManufacturingOrderSide {
	switch organizationID {
	case "":
	case o.StoreID:
		return ManufacturingOrderStore
	case o.FactoryID:
		return ManufacturingOrderFactory
	}
	return ""
}

// ActionsFor returns what a person of one side can do now. The state of the
// relationship is checked when they do it.
func (o ManufacturingOrder) ActionsFor(side ManufacturingOrderSide, roles []UserRole) []ManufacturingOrderAction {
	out := []ManufacturingOrderAction{}
	if !AnyRole(roles, side.CanMove) {
		return out
	}
	for _, move := range manufacturingOrderMoves {
		// The factory cannot accept a quote the store replaced.
		if move.Side == side && slices.Contains(move.From, o.Status) && !(move.Action == ManufacturingOrderAccept && o.QuoteReplaced) {
			out = append(out, move.Action)
		}
	}
	return out
}

// AllowsRelease says whether the factory may release the project to production.
// Same states as manufacturing_order_allows_release.
func (s ManufacturingOrderStatus) AllowsRelease() bool {
	return s == ManufacturingOrderAccepted || s == ManufacturingOrderScheduled || s == ManufacturingOrderInProduction
}

// CanMove is who decides on orders in each side.
func (s ManufacturingOrderSide) CanMove(role UserRole) bool {
	switch s {
	case ManufacturingOrderStore:
		return RoleCanMutateProjects(role)
	case ManufacturingOrderFactory:
		return RoleCanReviewManufacturingOrders(role)
	}
	return false
}

// CanRead is who sees the orders in each side.
func (s ManufacturingOrderSide) CanRead(role UserRole) bool {
	return s.CanMove(role) || (s == ManufacturingOrderFactory && role == RoleIngeniero)
}

// CanSeePrices is who sees what the store pays: in the store, sellers only when
// the factory allows it; in the factory, who prepares those prices.
func (s ManufacturingOrderSide) CanSeePrices(role UserRole, visibleToSellers bool) bool {
	switch s {
	case ManufacturingOrderStore:
		return RoleCanSeeStorePrices(role) && (visibleToSellers || role != RoleVendedor)
	case ManufacturingOrderFactory:
		return RoleCanPrepareFactoryPrices(role)
	}
	return false
}

// ForReader takes away the prices the person may not see and, for a store the
// factory does not share it with, everything after the order was accepted.
func (o ManufacturingOrder) ForReader(side ManufacturingOrderSide, roles []UserRole) ManufacturingOrder {
	redact := func(submission ManufacturingOrderSubmission) ManufacturingOrderSubmission {
		if AnyRole(roles, func(role UserRole) bool { return side.CanSeePrices(role, submission.VisibleToSellers) }) {
			return submission
		}
		submission.Total = nil
		submission.Items = slices.Clone(submission.Items)
		for i := range submission.Items {
			submission.Items[i].Price = nil
		}
		return submission
	}
	if side == ManufacturingOrderStore && !o.ProgressShared && o.Status == ManufacturingOrderCancelled && o.AcceptedVersion > 0 {
		// It learns of the cancellation, and not of the steps before it.
		o.Version = o.AcceptedVersion + 1
		o.Events = slices.DeleteFunc(slices.Clone(o.Events), func(event ManufacturingOrderEvent) bool { return event.To.Progress() })
		if last := len(o.Events) - 1; last >= 0 {
			o.Events[last].From, o.Events[last].Version = ManufacturingOrderAccepted, o.Version
		}
	}
	if side == ManufacturingOrderStore && !o.ProgressShared && o.Status.Progress() {
		o.Status, o.Version, o.LastNote, o.CommittedDate = ManufacturingOrderAccepted, o.AcceptedVersion, o.AcceptedNote, nil
		if o.AcceptedAt != nil {
			o.UpdatedAt = *o.AcceptedAt
		}
		o.Events = slices.DeleteFunc(slices.Clone(o.Events), func(event ManufacturingOrderEvent) bool { return event.Version > o.AcceptedVersion })
	}
	o.Current = redact(o.Current)
	o.Submissions = slices.Clone(o.Submissions)
	for i := range o.Submissions {
		o.Submissions[i] = redact(o.Submissions[i])
	}
	return o
}

// ManufacturingOrderBlocker is a unit of the quote that cannot be ordered yet.
type ManufacturingOrderBlocker struct {
	FurnitureInstanceID string
	Name                string
	Reason              QuotePriceGap
}

// ManufacturingOrderNotReadyError names the units that stop an order. Without
// units, the whole quote was made without the catalog or the prices.
type ManufacturingOrderNotReadyError struct{ Units []ManufacturingOrderBlocker }

func (e *ManufacturingOrderNotReadyError) Error() string {
	return "the quote has units the factory cannot take"
}

var (
	ErrInvalidManufacturingOrder        = errors.New("invalid manufacturing order command")
	ErrManufacturingOrderNotFound       = errors.New("manufacturing order not found")
	ErrManufacturingOrderExists         = errors.New("the project already has a live manufacturing order")
	ErrManufacturingOrderQuote          = errors.New("this is not the accepted quote of the project")
	ErrManufacturingOrderQuoteReplaced  = errors.New("the store accepted another quote")
	ErrManufacturingOrderStatusConflict = errors.New("the manufacturing order does not admit this now")
	ErrManufacturingOrderDenied         = errors.New("the role does not decide on manufacturing orders")
)
