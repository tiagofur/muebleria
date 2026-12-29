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

// Contrato: informe de los muebles copiados de una tienda y decisión de la
// tienda sobre cada uno (#454). Nothing of the copied catalog changes here.

// CatalogCopyDecisionsMax bounds one command.
const CatalogCopyDecisionsMax = 500

var ErrInvalidCatalogCopyDecision = errors.New("invalid decision about a copy")

// CatalogCopyNotEquivalentError names the copies that are not the product they
// were said to be.
type CatalogCopyNotEquivalentError struct{ Copies []domain.StoreCatalogCopy }

func (e *CatalogCopyNotEquivalentError) Error() string {
	return "the copy is not the product of the factory"
}

type CatalogCopyReport struct {
	Subscription domain.StoreCatalogSubscription
	Copies       []domain.StoreCatalogCopy
	// ProductsWithoutCopy are published and the store never had them.
	ProductsWithoutCopy int
}

type CatalogCopyCommand struct {
	RelationshipActor
	SubscriptionID string
	// PublicationID is the version the person compared with.
	PublicationID string
	Decisions     []domain.StoreCatalogCopyDecision
}

// Copies compares every piece of furniture of the store with the version of
// the factory that it uses.
func (s *CatalogSubscriptionService) Copies(ctx context.Context, actor RelationshipActor, id string) (*CatalogCopyReport, error) {
	var out *CatalogCopyReport
	err := s.store.WithinTenantTx(storage.WithConsistentCatalogTx(ctx), tenantOf(ctx, actor), func(ctx context.Context) error {
		subscription, err := s.ownSubscription(ctx, actor.OrganizationID, id)
		if err != nil {
			return err
		}
		out, err = s.compareCopies(ctx, *subscription, nil)
		return err
	})
	return out, err
}

// DecideCopies records what the store says of its copies, all or none. Only a
// copy that is built like the product can be declared to be it.
func (s *CatalogSubscriptionService) DecideCopies(ctx context.Context, cmd CatalogCopyCommand) (*CatalogCopyReport, error) {
	proposed := map[string]domain.StoreCatalogCopyDecision{}
	for _, item := range cmd.Decisions {
		_, repeated := proposed[item.ModuleID]
		if repeated || !domain.IsValidCatalogCopyDecision(item.Decision) || item.Version < 0 || (item.ProductID != "" && item.Decision != domain.CatalogCopyLinked) {
			return nil, ErrInvalidCatalogCopyDecision
		}
		proposed[item.ModuleID] = item
	}
	if len(proposed) == 0 || len(proposed) > CatalogCopyDecisionsMax {
		return nil, ErrInvalidCatalogCopyDecision
	}
	var out *CatalogCopyReport
	err := s.store.WithinTenantTx(storage.WithConsistentCatalogTx(ctx), tenantOf(ctx, cmd.RelationshipActor), func(ctx context.Context) error {
		subscription, err := s.ownSubscription(ctx, cmd.OrganizationID, cmd.SubscriptionID)
		if err != nil {
			return err
		}
		if subscription.Status == domain.CatalogSubscriptionEnded {
			return ErrCatalogSubscriptionEnded
		}
		if subscription.PublicationID != cmd.PublicationID {
			return storage.ErrVersionConflict
		}
		report, err := s.compareCopies(ctx, *subscription, proposed)
		if err != nil {
			return err
		}
		decided, rejected := []domain.StoreCatalogCopyDecision{}, []domain.StoreCatalogCopy{}
		counts, moduleIDs := map[domain.CatalogCopyDecision]int{}, []string{}
		for _, item := range report.Copies {
			decision, ok := proposed[item.ModuleID]
			if !ok {
				continue
			}
			if decision.Decision == domain.CatalogCopyLinked {
				if !item.Class.Linkable() {
					rejected = append(rejected, item)
					continue
				}
				decision.ProductID = item.ProductID
			}
			decided = append(decided, decision)
			counts[decision.Decision]++
			moduleIDs = append(moduleIDs, item.ModuleID)
		}
		if len(rejected) > 0 {
			return &CatalogCopyNotEquivalentError{Copies: rejected}
		}
		if len(decided) != len(proposed) {
			return storage.ErrStoreCatalogProductNotFound
		}
		if err := s.store.SaveStoreCatalogCopyDecisions(ctx, subscription.Factory().ID, subscription.PublicationID, decided); err != nil {
			return err
		}
		if err := s.store.InsertSecurityAuditEvent(ctx, storage.SecurityAuditEvent{EventType: "store_catalog_copies_decided",
			ActorUserID: cmd.UserID, OrganizationID: cmd.OrganizationID, IP: cmd.IP, RequestID: cmd.RequestID,
			Details: map[string]any{"linked": counts[domain.CatalogCopyLinked], "own": counts[domain.CatalogCopyOwn], "pending": counts[domain.CatalogCopyPending],
				"catalog_version": subscription.CatalogVersion, "subscription_id": subscription.ID, "publication_id": subscription.PublicationID, "module_ids": moduleIDs}}); err != nil {
			return err
		}
		out, err = s.compareCopies(ctx, *subscription, nil)
		return err
	})
	if err != nil {
		return nil, err
	}
	return out, nil
}

// compareCopies finds the product of each copy: the one the person proposes,
// then the one it was linked to, then the one with its code.
func (s *CatalogSubscriptionService) compareCopies(ctx context.Context, subscription domain.StoreCatalogSubscription, proposed map[string]domain.StoreCatalogCopyDecision) (*CatalogCopyReport, error) {
	published, err := s.store.GetStoreCatalogContent(ctx, subscription.PublicationID)
	if err != nil {
		return nil, err
	}
	catalog, err := s.store.GetFullCatalog(ctx)
	if err != nil {
		return nil, err
	}
	decisions, err := s.store.ListStoreCatalogCopyDecisions(ctx, subscription.Factory().ID)
	if err != nil {
		return nil, err
	}
	moduleIDs := make([]string, len(catalog.Modules))
	for i, module := range catalog.Modules {
		moduleIDs[i] = module.ID
	}
	// The issues do not matter here: nobody publishes the catalog of a store.
	mine, _, err := engine.BuildCatalogPublication(catalog, moduleIDs)
	if err != nil {
		return nil, err
	}
	products, codes := map[string]domain.CatalogPublicationItem{}, map[string]string{}
	for _, item := range published.Items {
		products[item.Product.ProductID], codes[item.Product.Code] = item, item.Product.ProductID
	}
	matched := make([]string, len(mine.Items))
	askedAt, askedProducts, askedRecipes := []int{}, []string{}, []string{}
	for i, item := range mine.Items {
		decision := decisions[item.Product.ProductID]
		matched[i] = codes[item.Product.Code]
		if decision.Decision == domain.CatalogCopyLinked {
			matched[i] = decision.ProductID
		}
		if wanted := proposed[item.Product.ProductID].ProductID; wanted != "" {
			matched[i] = wanted
		}
		if _, ok := products[matched[i]]; !ok {
			matched[i] = ""
			continue
		}
		askedAt, askedProducts, askedRecipes = append(askedAt, i), append(askedProducts, matched[i]), append(askedRecipes, item.RecipeFingerprint)
	}
	answers, err := s.store.MatchStoreCatalogRecipes(ctx, subscription.PublicationID, askedProducts, askedRecipes)
	if err != nil {
		return nil, err
	}
	recipes := make([]*bool, len(mine.Items))
	for i, at := range askedAt {
		recipes[at] = answers[i]
	}
	report := &CatalogCopyReport{Subscription: subscription, Copies: make([]domain.StoreCatalogCopy, 0, len(mine.Items))}
	covered := map[string]bool{}
	for i, item := range mine.Items {
		decision := decisions[item.Product.ProductID]
		entry := domain.StoreCatalogCopy{ModuleID: item.Product.ProductID, Code: item.Product.Code, Name: item.Product.Name, Class: domain.CatalogCopyUnmatched,
			Areas: []domain.CatalogPublicationArea{}, Decision: domain.CatalogCopyPending, Version: decision.Version}
		if decision.Decision != "" {
			entry.Decision = decision.Decision
		}
		if product, ok := products[matched[i]]; ok {
			covered[matched[i]] = true
			entry.ProductID, entry.ProductName = matched[i], product.Product.Name
			entry.Class, entry.Areas = domain.CompareCatalogCopy(mine, item, *published, product, recipes[i])
		}
		report.Copies = append(report.Copies, entry)
	}
	slices.SortStableFunc(report.Copies, func(a, b domain.StoreCatalogCopy) int { return strings.Compare(a.Code, b.Code) })
	report.ProductsWithoutCopy = len(products) - len(covered)
	return report, nil
}

// tenantOf keeps what the request already knows about the person, such as a
// support session.
func tenantOf(ctx context.Context, actor RelationshipActor) storage.TenantActor {
	tenant := actor.tenant()
	if current, ok := storage.TenantActorFromCtx(ctx); ok && current.UserID == tenant.UserID && current.OrganizationID == tenant.OrganizationID {
		return current
	}
	return tenant
}
