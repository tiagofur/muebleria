package application

import (
	"context"
	"errors"
	"slices"
	"strings"

	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/domain/engine"
	"github.com/tiagofur/muebles-backend/internal/storage"
)

// Contrato: la fábrica prepara, publica y retira versiones de su catálogo
// para sus tiendas (#454).

var (
	ErrInvalidCatalogPublication        = errors.New("invalid catalog publication command")
	ErrCatalogPublicationNotAFactory    = errors.New("only a factory publishes its catalog")
	ErrCatalogPublicationStatusConflict = errors.New("catalog publication status conflict")
	// ErrCatalogPublicationStale: the catalog is not the one the person reviewed.
	ErrCatalogPublicationStale = errors.New("the catalog changed after the review")
)

// CatalogPublicationNotReadyError says what keeps a draft from being published.
type CatalogPublicationNotReadyError struct {
	Issues []domain.CatalogPublicationIssue
}

func (e *CatalogPublicationNotReadyError) Error() string { return "the catalog draft is not ready" }

const (
	catalogPublicationNotesMaxLength  = 1000
	catalogPublicationReasonMaxLength = 500
)

// CatalogPublicationCommand is a command of one person over one publication.
type CatalogPublicationCommand struct {
	RelationshipActor
	PublicationID    string
	ExpectedRevision int64
	ProductIDs       []string
	Notes            string
	// ReviewedFingerprint is the source fingerprint the person reviewed.
	ReviewedFingerprint string
	Reason              string
}

// CatalogPublicationReview is what a publication changes and what it lacks.
type CatalogPublicationReview struct {
	Publication       domain.CatalogPublication
	Base              *domain.CatalogPublication
	Changes           []domain.CatalogPublicationChange
	Issues            []domain.CatalogPublicationIssue
	ProductCount      int
	SourceFingerprint string
}

func (r CatalogPublicationReview) Breaking() bool {
	return slices.ContainsFunc(r.Changes, func(change domain.CatalogPublicationChange) bool { return change.Breaking })
}

type CatalogPublicationStore interface {
	WithinTenantTx(context.Context, storage.TenantActor, func(context.Context) error) error
	GetOrganizationByID(context.Context, string) (*domain.Organization, error)
	GetFullCatalog(context.Context) (domain.Catalog, error)
	GetCatalogPublication(context.Context, string) (*domain.CatalogPublication, error)
	PreviousCatalogPublication(context.Context, int64) (*domain.CatalogPublication, error)
	GetCatalogPublicationContent(context.Context, string) (*domain.CatalogPublicationContent, error)
	CreateCatalogPublicationDraft(context.Context, []string, string) (*domain.CatalogPublication, error)
	UpdateCatalogPublicationDraft(context.Context, string, []string, string, int64) (*domain.CatalogPublication, error)
	PublishCatalogPublication(context.Context, string, domain.CatalogPublicationContent, int64) (*domain.CatalogPublication, error)
	RetireCatalogPublication(context.Context, string, string, int64) (*domain.CatalogPublication, error)
	ListCatalogPublications(context.Context, storage.CatalogPublicationQuery) (*storage.CatalogPublicationPage, error)
	InsertSecurityAuditEvent(context.Context, storage.SecurityAuditEvent) error
}

type CatalogPublicationService struct{ store CatalogPublicationStore }

func NewCatalogPublicationService(store CatalogPublicationStore) *CatalogPublicationService {
	return &CatalogPublicationService{store: store}
}

// CreateDraft starts the next version. A factory has one draft at a time.
func (s *CatalogPublicationService) CreateDraft(ctx context.Context, cmd CatalogPublicationCommand) (*domain.CatalogPublication, error) {
	products, notes, err := catalogDraftSelection(cmd)
	if err != nil {
		return nil, err
	}
	return s.command(ctx, cmd, func(ctx context.Context) (*domain.CatalogPublication, *storage.SecurityAuditEvent, error) {
		out, err := s.store.CreateCatalogPublicationDraft(ctx, products, notes)
		if err != nil {
			return nil, nil, err
		}
		return out, &storage.SecurityAuditEvent{EventType: "catalog_publication_draft_created",
			Details: map[string]interface{}{"product_count": len(products)}}, nil
	})
}

// UpdateDraft replaces the chosen furniture and the notes.
func (s *CatalogPublicationService) UpdateDraft(ctx context.Context, cmd CatalogPublicationCommand) (*domain.CatalogPublication, error) {
	products, notes, err := catalogDraftSelection(cmd)
	if err != nil {
		return nil, err
	}
	return s.command(ctx, cmd, func(ctx context.Context) (*domain.CatalogPublication, *storage.SecurityAuditEvent, error) {
		if _, err := s.publicationFor(ctx, cmd, domain.CatalogPublicationDraft); err != nil {
			return nil, nil, err
		}
		out, err := s.store.UpdateCatalogPublicationDraft(ctx, cmd.PublicationID, products, notes, cmd.ExpectedRevision)
		if err != nil {
			return nil, nil, err
		}
		return out, &storage.SecurityAuditEvent{EventType: "catalog_publication_draft_updated",
			Details: map[string]interface{}{"product_count": len(products)}}, nil
	})
}

// Publish freezes the catalog the person reviewed under the next number. The
// earlier publications stay as they are.
func (s *CatalogPublicationService) Publish(ctx context.Context, cmd CatalogPublicationCommand) (*domain.CatalogPublication, error) {
	return s.command(ctx, cmd, func(ctx context.Context) (*domain.CatalogPublication, *storage.SecurityAuditEvent, error) {
		draft, err := s.publicationFor(ctx, cmd, domain.CatalogPublicationDraft)
		if err != nil {
			return nil, nil, err
		}
		content, review, err := s.review(ctx, *draft)
		if err != nil {
			return nil, nil, err
		}
		if review.SourceFingerprint != cmd.ReviewedFingerprint {
			return nil, nil, ErrCatalogPublicationStale
		}
		if len(review.Issues) > 0 {
			return nil, nil, &CatalogPublicationNotReadyError{Issues: review.Issues}
		}
		out, err := s.store.PublishCatalogPublication(ctx, draft.ID, *content, cmd.ExpectedRevision)
		if err != nil {
			return nil, nil, err
		}
		return out, &storage.SecurityAuditEvent{EventType: "catalog_publication_published", Details: map[string]interface{}{
			"version": out.Version, "product_count": review.ProductCount, "breaking": review.Breaking(), "content_fingerprint": out.ContentFingerprint,
		}}, nil
	})
}

// Retire stops offering a publication. What already used it still resolves it.
func (s *CatalogPublicationService) Retire(ctx context.Context, cmd CatalogPublicationCommand) (*domain.CatalogPublication, error) {
	reason := strings.TrimSpace(cmd.Reason)
	if reason == "" || len([]rune(reason)) > catalogPublicationReasonMaxLength {
		return nil, ErrInvalidCatalogPublication
	}
	return s.command(ctx, cmd, func(ctx context.Context) (*domain.CatalogPublication, *storage.SecurityAuditEvent, error) {
		if _, err := s.publicationFor(ctx, cmd, domain.CatalogPublicationPublished); err != nil {
			return nil, nil, err
		}
		out, err := s.store.RetireCatalogPublication(ctx, cmd.PublicationID, reason, cmd.ExpectedRevision)
		if err != nil {
			return nil, nil, err
		}
		return out, &storage.SecurityAuditEvent{EventType: "catalog_publication_retired",
			Details: map[string]interface{}{"version": out.Version, "reason": reason}}, nil
	})
}

func (s *CatalogPublicationService) List(ctx context.Context, actor RelationshipActor, q storage.CatalogPublicationQuery) (*storage.CatalogPublicationPage, error) {
	var out *storage.CatalogPublicationPage
	err := s.within(ctx, actor, func(ctx context.Context) (err error) {
		out, err = s.store.ListCatalogPublications(ctx, q)
		return err
	})
	return out, err
}

func (s *CatalogPublicationService) Get(ctx context.Context, actor RelationshipActor, id string) (*domain.CatalogPublication, error) {
	var out *domain.CatalogPublication
	err := s.within(ctx, actor, func(ctx context.Context) (err error) {
		out, err = s.store.GetCatalogPublication(ctx, id)
		return err
	})
	return out, err
}

// Review compares a publication with the one before and, for a draft, lists
// what keeps it from being published.
func (s *CatalogPublicationService) Review(ctx context.Context, actor RelationshipActor, id string) (*CatalogPublicationReview, error) {
	var out *CatalogPublicationReview
	err := s.within(ctx, actor, func(ctx context.Context) error {
		publication, err := s.store.GetCatalogPublication(ctx, id)
		if err != nil {
			return err
		}
		_, out, err = s.review(ctx, *publication)
		return err
	})
	return out, err
}

// Content is what a publication offers. A draft shows today's catalog.
func (s *CatalogPublicationService) Content(ctx context.Context, actor RelationshipActor, id string) (*domain.CatalogPublicationContent, error) {
	var out *domain.CatalogPublicationContent
	err := s.within(ctx, actor, func(ctx context.Context) error {
		publication, err := s.store.GetCatalogPublication(ctx, id)
		if err != nil {
			return err
		}
		out, _, err = s.content(ctx, *publication)
		return err
	})
	return out, err
}

func (s *CatalogPublicationService) content(ctx context.Context, publication domain.CatalogPublication) (*domain.CatalogPublicationContent, []domain.CatalogPublicationIssue, error) {
	if publication.Status != domain.CatalogPublicationDraft {
		content, err := s.store.GetCatalogPublicationContent(ctx, publication.ID)
		return content, []domain.CatalogPublicationIssue{}, err
	}
	catalog, err := s.store.GetFullCatalog(ctx)
	if err != nil {
		return nil, nil, err
	}
	content, issues, err := engine.BuildCatalogPublication(catalog, publication.ProductIDs)
	return &content, issues, err
}

func (s *CatalogPublicationService) review(ctx context.Context, publication domain.CatalogPublication) (*domain.CatalogPublicationContent, *CatalogPublicationReview, error) {
	content, issues, err := s.content(ctx, publication)
	if err != nil {
		return nil, nil, err
	}
	review := &CatalogPublicationReview{Publication: publication, Issues: issues, ProductCount: len(content.Items), Changes: []domain.CatalogPublicationChange{}}
	if review.SourceFingerprint, err = content.SourceFingerprint(); err != nil {
		return nil, nil, err
	}
	draft := publication.Status == domain.CatalogPublicationDraft
	if draft && len(publication.ProductIDs) == 0 {
		review.Issues = append(review.Issues, domain.CatalogPublicationIssue{Code: domain.CatalogIssueNoProducts})
	}
	base, err := s.store.PreviousCatalogPublication(ctx, publication.Version)
	if errors.Is(err, storage.ErrCatalogPublicationNotFound) {
		return content, review, nil
	}
	if err != nil {
		return nil, nil, err
	}
	previous, err := s.store.GetCatalogPublicationContent(ctx, base.ID)
	if err != nil {
		return nil, nil, err
	}
	review.Base, review.Changes = base, domain.CompareCatalogPublications(*previous, *content)
	if draft && base.SourceFingerprint == review.SourceFingerprint {
		review.Issues = append(review.Issues, domain.CatalogPublicationIssue{Code: domain.CatalogIssueUnchanged})
	}
	return content, review, nil
}

func (s *CatalogPublicationService) publicationFor(ctx context.Context, cmd CatalogPublicationCommand, status domain.CatalogPublicationStatus) (*domain.CatalogPublication, error) {
	publication, err := s.store.GetCatalogPublication(ctx, cmd.PublicationID)
	if err != nil {
		return nil, err
	}
	if publication.Revision != cmd.ExpectedRevision {
		return nil, storage.ErrVersionConflict
	}
	if publication.Status != status {
		return nil, ErrCatalogPublicationStatusConflict
	}
	return publication, nil
}

// within opens one coherent view of the catalog: the review and what is
// published come from the same moment.
func (s *CatalogPublicationService) within(ctx context.Context, actor RelationshipActor, run func(context.Context) error) error {
	tenant := actor.tenant()
	if current, ok := storage.TenantActorFromCtx(ctx); ok && current.UserID == tenant.UserID && current.OrganizationID == tenant.OrganizationID {
		// The request already knows more about the person, such as a support session.
		tenant = current
	}
	return s.store.WithinTenantTx(storage.WithConsistentCatalogTx(ctx), tenant, run)
}

func (s *CatalogPublicationService) command(ctx context.Context, cmd CatalogPublicationCommand,
	run func(context.Context) (*domain.CatalogPublication, *storage.SecurityAuditEvent, error),
) (*domain.CatalogPublication, error) {
	var out *domain.CatalogPublication
	err := s.within(ctx, cmd.RelationshipActor, func(ctx context.Context) error {
		organization, err := s.store.GetOrganizationByID(ctx, cmd.OrganizationID)
		if err != nil {
			return err
		}
		if organization.Type != domain.OrganizationTypeFactory {
			return ErrCatalogPublicationNotAFactory
		}
		publication, event, err := run(ctx)
		if err != nil {
			return err
		}
		event.ActorUserID, event.OrganizationID, event.IP, event.RequestID = cmd.UserID, cmd.OrganizationID, cmd.IP, cmd.RequestID
		event.Details["publication_id"], event.Details["revision"] = publication.ID, publication.Revision
		if err := s.store.InsertSecurityAuditEvent(ctx, *event); err != nil {
			return err
		}
		out = publication
		return nil
	})
	return out, err
}

// catalogDraftSelection drops repeated products and keeps the rest in order.
func catalogDraftSelection(cmd CatalogPublicationCommand) ([]string, string, error) {
	notes := strings.TrimSpace(cmd.Notes)
	products := []string{}
	seen := map[string]bool{}
	for _, id := range cmd.ProductIDs {
		if id = strings.ToLower(id); !seen[id] {
			seen[id] = true
			products = append(products, id)
		}
	}
	if len([]rune(notes)) > catalogPublicationNotesMaxLength || len(products) > domain.CatalogPublicationMaxProducts {
		return nil, "", ErrInvalidCatalogPublication
	}
	return products, notes, nil
}
