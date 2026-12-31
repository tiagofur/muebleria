package application

import (
	"context"
	"errors"
	"time"

	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/domain/engine"
	"github.com/tiagofur/muebles-backend/internal/storage"
)

// Contrato: la fábrica decide con qué lista y condiciones compra cada tienda, y
// la tienda ve sus precios (#455).

var (
	ErrInvalidPartnerPrices = errors.New("invalid prices for a store")
	// ErrPartnerPricesNotOfFactory: the actor does not manufacture for the other party.
	ErrPartnerPricesNotOfFactory = errors.New("only the factory of the relationship gives prices")
	// ErrStorePricesNotFound answers the same for a store without prices, a
	// stopped relationship and a relationship of somebody else.
	ErrStorePricesNotFound = errors.New("the store has no prices from this factory")
	// ErrStorePricesNotForSellers: the factory shows them only to who manages the store.
	ErrStorePricesNotForSellers = errors.New("the prices are not shown to sellers")
)

type PartnerPriceCommand struct {
	RelationshipActor
	RelationshipID string
	// ExpectedVersion is the last version the person saw, 0 when there is none.
	ExpectedVersion int64
	Terms           domain.PartnerPriceTerms
}

// PartnerPriceExample is what one product costs the factory and this store.
// Factory only.
type PartnerPriceExample struct {
	domain.FactoryPriceExample
	StorePrice float64
	// Raised: the discount went under the minimum of the factory.
	Raised bool
}

func (e PartnerPriceExample) BelowCost() bool { return e.StorePrice < e.Cost }

// PartnerPricePreview is what the terms give before they are saved.
type PartnerPricePreview struct {
	Currency string
	Examples []PartnerPriceExample
}

type PartnerPriceStore interface {
	FactoryPriceBookStore
	RelationshipStore
	ListPartnerPricePolicies(context.Context, storage.PartnerPricePolicyQuery) (*storage.PartnerPricePolicyPage, error)
	CreatePartnerPricePolicy(context.Context, domain.OrganizationRelationship, domain.PartnerPriceTerms, []domain.PartnerPrice, int64) (*domain.PartnerPricePolicy, error)
	ListStorePrices(context.Context) ([]domain.StorePriceList, error)
	ReviewStoreCatalogCosts(context.Context, string) (*domain.StoreCostsReview, error)
	RemoveStoreCatalogCosts(context.Context, string, int64) (int64, error)
	ReviewStoreCatalogRecipes(context.Context, string) (*domain.StoreRecipesReview, error)
	WithholdStoreCatalogRecipes(context.Context, string) error
}

type PartnerPriceService struct {
	store PartnerPriceStore
	now   func() time.Time
}

func NewPartnerPriceService(store PartnerPriceStore) *PartnerPriceService {
	return &PartnerPriceService{store: store, now: time.Now}
}

func (s *PartnerPriceService) List(ctx context.Context, q storage.PartnerPricePolicyQuery) (*storage.PartnerPricePolicyPage, error) {
	return s.store.ListPartnerPricePolicies(ctx, q)
}

// Preview calculates the prices of a store without saving anything.
func (s *PartnerPriceService) Preview(ctx context.Context, cmd PartnerPriceCommand) (*PartnerPricePreview, error) {
	terms, ok := cmd.Terms.Normalized()
	if !ok || terms.PriceBookID == "" {
		return nil, ErrInvalidPartnerPrices
	}
	var out *PartnerPricePreview
	err := s.store.WithinTenantTx(ctx, tenantOf(ctx, cmd.RelationshipActor), func(ctx context.Context) error {
		if _, err := s.relationship(ctx, cmd, true); err != nil {
			return err
		}
		var err error
		out, err = s.preview(ctx, terms)
		return err
	})
	return out, err
}

// Assign adds a version to the terms of a store. It rules from now or from a
// later date; what was quoted before stays as it was.
func (s *PartnerPriceService) Assign(ctx context.Context, cmd PartnerPriceCommand) (*domain.PartnerPricePolicy, error) {
	terms, ok := cmd.Terms.Normalized()
	if !ok || cmd.ExpectedVersion < 0 {
		return nil, ErrInvalidPartnerPrices
	}
	var out *domain.PartnerPricePolicy
	err := s.store.WithinTenantTx(ctx, tenantOf(ctx, cmd.RelationshipActor), func(ctx context.Context) error {
		// The factory may stop giving prices whatever the state of the relationship.
		relationship, err := s.relationship(ctx, cmd, terms.PriceBookID != "")
		if err != nil {
			return err
		}
		prices := []domain.PartnerPrice{}
		if terms.PriceBookID != "" {
			preview, err := s.preview(ctx, terms)
			if err != nil {
				return err
			}
			for _, example := range preview.Examples {
				prices = append(prices, domain.PartnerPrice{ProductID: example.ProductID, Price: example.StorePrice})
			}
		}
		if out, err = s.store.CreatePartnerPricePolicy(ctx, *relationship, terms, prices, cmd.ExpectedVersion); err != nil {
			return err
		}
		// Both workshops keep this event, so it says nothing the store must not
		// know. The row keeps the terms and who set them.
		details := relationshipAuditDetails(cmd.RelationshipActor, "", *relationship)
		details["price_policy_id"], details["price_version"] = out.ID, out.Version
		details["effective_from"], details["product_count"] = out.EffectiveFrom, out.ProductCount
		event := "relationship_prices_assigned"
		if terms.PriceBookID == "" {
			event = "relationship_prices_withdrawn"
		}
		return s.store.InsertRelationshipAuditEvent(ctx, relationship.ID, storage.SecurityAuditEvent{EventType: event,
			ActorUserID: cmd.UserID, OrganizationID: cmd.OrganizationID, IP: cmd.IP, RequestID: cmd.RequestID, Details: details})
	})
	if err != nil {
		return nil, err
	}
	return out, nil
}

// ReviewStoreCosts says whether the factory can take its costs away from a
// store it created before stores stopped receiving them, and what that changes.
func (s *PartnerPriceService) ReviewStoreCosts(ctx context.Context, actor RelationshipActor, relationshipID string) (*domain.StoreCostsReview, error) {
	var out *domain.StoreCostsReview
	err := s.store.WithinTenantTx(ctx, tenantOf(ctx, actor), func(ctx context.Context) error {
		if _, err := s.relationship(ctx, PartnerPriceCommand{RelationshipActor: actor, RelationshipID: relationshipID}, false); err != nil {
			return err
		}
		var err error
		out, err = s.store.ReviewStoreCatalogCosts(ctx, relationshipID)
		return err
	})
	return out, err
}

// RemoveStoreCosts takes the costs away for good. unpriced is the furniture
// without a price that the person confirmed.
func (s *PartnerPriceService) RemoveStoreCosts(ctx context.Context, actor RelationshipActor, relationshipID string, unpriced int64) (*domain.StoreCostsReview, error) {
	var out *domain.StoreCostsReview
	err := s.store.WithinTenantTx(ctx, tenantOf(ctx, actor), func(ctx context.Context) error {
		relationship, err := s.relationship(ctx, PartnerPriceCommand{RelationshipActor: actor, RelationshipID: relationshipID}, false)
		if err != nil {
			return err
		}
		removed, err := s.store.RemoveStoreCatalogCosts(ctx, relationshipID, unpriced)
		if err != nil {
			return err
		}
		if out, err = s.store.ReviewStoreCatalogCosts(ctx, relationshipID); err != nil {
			return err
		}
		details := relationshipAuditDetails(actor, "", *relationship)
		details["removed_count"], details["unpriced_count"] = removed, unpriced
		return s.store.InsertRelationshipAuditEvent(ctx, relationship.ID, storage.SecurityAuditEvent{EventType: "relationship_store_costs_removed",
			ActorUserID: actor.UserID, OrganizationID: actor.OrganizationID, IP: actor.IP, RequestID: actor.RequestID, Details: details})
	})
	if err != nil {
		return nil, err
	}
	return out, nil
}

// ReviewStoreRecipes says whether the factory can hide its recipes from a store
// it created before stores stopped reading them (#454).
func (s *PartnerPriceService) ReviewStoreRecipes(ctx context.Context, actor RelationshipActor, relationshipID string) (*domain.StoreRecipesReview, error) {
	var out *domain.StoreRecipesReview
	err := s.store.WithinTenantTx(ctx, tenantOf(ctx, actor), func(ctx context.Context) error {
		if _, err := s.relationship(ctx, PartnerPriceCommand{RelationshipActor: actor, RelationshipID: relationshipID}, false); err != nil {
			return err
		}
		var err error
		out, err = s.store.ReviewStoreCatalogRecipes(ctx, relationshipID)
		return err
	})
	return out, err
}

// WithholdStoreRecipes hides the recipes for good.
func (s *PartnerPriceService) WithholdStoreRecipes(ctx context.Context, actor RelationshipActor, relationshipID string) (*domain.StoreRecipesReview, error) {
	var out *domain.StoreRecipesReview
	err := s.store.WithinTenantTx(ctx, tenantOf(ctx, actor), func(ctx context.Context) error {
		relationship, err := s.relationship(ctx, PartnerPriceCommand{RelationshipActor: actor, RelationshipID: relationshipID}, false)
		if err != nil {
			return err
		}
		if err := s.store.WithholdStoreCatalogRecipes(ctx, relationshipID); err != nil {
			return err
		}
		if out, err = s.store.ReviewStoreCatalogRecipes(ctx, relationshipID); err != nil {
			return err
		}
		return s.store.InsertRelationshipAuditEvent(ctx, relationship.ID, storage.SecurityAuditEvent{EventType: "relationship_store_recipes_withheld",
			ActorUserID: actor.UserID, OrganizationID: actor.OrganizationID, IP: actor.IP, RequestID: actor.RequestID,
			Details: relationshipAuditDetails(actor, "", *relationship)})
	})
	if err != nil {
		return nil, err
	}
	return out, nil
}

// StorePrices is what the active store pays now to each factory. A seller only
// gets the lists the factory shows to sellers.
func (s *PartnerPriceService) StorePrices(ctx context.Context, manager bool) ([]domain.StorePriceList, error) {
	lists, err := s.store.ListStorePrices(ctx)
	if err != nil {
		return nil, err
	}
	out := []domain.StorePriceList{}
	for _, list := range lists {
		if manager || list.VisibleToSellers {
			out = append(out, list)
		}
	}
	return out, nil
}

func (s *PartnerPriceService) StorePriceList(ctx context.Context, relationshipID string, manager bool) (*domain.StorePriceList, error) {
	lists, err := s.store.ListStorePrices(ctx)
	if err != nil {
		return nil, err
	}
	for i := range lists {
		if lists[i].Relationship.ID != relationshipID {
			continue
		}
		if !manager && !lists[i].VisibleToSellers {
			return nil, ErrStorePricesNotForSellers
		}
		return &lists[i], nil
	}
	return nil, ErrStorePricesNotFound
}

func (s *PartnerPriceService) relationship(ctx context.Context, cmd PartnerPriceCommand, usable bool) (*domain.OrganizationRelationship, error) {
	relationship, err := s.store.GetOrganizationRelationship(ctx, cmd.RelationshipID)
	if err != nil {
		return nil, err
	}
	if relationship.Manufacturer() != cmd.OrganizationID {
		return nil, ErrPartnerPricesNotOfFactory
	}
	store := relationship.Counterparty(cmd.OrganizationID).ID
	if usable && (!relationship.UsableAt(s.now()) || !relationship.Grants(store, domain.RelationshipCatalogConsume)) {
		return nil, ErrRelationshipNotActive
	}
	return relationship, nil
}

func (s *PartnerPriceService) preview(ctx context.Context, terms domain.PartnerPriceTerms) (*PartnerPricePreview, error) {
	book, err := s.store.GetFactoryPriceBook(ctx, terms.PriceBookID)
	if err != nil {
		return nil, err
	}
	from := s.now()
	if terms.EffectiveFrom != nil && terms.EffectiveFrom.After(from) {
		from = *terms.EffectiveFrom
	}
	if book.Status != domain.FactoryPriceBookActive || (book.EffectiveTo != nil && !book.EffectiveTo.After(from)) {
		return nil, storage.ErrPartnerPriceBookUnavailable
	}
	content, err := s.store.GetCatalogPublicationContent(ctx, book.PublicationID)
	if err != nil {
		return nil, err
	}
	basis, err := s.store.GetFactoryPriceBasis(ctx, book.ID)
	if err != nil {
		return nil, err
	}
	examples, issues, err := engine.ReviewFactoryPrices(*basis, *content, book.FactoryPriceTerms)
	if err != nil {
		return nil, err
	}
	if len(issues) > 0 {
		return nil, errors.New("an active price book cannot be calculated")
	}
	out := &PartnerPricePreview{Currency: book.Currency, Examples: []PartnerPriceExample{}}
	for _, example := range examples {
		price, raised := terms.Apply(example.Price, example.Cost)
		out.Examples = append(out.Examples, PartnerPriceExample{FactoryPriceExample: example, StorePrice: price, Raised: raised})
	}
	return out, nil
}
