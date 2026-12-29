package domain

import (
	"cmp"
	"math"
	"slices"
	"strings"
	"time"
	"unicode/utf8"
)

// Contrato: la tienda usa una versión publicada del catálogo de su fábrica (#454).

type CatalogSubscriptionStatus string

const (
	CatalogSubscriptionActive CatalogSubscriptionStatus = "active"
	// CatalogSubscriptionSuspended: the relationship does not allow the catalog
	// now. The version in use still resolves; nothing new arrives.
	CatalogSubscriptionSuspended CatalogSubscriptionStatus = "suspended"
	CatalogSubscriptionEnded     CatalogSubscriptionStatus = "ended"
)

// CatalogOffer is the last version a factory offers under a relationship.
type CatalogOffer struct {
	PublicationID string
	Version       int64
	PublishedAt   time.Time
	ProductCount  int
}

type StoreCatalogSubscription struct {
	ID           string
	Relationship OrganizationRelationship
	Status       CatalogSubscriptionStatus
	// The version the store uses, which the factory may have retired.
	PublicationID     string
	CatalogVersion    int64
	PublicationStatus CatalogPublicationStatus
	// Update is a newer version, or nil. The store may lack the permission to
	// receive it.
	Update        *CatalogOffer
	CreatedAt     time.Time
	LastAppliedAt time.Time
	EndedAt       *time.Time
	Version       int64
}

// Store and Factory name the two parties.
func (s StoreCatalogSubscription) Store() RelationshipOrganization {
	return s.Relationship.Counterparty(s.Relationship.Manufacturer())
}

func (s StoreCatalogSubscription) Factory() RelationshipOrganization {
	return s.Relationship.Counterparty(s.Store().ID)
}

// CanUpdate reports whether the store may move to Update now.
func (s StoreCatalogSubscription) CanUpdate() bool {
	return s.Status == CatalogSubscriptionActive && s.Update != nil &&
		s.Relationship.Grants(s.Store().ID, RelationshipCatalogReceiveUpdates)
}

// ResolveStatus derives the state from the relationship: it is the authority,
// so a suspension never waits for the subscription to be updated.
func (s *StoreCatalogSubscription) ResolveStatus(ended bool, now time.Time) {
	switch {
	case ended || s.Relationship.Status == RelationshipStatusTerminated:
		s.Status = CatalogSubscriptionEnded
	case !s.Relationship.UsableAt(now) || !s.Relationship.Grants(s.Store().ID, RelationshipCatalogConsume):
		s.Status = CatalogSubscriptionSuspended
	default:
		s.Status = CatalogSubscriptionActive
	}
	if s.Status != CatalogSubscriptionActive {
		s.Update = nil
	}
}

// StoreCatalogOverlay is how a store presents one product of its factory. It
// has commercial fields only: no field can change how the product is built.
type StoreCatalogOverlay struct {
	ProductID    string
	DisplayName  string
	Description  string
	CategoryName string
	// SortOrder puts the product before those without one.
	SortOrder *int
	// Hidden products are not shown to who sells; Unavailable ones are shown
	// and cannot be sold for now.
	Hidden      bool
	Unavailable bool
	// RetailPrice is what the store charges, in place of the price its retail
	// policy calculates (#455). It enters no quote by itself.
	RetailPrice    *float64
	RetailCurrency string
	Notes          string
	UpdatedAt      time.Time
	Version        int64
}

const (
	storeCatalogNameMax     = 200
	storeCatalogTextMax     = 2000
	storeCatalogCategoryMax = 100
	storeCatalogOrderMax    = 1_000_000
	storeCatalogPriceMax    = 1e12
)

// Normalized trims the texts and rounds the price. It reports false when a
// value cannot be kept.
func (o StoreCatalogOverlay) Normalized() (StoreCatalogOverlay, bool) {
	o.DisplayName, o.Description = strings.TrimSpace(o.DisplayName), strings.TrimSpace(o.Description)
	o.CategoryName, o.Notes = strings.TrimSpace(o.CategoryName), strings.TrimSpace(o.Notes)
	valid := utf8.RuneCountInString(o.DisplayName) <= storeCatalogNameMax && utf8.RuneCountInString(o.Description) <= storeCatalogTextMax &&
		utf8.RuneCountInString(o.CategoryName) <= storeCatalogCategoryMax && utf8.RuneCountInString(o.Notes) <= storeCatalogTextMax &&
		(o.SortOrder == nil || (*o.SortOrder >= 0 && *o.SortOrder <= storeCatalogOrderMax)) &&
		(o.RetailPrice == nil) == (o.RetailCurrency == "")
	if o.RetailPrice != nil {
		price := math.Round(*o.RetailPrice*100) / 100
		valid = valid && price >= 0 && price < storeCatalogPriceMax && depositCurrencyPattern.MatchString(o.RetailCurrency)
		o.RetailPrice = &price
	}
	return o, valid
}

// ArrangeStoreCatalog is the catalog as the store shows it: in its own order,
// then in the order of the factory, and without the hidden products unless
// they are asked for.
func ArrangeStoreCatalog(content CatalogPublicationContent, overlays map[string]StoreCatalogOverlay, includeHidden bool) CatalogPublicationContent {
	items := make([]CatalogPublicationItem, 0, len(content.Items))
	for _, item := range content.Items {
		if includeHidden || !overlays[item.Product.ProductID].Hidden {
			items = append(items, item)
		}
	}
	order := func(item CatalogPublicationItem) int {
		if at := overlays[item.Product.ProductID].SortOrder; at != nil {
			return *at
		}
		return math.MaxInt
	}
	slices.SortStableFunc(items, func(a, b CatalogPublicationItem) int { return cmp.Compare(order(a), order(b)) })
	content.Items = items
	return content
}
