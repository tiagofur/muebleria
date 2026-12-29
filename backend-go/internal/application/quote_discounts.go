package application

import (
	"context"

	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/storage"
)

// Contrato: descuentos de la tienda (#455): cada puesto aplica hasta su límite
// y lo que pasa de ahí lo decide otra persona. La fábrica no se entera.

type QuoteDiscountCommand struct {
	RelationshipActor
	Roles           []domain.UserRole
	ProjectID       string
	QuoteRevisionID string
	Percent         float64
	Reason          string
}

type QuoteDiscountDecision struct {
	RelationshipActor
	Roles      []domain.UserRole
	DiscountID string
	Note       string
}

// QuoteDiscountOutcome has the quote that was created or the request that
// waits; a preview has neither.
type QuoteDiscountOutcome struct {
	Terms domain.QuoteDiscountTerms
	// Limit is what this person may give without asking.
	Limit    float64
	Revision *domain.QuoteRevision
	Request  *domain.QuoteDiscountRequest
}

func (o QuoteDiscountOutcome) NeedsApproval() bool { return o.Terms.Percent > o.Limit }

type QuoteDiscountStore interface {
	WithinTenantTx(context.Context, storage.TenantActor, func(context.Context) error) error
	GetDiscountableQuote(ctx context.Context, projectID, quoteRevisionID string, lock bool) (*storage.DiscountableQuote, error)
	CreateDiscountedQuote(context.Context, *domain.QuoteRevision, *domain.QuoteCommercialSnapshot) (*domain.QuoteRevision, error)
	ListQuoteDiscounts(context.Context, storage.QuoteDiscountQuery) (*storage.QuoteDiscountPage, error)
	GetQuoteDiscount(context.Context, string) (*domain.QuoteDiscountRequest, error)
	CreateQuoteDiscountRequest(context.Context, *domain.QuoteRevision, domain.QuoteDiscountTerms, string) (*domain.QuoteDiscountRequest, error)
	DecideQuoteDiscount(ctx context.Context, id string, state domain.QuoteDiscountState, note, resultID string) (*domain.QuoteDiscountRequest, error)
	InsertSecurityAuditEvent(context.Context, storage.SecurityAuditEvent) error
}

type QuoteDiscountService struct{ store QuoteDiscountStore }

func NewQuoteDiscountService(store QuoteDiscountStore) *QuoteDiscountService {
	return &QuoteDiscountService{store: store}
}

// List shows who decides every request, and who only sells their own.
func (s *QuoteDiscountService) List(ctx context.Context, userID string, roles []domain.UserRole, q storage.QuoteDiscountQuery) (*storage.QuoteDiscountPage, error) {
	if !domain.AnyRole(roles, domain.RoleCanDecideQuoteDiscounts) {
		q.RequestedBy = userID
	}
	return s.store.ListQuoteDiscounts(ctx, q)
}

// Preview says what the quote would cost and saves nothing.
func (s *QuoteDiscountService) Preview(ctx context.Context, cmd QuoteDiscountCommand) (*QuoteDiscountOutcome, error) {
	var out *QuoteDiscountOutcome
	err := s.store.WithinTenantTx(ctx, tenantOf(ctx, cmd.RelationshipActor), func(ctx context.Context) error {
		var err error
		_, _, out, err = s.calculate(ctx, cmd, false)
		return err
	})
	return out, err
}

// Apply creates the next draft with the discount, or leaves the request when it
// is over the limit of the person.
func (s *QuoteDiscountService) Apply(ctx context.Context, cmd QuoteDiscountCommand) (*QuoteDiscountOutcome, error) {
	reason, ok := domain.NormalizeQuoteDiscountNote(cmd.Reason)
	if !ok {
		return nil, domain.ErrInvalidQuoteDiscount
	}
	var out *QuoteDiscountOutcome
	err := s.store.WithinTenantTx(ctx, tenantOf(ctx, cmd.RelationshipActor), func(ctx context.Context) error {
		quote, sold, outcome, err := s.calculate(ctx, cmd, true)
		if err != nil {
			return err
		}
		out = outcome
		if !out.NeedsApproval() {
			if out.Revision, err = s.store.CreateDiscountedQuote(ctx, quote.Revision, sold); err != nil {
				return err
			}
			return s.record(ctx, cmd.RelationshipActor, "quote_discount_applied", cmd.ProjectID, out.Terms, map[string]any{
				"reason": reason, "limit_percent": out.Limit, "revision_number": out.Revision.RevisionNumber,
				"quote_revision_id": out.Revision.ID, "source_quote_revision_id": quote.Revision.ID})
		}
		if reason == "" {
			return domain.ErrQuoteDiscountNeedsReason
		}
		if out.Request, err = s.store.CreateQuoteDiscountRequest(ctx, quote.Revision, out.Terms, reason); err != nil {
			return err
		}
		return s.record(ctx, cmd.RelationshipActor, "quote_discount_requested", cmd.ProjectID, out.Terms, map[string]any{
			"reason": reason, "limit_percent": out.Limit, "revision_number": quote.Revision.RevisionNumber,
			"source_quote_revision_id": quote.Revision.ID, "discount_request_id": out.Request.ID})
	})
	if err != nil {
		return nil, err
	}
	return out, nil
}

// Approve creates the draft with the discount that was asked, on the same quote.
func (s *QuoteDiscountService) Approve(ctx context.Context, cmd QuoteDiscountDecision) (*domain.QuoteDiscountRequest, error) {
	return s.decide(ctx, cmd, "quote_discount_approved", func(ctx context.Context, request *domain.QuoteDiscountRequest, note string) (*domain.QuoteDiscountRequest, error) {
		// The quote is taken first: two decisions wait for each other here.
		quote, sold, outcome, err := s.calculate(ctx, QuoteDiscountCommand{Roles: cmd.Roles, ProjectID: request.ProjectID,
			QuoteRevisionID: request.QuoteRevisionID, Percent: request.Percent}, true)
		if err != nil {
			// Another decision that arrived first left a later quote.
			if now, readErr := s.store.GetQuoteDiscount(ctx, request.ID); readErr == nil && now.DecidedAt != nil {
				return nil, domain.ErrQuoteDiscountDecided
			}
			return nil, err
		}
		if outcome.NeedsApproval() {
			return nil, domain.ErrQuoteDiscountOverLimit
		}
		created, err := s.store.CreateDiscountedQuote(ctx, quote.Revision, sold)
		if err != nil {
			return nil, err
		}
		return s.store.DecideQuoteDiscount(ctx, request.ID, domain.QuoteDiscountApproved, note, created.ID)
	})
}

// Reject needs no limit: anybody who decides may say no.
func (s *QuoteDiscountService) Reject(ctx context.Context, cmd QuoteDiscountDecision) (*domain.QuoteDiscountRequest, error) {
	return s.decide(ctx, cmd, "quote_discount_rejected", func(ctx context.Context, request *domain.QuoteDiscountRequest, note string) (*domain.QuoteDiscountRequest, error) {
		if note == "" {
			return nil, domain.ErrQuoteDiscountNeedsReason
		}
		return s.store.DecideQuoteDiscount(ctx, request.ID, domain.QuoteDiscountRejected, note, "")
	})
}

// Cancel is for who asked.
func (s *QuoteDiscountService) Cancel(ctx context.Context, cmd QuoteDiscountDecision) (*domain.QuoteDiscountRequest, error) {
	return s.decide(ctx, cmd, "quote_discount_cancelled", func(ctx context.Context, request *domain.QuoteDiscountRequest, note string) (*domain.QuoteDiscountRequest, error) {
		return s.store.DecideQuoteDiscount(ctx, request.ID, domain.QuoteDiscountCancelled, note, "")
	})
}

func (s *QuoteDiscountService) decide(ctx context.Context, cmd QuoteDiscountDecision, event string,
	run func(context.Context, *domain.QuoteDiscountRequest, string) (*domain.QuoteDiscountRequest, error),
) (*domain.QuoteDiscountRequest, error) {
	note, ok := domain.NormalizeQuoteDiscountNote(cmd.Note)
	if !ok {
		return nil, domain.ErrInvalidQuoteDiscount
	}
	var out *domain.QuoteDiscountRequest
	err := s.store.WithinTenantTx(ctx, tenantOf(ctx, cmd.RelationshipActor), func(ctx context.Context) error {
		request, err := s.store.GetQuoteDiscount(ctx, cmd.DiscountID)
		if err != nil {
			return err
		}
		own := request.RequestedByID == cmd.UserID
		if event == "quote_discount_cancelled" && !own {
			// Who only sells does not learn of the requests of others.
			return domain.ErrQuoteDiscountNotFound
		}
		if event != "quote_discount_cancelled" && own {
			return domain.ErrQuoteDiscountOwn
		}
		if request.DecidedAt != nil {
			return domain.ErrQuoteDiscountDecided
		}
		if out, err = run(ctx, request, note); err != nil {
			return err
		}
		return s.record(ctx, cmd.RelationshipActor, event, out.ProjectID,
			domain.QuoteDiscountTerms{Percent: out.Percent, Currency: out.Currency, CurrentTotal: out.CurrentTotal, Total: out.Total}, map[string]any{
				"reason": note, "revision_number": out.RevisionNumber, "source_quote_revision_id": out.QuoteRevisionID,
				"quote_revision_id": out.ResultQuoteRevisionID, "discount_request_id": out.ID})
	})
	if err != nil {
		return nil, err
	}
	return out, nil
}

func (s *QuoteDiscountService) calculate(ctx context.Context, cmd QuoteDiscountCommand, lock bool,
) (*storage.DiscountableQuote, *domain.QuoteCommercialSnapshot, *QuoteDiscountOutcome, error) {
	if !domain.ValidQuoteDiscountPercent(cmd.Percent) {
		return nil, nil, nil, domain.ErrInvalidQuoteDiscount
	}
	quote, err := s.store.GetDiscountableQuote(ctx, cmd.ProjectID, cmd.QuoteRevisionID, lock)
	if err != nil {
		return nil, nil, nil, err
	}
	sold, terms, err := domain.DiscountedQuote(quote.Revision.CommercialSnapshot, quote.Prices, cmd.Percent)
	if err != nil {
		return nil, nil, nil, err
	}
	return quote, sold, &QuoteDiscountOutcome{Terms: *terms, Limit: quote.Policy.DiscountLimit(cmd.Roles)}, nil
}

func (s *QuoteDiscountService) record(ctx context.Context, actor RelationshipActor, event, projectID string, terms domain.QuoteDiscountTerms, details map[string]any) error {
	details["project_id"], details["discount_percent"], details["currency"] = projectID, terms.Percent, terms.Currency
	details["previous_sale_total"], details["new_sale_total"] = terms.CurrentTotal, terms.Total
	return s.store.InsertSecurityAuditEvent(ctx, storage.SecurityAuditEvent{EventType: event, ActorUserID: actor.UserID,
		OrganizationID: actor.OrganizationID, IP: actor.IP, RequestID: actor.RequestID, Details: details})
}
