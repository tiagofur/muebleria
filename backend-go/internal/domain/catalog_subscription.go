package domain

import "time"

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
