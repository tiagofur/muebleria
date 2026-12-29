package application

import (
	"context"
	"errors"
	"strings"
	"time"

	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/domain/engine"
	"github.com/tiagofur/muebles-backend/internal/storage"
)

// Contrato: la fábrica prepara, activa y retira las listas de precios para sus
// tiendas (#455). Todo acá es privado de la fábrica.

var (
	ErrInvalidFactoryPriceBook        = errors.New("invalid factory price book command")
	ErrFactoryPriceBookNotAFactory    = errors.New("only a factory keeps wholesale prices")
	ErrFactoryPriceBookStatusConflict = errors.New("factory price book status conflict")
	// ErrFactoryPriceBookStale: the costs are not the ones the person reviewed.
	ErrFactoryPriceBookStale = errors.New("the costs changed after the review")
)

// FactoryPriceBookNotReadyError says what keeps a draft from being activated.
type FactoryPriceBookNotReadyError struct {
	Issues []domain.FactoryPriceIssue
}

func (e *FactoryPriceBookNotReadyError) Error() string { return "the price book draft is not ready" }

const factoryPriceBookReasonMaxLength = 500

// FactoryPriceBookCommand is a command of one person over one price book.
type FactoryPriceBookCommand struct {
	RelationshipActor
	PriceBookID      string
	ExpectedRevision int64
	Terms            domain.FactoryPriceTerms
	// ReviewedFingerprint is the basis fingerprint the person reviewed.
	ReviewedFingerprint string
	Reason              string
}

// FactoryPriceBookReview is what the terms give today, or gave when the price
// book was activated. Factory only: it shows costs.
type FactoryPriceBookReview struct {
	PriceBook        domain.FactoryPriceBook
	Examples         []domain.FactoryPriceExample
	Issues           []domain.FactoryPriceIssue
	BasisFingerprint string
}

type FactoryPriceBookStore interface {
	WithinTenantTx(context.Context, storage.TenantActor, func(context.Context) error) error
	GetOrganizationByID(context.Context, string) (*domain.Organization, error)
	GetFullCatalog(context.Context) (domain.Catalog, error)
	GetCatalogPublication(context.Context, string) (*domain.CatalogPublication, error)
	GetCatalogPublicationContent(context.Context, string) (*domain.CatalogPublicationContent, error)
	GetFactoryPriceBook(context.Context, string) (*domain.FactoryPriceBook, error)
	GetFactoryPriceBasis(context.Context, string) (*domain.Catalog, error)
	ListFactoryPriceBooks(context.Context, storage.FactoryPriceBookQuery) (*storage.FactoryPriceBookPage, error)
	CreateFactoryPriceBookDraft(context.Context, domain.FactoryPriceTerms) (*domain.FactoryPriceBook, error)
	UpdateFactoryPriceBookDraft(context.Context, string, domain.FactoryPriceTerms, int64) (*domain.FactoryPriceBook, error)
	ActivateFactoryPriceBook(context.Context, string, domain.Catalog, string, int64) (*domain.FactoryPriceBook, error)
	RetireFactoryPriceBook(context.Context, string, string, int64) (*domain.FactoryPriceBook, error)
	InsertSecurityAuditEvent(context.Context, storage.SecurityAuditEvent) error
}

type FactoryPriceBookService struct{ store FactoryPriceBookStore }

func NewFactoryPriceBookService(store FactoryPriceBookStore) *FactoryPriceBookService {
	return &FactoryPriceBookService{store: store}
}

// CreateDraft starts the next price list. A factory has one draft at a time.
func (s *FactoryPriceBookService) CreateDraft(ctx context.Context, cmd FactoryPriceBookCommand) (*domain.FactoryPriceBook, error) {
	return s.command(ctx, cmd, "factory_price_book_draft_created", func(ctx context.Context) (*domain.FactoryPriceBook, error) {
		terms, err := s.terms(ctx, cmd)
		if err != nil {
			return nil, err
		}
		return s.store.CreateFactoryPriceBookDraft(ctx, terms)
	})
}

// UpdateDraft replaces every term of the draft.
func (s *FactoryPriceBookService) UpdateDraft(ctx context.Context, cmd FactoryPriceBookCommand) (*domain.FactoryPriceBook, error) {
	return s.command(ctx, cmd, "factory_price_book_draft_updated", func(ctx context.Context) (*domain.FactoryPriceBook, error) {
		if _, err := s.bookFor(ctx, cmd, domain.FactoryPriceBookDraft); err != nil {
			return nil, err
		}
		terms, err := s.terms(ctx, cmd)
		if err != nil {
			return nil, err
		}
		return s.store.UpdateFactoryPriceBookDraft(ctx, cmd.PriceBookID, terms, cmd.ExpectedRevision)
	})
}

// Activate freezes the terms and the costs the person reviewed under the next
// number. The earlier price lists stay as they are.
func (s *FactoryPriceBookService) Activate(ctx context.Context, cmd FactoryPriceBookCommand) (*domain.FactoryPriceBook, error) {
	return s.command(ctx, cmd, "factory_price_book_activated", func(ctx context.Context) (*domain.FactoryPriceBook, error) {
		draft, err := s.bookFor(ctx, cmd, domain.FactoryPriceBookDraft)
		if err != nil {
			return nil, err
		}
		basis, review, err := s.review(ctx, *draft)
		if err != nil {
			return nil, err
		}
		if review.BasisFingerprint != cmd.ReviewedFingerprint {
			return nil, ErrFactoryPriceBookStale
		}
		if len(review.Issues) > 0 {
			return nil, &FactoryPriceBookNotReadyError{Issues: review.Issues}
		}
		return s.store.ActivateFactoryPriceBook(ctx, draft.ID, basis, review.BasisFingerprint, cmd.ExpectedRevision)
	})
}

// Retire stops offering a price list. What already used it still resolves it.
func (s *FactoryPriceBookService) Retire(ctx context.Context, cmd FactoryPriceBookCommand) (*domain.FactoryPriceBook, error) {
	reason := strings.TrimSpace(cmd.Reason)
	if reason == "" || len([]rune(reason)) > factoryPriceBookReasonMaxLength {
		return nil, ErrInvalidFactoryPriceBook
	}
	return s.command(ctx, cmd, "factory_price_book_retired", func(ctx context.Context) (*domain.FactoryPriceBook, error) {
		if _, err := s.bookFor(ctx, cmd, domain.FactoryPriceBookActive); err != nil {
			return nil, err
		}
		return s.store.RetireFactoryPriceBook(ctx, cmd.PriceBookID, reason, cmd.ExpectedRevision)
	})
}

func (s *FactoryPriceBookService) List(ctx context.Context, actor RelationshipActor, q storage.FactoryPriceBookQuery) (*storage.FactoryPriceBookPage, error) {
	var out *storage.FactoryPriceBookPage
	err := s.within(ctx, actor, func(ctx context.Context) (err error) {
		out, err = s.store.ListFactoryPriceBooks(ctx, q)
		return err
	})
	return out, err
}

func (s *FactoryPriceBookService) Get(ctx context.Context, actor RelationshipActor, id string) (*domain.FactoryPriceBook, error) {
	var out *domain.FactoryPriceBook
	err := s.within(ctx, actor, func(ctx context.Context) (err error) {
		out, err = s.store.GetFactoryPriceBook(ctx, id)
		return err
	})
	return out, err
}

// Review shows what each product costs the factory and its stores and, for a
// draft, what keeps it from being activated.
func (s *FactoryPriceBookService) Review(ctx context.Context, actor RelationshipActor, id string) (*FactoryPriceBookReview, error) {
	var out *FactoryPriceBookReview
	err := s.within(ctx, actor, func(ctx context.Context) error {
		book, err := s.store.GetFactoryPriceBook(ctx, id)
		if err != nil {
			return err
		}
		_, out, err = s.review(ctx, *book)
		return err
	})
	return out, err
}

func (s *FactoryPriceBookService) review(ctx context.Context, book domain.FactoryPriceBook) (domain.Catalog, *FactoryPriceBookReview, error) {
	publication, err := s.store.GetCatalogPublication(ctx, book.PublicationID)
	if err != nil {
		return domain.Catalog{}, nil, err
	}
	content, err := s.store.GetCatalogPublicationContent(ctx, book.PublicationID)
	if err != nil {
		return domain.Catalog{}, nil, err
	}
	var basis domain.Catalog
	if book.Status == domain.FactoryPriceBookDraft {
		live, err := s.store.GetFullCatalog(ctx)
		if err != nil {
			return domain.Catalog{}, nil, err
		}
		basis = engine.FactoryPriceBasis(live, publication.ProductIDs)
	} else {
		frozen, err := s.store.GetFactoryPriceBasis(ctx, book.ID)
		if err != nil {
			return domain.Catalog{}, nil, err
		}
		basis = *frozen
	}
	out := &FactoryPriceBookReview{PriceBook: book, BasisFingerprint: book.BasisFingerprint}
	if out.Examples, out.Issues, err = engine.ReviewFactoryPrices(basis, *content, book.FactoryPriceTerms); err != nil {
		return domain.Catalog{}, nil, err
	}
	if book.Status != domain.FactoryPriceBookDraft {
		return basis, out, nil
	}
	if out.BasisFingerprint, err = domain.CatalogPublicationHash(basis); err != nil {
		return domain.Catalog{}, nil, err
	}
	if publication.Status != domain.CatalogPublicationPublished {
		out.Issues = append(out.Issues, domain.FactoryPriceIssue{Code: domain.FactoryPriceIssueCatalogNotOffered})
	}
	if book.EffectiveTo != nil && !book.EffectiveTo.After(time.Now()) {
		out.Issues = append(out.Issues, domain.FactoryPriceIssue{Code: domain.FactoryPriceIssueValidityOver})
	}
	return basis, out, nil
}

// terms checks what the person wrote and that the version of the catalog is
// one the factory published.
func (s *FactoryPriceBookService) terms(ctx context.Context, cmd FactoryPriceBookCommand) (domain.FactoryPriceTerms, error) {
	terms, ok := cmd.Terms.Normalized()
	if !ok {
		return terms, ErrInvalidFactoryPriceBook
	}
	publication, err := s.store.GetCatalogPublication(ctx, terms.PublicationID)
	if err != nil {
		return terms, err
	}
	if publication.Status == domain.CatalogPublicationDraft {
		return terms, storage.ErrCatalogPublicationNotFound
	}
	return terms, nil
}

func (s *FactoryPriceBookService) bookFor(ctx context.Context, cmd FactoryPriceBookCommand, status domain.FactoryPriceBookStatus) (*domain.FactoryPriceBook, error) {
	book, err := s.store.GetFactoryPriceBook(ctx, cmd.PriceBookID)
	if err != nil {
		return nil, err
	}
	if book.Revision != cmd.ExpectedRevision {
		return nil, storage.ErrVersionConflict
	}
	if book.Status != status {
		return nil, ErrFactoryPriceBookStatusConflict
	}
	return book, nil
}

// within opens one coherent view of the catalog: the review and what is
// activated come from the same moment.
func (s *FactoryPriceBookService) within(ctx context.Context, actor RelationshipActor, run func(context.Context) error) error {
	return s.store.WithinTenantTx(storage.WithConsistentCatalogTx(ctx), tenantOf(ctx, actor), run)
}

func (s *FactoryPriceBookService) command(ctx context.Context, cmd FactoryPriceBookCommand, event string,
	run func(context.Context) (*domain.FactoryPriceBook, error),
) (*domain.FactoryPriceBook, error) {
	var out *domain.FactoryPriceBook
	err := s.within(ctx, cmd.RelationshipActor, func(ctx context.Context) error {
		organization, err := s.store.GetOrganizationByID(ctx, cmd.OrganizationID)
		if err != nil {
			return err
		}
		if organization.Type != domain.OrganizationTypeFactory {
			return ErrFactoryPriceBookNotAFactory
		}
		book, err := run(ctx)
		if err != nil {
			return err
		}
		// Neither prices nor factors: the history is read by more people.
		details := map[string]interface{}{"price_book_id": book.ID, "revision": book.Revision, "publication_id": book.PublicationID, "name": book.Name}
		if book.Version > 0 {
			details["version"] = book.Version
		}
		if book.RetireReason != "" {
			details["reason"] = book.RetireReason
		}
		if err := s.store.InsertSecurityAuditEvent(ctx, storage.SecurityAuditEvent{EventType: event, ActorUserID: cmd.UserID,
			OrganizationID: cmd.OrganizationID, IP: cmd.IP, RequestID: cmd.RequestID, Details: details}); err != nil {
			return err
		}
		out = book
		return nil
	})
	return out, err
}
