package application

import (
	"context"
	"errors"
	"slices"

	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/storage"
)

// Contrato: la tienda se suscribe al catálogo de su fábrica y decide cuándo
// pasa a una versión nueva (#454).

var (
	ErrCatalogSubscriptionNotOfStore = errors.New("only the store changes its catalog subscription")
	ErrCatalogSubscriptionEnded      = errors.New("the catalog subscription ended")
	ErrInvalidStoreCatalogProduct    = errors.New("invalid commercial data of a store product")
)

type CatalogSubscriptionCommand struct {
	RelationshipActor
	RelationshipID  string
	SubscriptionID  string
	PublicationID   string
	ExpectedVersion int64
}

// CatalogFactoryOffer is a catalog the store may start using.
type CatalogFactoryOffer struct {
	Relationship domain.OrganizationRelationship
	Offer        domain.CatalogOffer
}

// CatalogUpdateReview is what the store reads before it moves. A nil Update
// means that there is nothing to apply now.
type CatalogUpdateReview struct {
	Subscription domain.StoreCatalogSubscription
	Update       *domain.CatalogOffer
	Changes      []domain.CatalogPublicationChange
	// CustomizedProductIDs are the products that change or leave and that the
	// store presents in its own way.
	CustomizedProductIDs []string
}

// StoreCatalogContent is a version with what the store says of its products.
type StoreCatalogContent struct {
	domain.CatalogPublicationContent
	Overlays map[string]domain.StoreCatalogOverlay
}

// StoreCatalogProductCommand replaces what the store says of one product.
// ExpectedVersion is 0 when it has said nothing yet.
type StoreCatalogProductCommand struct {
	RelationshipActor
	SubscriptionID  string
	ExpectedVersion int64
	Overlay         domain.StoreCatalogOverlay
}

func (r CatalogUpdateReview) Breaking() bool {
	return slices.ContainsFunc(r.Changes, func(change domain.CatalogPublicationChange) bool { return change.Breaking })
}

type CatalogSubscriptionStore interface {
	RelationshipStore
	ListCatalogSubscriptions(context.Context, string, int) (*storage.CatalogSubscriptionPage, error)
	GetCatalogSubscription(context.Context, string) (*domain.StoreCatalogSubscription, error)
	GetCatalogOffer(context.Context, string) (*domain.CatalogOffer, error)
	GetStoreCatalogContent(context.Context, string) (*domain.CatalogPublicationContent, error)
	CreateCatalogSubscription(context.Context, domain.OrganizationRelationship, string) (*domain.StoreCatalogSubscription, error)
	ApplyCatalogVersion(context.Context, string, string, int64) (*domain.StoreCatalogSubscription, error)
	EndCatalogSubscription(context.Context, string, int64) (*domain.StoreCatalogSubscription, error)
	ListStoreCatalogOverlays(context.Context, string) (map[string]domain.StoreCatalogOverlay, error)
	SaveStoreCatalogOverlay(context.Context, string, domain.StoreCatalogOverlay, int64) (*domain.StoreCatalogOverlay, error)
	InsertSecurityAuditEvent(context.Context, storage.SecurityAuditEvent) error
	GetFullCatalog(context.Context) (domain.Catalog, error)
	MatchStoreCatalogRecipes(context.Context, string, []string, []string) ([]*bool, error)
	ListStoreCatalogCopyDecisions(context.Context, string) (map[string]domain.StoreCatalogCopyDecision, error)
	SaveStoreCatalogCopyDecisions(context.Context, string, string, []domain.StoreCatalogCopyDecision) error
}

type CatalogSubscriptionService struct {
	store         CatalogSubscriptionStore
	relationships *RelationshipService
}

func NewCatalogSubscriptionService(store CatalogSubscriptionStore) *CatalogSubscriptionService {
	return &CatalogSubscriptionService{store: store, relationships: NewRelationshipService(store)}
}

// List and Get answer both parties: the database shows each its own rows.
func (s *CatalogSubscriptionService) List(ctx context.Context, cursor string, limit int) (*storage.CatalogSubscriptionPage, error) {
	return s.store.ListCatalogSubscriptions(ctx, cursor, limit)
}

func (s *CatalogSubscriptionService) Get(ctx context.Context, id string) (*domain.StoreCatalogSubscription, error) {
	return s.store.GetCatalogSubscription(ctx, id)
}

// Offers lists the catalogs the store may use and does not use yet.
func (s *CatalogSubscriptionService) Offers(ctx context.Context, organizationID string) ([]CatalogFactoryOffer, error) {
	out := []CatalogFactoryOffer{}
	used := map[string]bool{}
	for cursor := ""; ; {
		page, err := s.store.ListCatalogSubscriptions(ctx, cursor, 100)
		if err != nil {
			return nil, err
		}
		for _, item := range page.Items {
			if item.Status != domain.CatalogSubscriptionEnded {
				used[item.Relationship.ID] = true
			}
		}
		if cursor = page.NextCursor; cursor == "" {
			break
		}
	}
	query := storage.RelationshipQuery{Status: domain.RelationshipStatusActive, Limit: 100}
	for {
		page, err := s.store.ListOrganizationRelationships(ctx, query)
		if err != nil {
			return nil, err
		}
		for _, item := range page.Items {
			if used[item.ID] || !item.UsableAt(s.relationships.now()) || !item.Grants(organizationID, domain.RelationshipCatalogConsume) {
				continue
			}
			offer, err := s.store.GetCatalogOffer(ctx, item.ID)
			if err != nil {
				return nil, err
			}
			if offer != nil {
				out = append(out, CatalogFactoryOffer{Relationship: item, Offer: *offer})
			}
		}
		if query.Cursor = page.NextCursor; query.Cursor == "" {
			return out, nil
		}
	}
}

// Subscribe starts using the version the factory offers now.
func (s *CatalogSubscriptionService) Subscribe(ctx context.Context, cmd CatalogSubscriptionCommand) (*domain.StoreCatalogSubscription, error) {
	var out *domain.StoreCatalogSubscription
	err := s.store.WithinTenantTx(ctx, cmd.tenant(), func(ctx context.Context) error {
		relationship, err := s.authorize(ctx, cmd, cmd.RelationshipID, domain.RelationshipCatalogConsume)
		if err != nil {
			return err
		}
		offer, err := s.store.GetCatalogOffer(ctx, relationship.ID)
		if err != nil {
			return err
		}
		if offer == nil || offer.PublicationID != cmd.PublicationID {
			return storage.ErrCatalogVersionUnavailable
		}
		if out, err = s.store.CreateCatalogSubscription(ctx, *relationship, offer.PublicationID); err != nil {
			return err
		}
		return s.audit(ctx, cmd, "relationship_catalog_subscribed", 0, *out)
	})
	return out, err
}

// ReviewUpdate says what changes if the store moves to the newer version.
func (s *CatalogSubscriptionService) ReviewUpdate(ctx context.Context, organizationID, id string) (*CatalogUpdateReview, error) {
	subscription, err := s.ownSubscription(ctx, organizationID, id)
	if err != nil {
		return nil, err
	}
	review := &CatalogUpdateReview{Subscription: *subscription, Changes: []domain.CatalogPublicationChange{}, CustomizedProductIDs: []string{}}
	if !subscription.CanUpdate() {
		return review, nil
	}
	used, err := s.store.GetStoreCatalogContent(ctx, subscription.PublicationID)
	if err != nil {
		return nil, err
	}
	next, err := s.store.GetStoreCatalogContent(ctx, subscription.Update.PublicationID)
	if err != nil {
		return nil, err
	}
	review.Update, review.Changes = subscription.Update, domain.CompareCatalogPublications(*used, *next)
	overlays, err := s.store.ListStoreCatalogOverlays(ctx, subscription.Factory().ID)
	if err != nil {
		return nil, err
	}
	for _, change := range review.Changes {
		if _, ok := overlays[change.ID]; ok && change.Kind != domain.CatalogProductAdded {
			review.CustomizedProductIDs = append(review.CustomizedProductIDs, change.ID)
		}
	}
	return review, nil
}

// Content is what the store sells: the version in use, or another one it may
// read, as the store presents it. A version the store cannot read and one that
// does not exist answer the same.
func (s *CatalogSubscriptionService) Content(ctx context.Context, organizationID, id, publicationID string, includeHidden bool) (*StoreCatalogContent, error) {
	subscription, err := s.ownSubscription(ctx, organizationID, id)
	if err != nil {
		return nil, err
	}
	if publicationID == "" {
		publicationID = subscription.PublicationID
	}
	content, err := s.store.GetStoreCatalogContent(ctx, publicationID)
	if err != nil {
		return nil, err
	}
	overlays, err := s.store.ListStoreCatalogOverlays(ctx, subscription.Factory().ID)
	if err != nil {
		return nil, err
	}
	return &StoreCatalogContent{CatalogPublicationContent: domain.ArrangeStoreCatalog(*content, overlays, includeHidden), Overlays: overlays}, nil
}

// SetProduct replaces what the store says of a product it has. The product of
// the factory, and what other stores say of it, stay as they are.
func (s *CatalogSubscriptionService) SetProduct(ctx context.Context, cmd StoreCatalogProductCommand) (*domain.StoreCatalogOverlay, error) {
	overlay, ok := cmd.Overlay.Normalized()
	if !ok {
		return nil, ErrInvalidStoreCatalogProduct
	}
	var out *domain.StoreCatalogOverlay
	err := s.store.WithinTenantTx(ctx, cmd.tenant(), func(ctx context.Context) error {
		subscription, err := s.ownSubscription(ctx, cmd.OrganizationID, cmd.SubscriptionID)
		if err != nil {
			return err
		}
		if subscription.Status == domain.CatalogSubscriptionEnded {
			return ErrCatalogSubscriptionEnded
		}
		content, err := s.store.GetStoreCatalogContent(ctx, subscription.PublicationID)
		if err != nil {
			return err
		}
		index := slices.IndexFunc(content.Items, func(item domain.CatalogPublicationItem) bool { return item.Product.ProductID == overlay.ProductID })
		if index < 0 {
			return storage.ErrStoreCatalogProductNotFound
		}
		before, err := s.store.ListStoreCatalogOverlays(ctx, subscription.Factory().ID)
		if err != nil {
			return err
		}
		if out, err = s.store.SaveStoreCatalogOverlay(ctx, subscription.Factory().ID, overlay, cmd.ExpectedVersion); err != nil {
			return err
		}
		details := map[string]any{"name": content.Items[index].Product.Name, "hidden": out.Hidden, "unavailable": out.Unavailable,
			"product_id": out.ProductID, "subscription_id": subscription.ID, "version": out.Version}
		if out.RetailPrice != nil {
			details["retail_price"], details["retail_currency"] = *out.RetailPrice, out.RetailCurrency
		}
		if old := before[out.ProductID].RetailPrice; old != nil && (out.RetailPrice == nil || *old != *out.RetailPrice) {
			details["previous_retail_price"] = *old
		}
		// Only in the trail of the store: the factory does not learn its prices.
		return s.store.InsertSecurityAuditEvent(ctx, storage.SecurityAuditEvent{EventType: "store_catalog_product_changed",
			ActorUserID: cmd.UserID, OrganizationID: cmd.OrganizationID, IP: cmd.IP, RequestID: cmd.RequestID, Details: details})
	})
	if err != nil {
		return nil, err
	}
	return out, nil
}

// ApplyUpdate moves the store to the version the person reviewed.
func (s *CatalogSubscriptionService) ApplyUpdate(ctx context.Context, cmd CatalogSubscriptionCommand) (*domain.StoreCatalogSubscription, error) {
	return s.change(ctx, cmd, "relationship_catalog_updated", func(ctx context.Context, before domain.StoreCatalogSubscription) (*domain.StoreCatalogSubscription, error) {
		for _, capability := range []domain.RelationshipCapability{domain.RelationshipCatalogConsume, domain.RelationshipCatalogReceiveUpdates} {
			if _, err := s.authorize(ctx, cmd, before.Relationship.ID, capability); err != nil {
				return nil, err
			}
		}
		return s.store.ApplyCatalogVersion(ctx, before.ID, cmd.PublicationID, cmd.ExpectedVersion)
	})
}

// End stops using the catalog. The store may do it whatever the state of the
// relationship; what it sold still resolves its version.
func (s *CatalogSubscriptionService) End(ctx context.Context, cmd CatalogSubscriptionCommand) (*domain.StoreCatalogSubscription, error) {
	return s.change(ctx, cmd, "relationship_catalog_ended", func(ctx context.Context, before domain.StoreCatalogSubscription) (*domain.StoreCatalogSubscription, error) {
		return s.store.EndCatalogSubscription(ctx, before.ID, cmd.ExpectedVersion)
	})
}

func (s *CatalogSubscriptionService) change(ctx context.Context, cmd CatalogSubscriptionCommand, event string,
	run func(context.Context, domain.StoreCatalogSubscription) (*domain.StoreCatalogSubscription, error),
) (*domain.StoreCatalogSubscription, error) {
	var out *domain.StoreCatalogSubscription
	err := s.store.WithinTenantTx(ctx, cmd.tenant(), func(ctx context.Context) error {
		before, err := s.ownSubscription(ctx, cmd.OrganizationID, cmd.SubscriptionID)
		if err != nil {
			return err
		}
		if before.Version != cmd.ExpectedVersion {
			return storage.ErrVersionConflict
		}
		if before.Status == domain.CatalogSubscriptionEnded {
			return ErrCatalogSubscriptionEnded
		}
		if out, err = run(ctx, *before); err != nil {
			return err
		}
		return s.audit(ctx, cmd, event, before.CatalogVersion, *out)
	})
	if err != nil {
		return nil, err
	}
	return out, nil
}

func (s *CatalogSubscriptionService) ownSubscription(ctx context.Context, organizationID, id string) (*domain.StoreCatalogSubscription, error) {
	subscription, err := s.store.GetCatalogSubscription(ctx, id)
	if err != nil {
		return nil, err
	}
	if subscription.Store().ID != organizationID {
		return nil, ErrCatalogSubscriptionNotOfStore
	}
	return subscription, nil
}

func (s *CatalogSubscriptionService) authorize(ctx context.Context, cmd CatalogSubscriptionCommand, relationshipID string, capability domain.RelationshipCapability) (*domain.OrganizationRelationship, error) {
	return s.relationships.AuthorizeRelationshipAction(ctx, RelationshipAction{RelationshipActor: cmd.RelationshipActor, RelationshipID: relationshipID, Capability: capability})
}

func (s *CatalogSubscriptionService) audit(ctx context.Context, cmd CatalogSubscriptionCommand, event string, previous int64, after domain.StoreCatalogSubscription) error {
	details := relationshipAuditDetails(cmd.RelationshipActor, "", after.Relationship)
	details["subscription_id"], details["publication_id"], details["catalog_version"] = after.ID, after.PublicationID, after.CatalogVersion
	if previous > 0 && previous != after.CatalogVersion {
		details["previous_catalog_version"] = previous
	}
	return s.store.InsertRelationshipAuditEvent(ctx, after.Relationship.ID, storage.SecurityAuditEvent{
		EventType: event, ActorUserID: cmd.UserID, OrganizationID: cmd.OrganizationID, IP: cmd.IP, RequestID: cmd.RequestID, Details: details,
	})
}
