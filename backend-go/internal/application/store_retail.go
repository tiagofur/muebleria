package application

import (
	"context"
	"errors"
	"slices"
	"time"

	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/storage"
)

// Contrato: la tienda decide sus precios al público sobre lo que paga a la
// fábrica (#455). La fábrica no se entera.

var (
	ErrInvalidStoreRetail = errors.New("invalid retail prices")
	// ErrStoreRetailNotDefined: the store has not said how it sets its prices.
	ErrStoreRetailNotDefined = errors.New("the store has no retail prices for this factory")
)

type StoreRetailCommand struct {
	RelationshipActor
	RelationshipID string
	// ExpectedVersion is the last version the person saw, 0 when there is none.
	ExpectedVersion int64
	Terms           domain.StoreRetailTerms
}

// StoreRetailProduct is a product with its price to the public. Purchase and
// Retail.Gain are only for who manages the store.
type StoreRetailProduct struct {
	ProductID   string
	Code        string
	Name        string
	Hidden      bool
	Unavailable bool
	Purchase    *float64
	Retail      domain.StoreRetailPrice
}

type StoreRetailPriceList struct {
	Policy   domain.StoreRetailPolicy
	Products []StoreRetailProduct
}

type StoreRetailStore interface {
	RelationshipStore
	GetCatalogSubscriptionOf(context.Context, string) (*domain.StoreCatalogSubscription, error)
	GetStoreCatalogContent(context.Context, string) (*domain.CatalogPublicationContent, error)
	ListStoreCatalogOverlays(context.Context, string) (map[string]domain.StoreCatalogOverlay, error)
	ListStorePrices(context.Context) ([]domain.StorePriceList, error)
	ListStoreRetailPolicies(context.Context, storage.StoreRetailPolicyQuery) (*storage.StoreRetailPolicyPage, error)
	GetStoreRetailPolicyInForce(context.Context, string) (*domain.StoreRetailPolicy, error)
	CreateStoreRetailPolicy(context.Context, string, domain.StoreRetailTerms, int64) (*domain.StoreRetailPolicy, error)
	InsertSecurityAuditEvent(context.Context, storage.SecurityAuditEvent) error
}

type StoreRetailService struct {
	store StoreRetailStore
	now   func() time.Time
}

func NewStoreRetailService(store StoreRetailStore) *StoreRetailService {
	return &StoreRetailService{store: store, now: time.Now}
}

// List is the history of the store with one factory. It stays readable
// whatever the state of the relationship.
func (s *StoreRetailService) List(ctx context.Context, organizationID, relationshipID string, q storage.StoreRetailPolicyQuery) (*storage.StoreRetailPolicyPage, error) {
	relationship, err := s.store.GetOrganizationRelationship(ctx, relationshipID)
	if err != nil {
		return nil, err
	}
	if relationship.Manufacturer() == organizationID {
		return nil, ErrCatalogSubscriptionNotOfStore
	}
	q.FactoryID = relationship.Manufacturer()
	return s.store.ListStoreRetailPolicies(ctx, q)
}

// Preview calculates every price, hidden products included, and saves nothing.
func (s *StoreRetailService) Preview(ctx context.Context, cmd StoreRetailCommand) ([]StoreRetailProduct, error) {
	terms, ok := cmd.Terms.Normalized()
	if !ok {
		return nil, ErrInvalidStoreRetail
	}
	at := s.now()
	if terms.EffectiveFrom != nil && terms.EffectiveFrom.After(at) {
		at = *terms.EffectiveFrom
	}
	var out []StoreRetailProduct
	err := s.store.WithinTenantTx(ctx, tenantOf(ctx, cmd.RelationshipActor), func(ctx context.Context) error {
		subscription, err := s.catalog(ctx, cmd.OrganizationID, cmd.RelationshipID)
		if err != nil {
			return err
		}
		out, err = s.products(ctx, *subscription, terms, at, true)
		return err
	})
	return out, err
}

// Change adds a version. It rules from now or from a later date; what was
// quoted before stays as it was.
func (s *StoreRetailService) Change(ctx context.Context, cmd StoreRetailCommand) (*domain.StoreRetailPolicy, error) {
	terms, ok := cmd.Terms.Normalized()
	if !ok || cmd.ExpectedVersion < 0 {
		return nil, ErrInvalidStoreRetail
	}
	var out *domain.StoreRetailPolicy
	err := s.store.WithinTenantTx(ctx, tenantOf(ctx, cmd.RelationshipActor), func(ctx context.Context) error {
		subscription, err := s.catalog(ctx, cmd.OrganizationID, cmd.RelationshipID)
		if err != nil {
			return err
		}
		factory := subscription.Factory()
		if out, err = s.store.CreateStoreRetailPolicy(ctx, factory.ID, terms, cmd.ExpectedVersion); err != nil {
			return err
		}
		// Only in the trail of the store: the factory does not learn its prices.
		return s.store.InsertSecurityAuditEvent(ctx, storage.SecurityAuditEvent{EventType: "store_retail_prices_changed",
			ActorUserID: cmd.UserID, OrganizationID: cmd.OrganizationID, IP: cmd.IP, RequestID: cmd.RequestID, Details: map[string]any{
				"factory_name": factory.Name, "price_version": out.Version, "effective_from": out.EffectiveFrom,
				"markup_percent": out.MarkupPercent, "seller_discount_percent": out.SellerDiscountPercent, "manager_discount_percent": out.ManagerDiscountPercent,
				"promotion_count": len(out.Promotions), "retail_policy_id": out.ID, "relationship_id": cmd.RelationshipID}})
	})
	if err != nil {
		return nil, err
	}
	return out, nil
}

// Prices is what the store charges now. Hidden products are only for who
// manages the store.
func (s *StoreRetailService) Prices(ctx context.Context, organizationID, relationshipID string, manager bool) (*StoreRetailPriceList, error) {
	subscription, err := s.catalog(ctx, organizationID, relationshipID)
	if err != nil {
		return nil, err
	}
	policy, err := s.store.GetStoreRetailPolicyInForce(ctx, subscription.Factory().ID)
	if err != nil {
		return nil, err
	}
	if policy == nil {
		return nil, ErrStoreRetailNotDefined
	}
	products, err := s.products(ctx, *subscription, policy.StoreRetailTerms, s.now(), manager)
	if err != nil {
		return nil, err
	}
	return &StoreRetailPriceList{Policy: *policy, Products: products}, nil
}

// catalog is the one the store uses under a relationship that works now.
func (s *StoreRetailService) catalog(ctx context.Context, organizationID, relationshipID string) (*domain.StoreCatalogSubscription, error) {
	subscription, err := s.store.GetCatalogSubscriptionOf(ctx, relationshipID)
	if err != nil {
		return nil, err
	}
	if subscription.Store().ID != organizationID {
		return nil, ErrCatalogSubscriptionNotOfStore
	}
	if subscription.Status != domain.CatalogSubscriptionActive {
		return nil, ErrRelationshipNotActive
	}
	return subscription, nil
}

func (s *StoreRetailService) products(ctx context.Context, subscription domain.StoreCatalogSubscription, terms domain.StoreRetailTerms, at time.Time, manager bool) ([]StoreRetailProduct, error) {
	content, err := s.store.GetStoreCatalogContent(ctx, subscription.PublicationID)
	if err != nil {
		return nil, err
	}
	overlays, err := s.store.ListStoreCatalogOverlays(ctx, subscription.Factory().ID)
	if err != nil {
		return nil, err
	}
	lists, err := s.store.ListStorePrices(ctx)
	if err != nil {
		return nil, err
	}
	purchases := map[string]float64{}
	var bought domain.StorePriceList
	if i := slices.IndexFunc(lists, func(list domain.StorePriceList) bool { return list.Relationship.ID == subscription.Relationship.ID }); i >= 0 {
		bought = lists[i]
		for _, price := range bought.Prices {
			purchases[price.ProductID] = price.Price
		}
	}
	out := []StoreRetailProduct{}
	for _, item := range domain.ArrangeStoreCatalog(*content, overlays, manager).Items {
		product, overlay := item.Product, overlays[item.Product.ProductID]
		line := StoreRetailProduct{ProductID: product.ProductID, Code: product.Code, Name: product.Name, Hidden: overlay.Hidden, Unavailable: overlay.Unavailable}
		if overlay.DisplayName != "" {
			line.Name = overlay.DisplayName
		}
		if price, ok := purchases[product.ProductID]; ok {
			line.Purchase = &price
		}
		line.Retail = terms.Price(domain.StoreRetailInput{ProductID: product.ProductID, Purchase: line.Purchase, PurchaseCurrency: bought.Currency,
			PurchaseTaxIncluded: bought.TaxIncluded, Fixed: overlay.RetailPrice, FixedCurrency: overlay.RetailCurrency}, at)
		out = append(out, line)
	}
	return out, nil
}
