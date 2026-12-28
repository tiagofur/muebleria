// Relationship between two organizations (#453): what one workshop may do with
// another without its people joining the other's team.

package domain

import (
	"slices"
	"time"
)

// RelationshipType says what the target organization is for the source one.
type RelationshipType string

const (
	RelationshipTypeSalesChannel        RelationshipType = "sales_channel"
	RelationshipTypeManufacturer        RelationshipType = "manufacturer"
	RelationshipTypeInstallationPartner RelationshipType = "installation_partner"
	RelationshipTypeServicePartner      RelationshipType = "service_partner"
)

// RelationshipTypes returns the closed list of types.
func RelationshipTypes() []RelationshipType {
	return []RelationshipType{RelationshipTypeSalesChannel, RelationshipTypeManufacturer,
		RelationshipTypeInstallationPartner, RelationshipTypeServicePartner}
}

func IsValidRelationshipType(value RelationshipType) bool {
	return slices.Contains(RelationshipTypes(), value)
}

// Commercial says that one party sells what the other manufactures.
func (t RelationshipType) Commercial() bool {
	return t == RelationshipTypeSalesChannel || t == RelationshipTypeManufacturer
}

// Joins reports whether organizations of these types can have the relationship.
func (t RelationshipType) Joins(source, target OrganizationType) bool {
	switch t {
	case RelationshipTypeSalesChannel:
		return source == OrganizationTypeFactory && (target == OrganizationTypeStore || target == OrganizationTypeDealer)
	case RelationshipTypeManufacturer:
		return target == OrganizationTypeFactory
	case RelationshipTypeInstallationPartner, RelationshipTypeServicePartner:
		return true
	}
	return false
}

type RelationshipStatus string

const (
	RelationshipStatusDraft      RelationshipStatus = "draft"
	RelationshipStatusInvited    RelationshipStatus = "invited"
	RelationshipStatusActive     RelationshipStatus = "active"
	RelationshipStatusSuspended  RelationshipStatus = "suspended"
	RelationshipStatusTerminated RelationshipStatus = "terminated"
)

// RelationshipStatuses returns the closed list of states.
func RelationshipStatuses() []RelationshipStatus {
	return []RelationshipStatus{RelationshipStatusDraft, RelationshipStatusInvited, RelationshipStatusActive,
		RelationshipStatusSuspended, RelationshipStatusTerminated}
}

func IsValidRelationshipStatus(value RelationshipStatus) bool {
	return slices.Contains(RelationshipStatuses(), value)
}

type RelationshipCapability string

const (
	RelationshipCatalogConsume          RelationshipCapability = "catalog:consume"
	RelationshipCatalogReceiveUpdates   RelationshipCapability = "catalog:receive_updates"
	RelationshipQuoteSubmit             RelationshipCapability = "quote:submit"
	RelationshipQuoteView               RelationshipCapability = "quote:view"
	RelationshipManufacturingCreate     RelationshipCapability = "manufacturing_order:create"
	RelationshipManufacturingViewStatus RelationshipCapability = "manufacturing_order:view_status"
	RelationshipManufacturingReview     RelationshipCapability = "manufacturing_order:review"
	RelationshipInstallationAssign      RelationshipCapability = "installation_order:assign"
	RelationshipInstallationExecute     RelationshipCapability = "installation_order:execute"
	RelationshipCommercialStatusShare   RelationshipCapability = "commercial_status:share"
)

type relationshipParty int

const (
	partySeller relationshipParty = iota
	partyManufacturer
	partySource
	partyTarget
)

// relationshipCapabilities is closed: the party that exercises each capability.
// The other one does not gain it by being in the same relationship.
var relationshipCapabilities = []struct {
	capability RelationshipCapability
	party      relationshipParty
}{
	{RelationshipCatalogConsume, partySeller},
	{RelationshipCatalogReceiveUpdates, partySeller},
	{RelationshipQuoteSubmit, partySeller},
	{RelationshipQuoteView, partyManufacturer},
	{RelationshipManufacturingCreate, partySeller},
	{RelationshipManufacturingViewStatus, partySeller},
	{RelationshipManufacturingReview, partyManufacturer},
	{RelationshipCommercialStatusShare, partySeller},
	{RelationshipInstallationAssign, partySource},
	{RelationshipInstallationExecute, partyTarget},
}

// CapabilitiesForRelationship returns, in a stable order, what a relationship
// of this type may grant.
func CapabilitiesForRelationship(relationshipType RelationshipType) []RelationshipCapability {
	out := []RelationshipCapability{}
	for _, entry := range relationshipCapabilities {
		commercial := entry.party == partySeller || entry.party == partyManufacturer
		if commercial == relationshipType.Commercial() && relationshipType != RelationshipTypeServicePartner {
			out = append(out, entry.capability)
		}
	}
	return out
}

// ConnectedStoreCapabilities is what a store created by its factory can do
// today. Catalog updates wait for published catalogs (#454).
func ConnectedStoreCapabilities() []RelationshipCapability {
	return slices.DeleteFunc(CapabilitiesForRelationship(RelationshipTypeSalesChannel), func(capability RelationshipCapability) bool {
		return capability == RelationshipCatalogReceiveUpdates
	})
}

// NormalizeRelationshipCapabilities orders the requested capabilities and drops
// repetitions. It reports false when one does not belong to the type, or when
// the type has capabilities and none was asked for.
func NormalizeRelationshipCapabilities(relationshipType RelationshipType, requested []RelationshipCapability) ([]RelationshipCapability, bool) {
	allowed := CapabilitiesForRelationship(relationshipType)
	for _, capability := range requested {
		if !slices.Contains(allowed, capability) {
			return nil, false
		}
	}
	out := slices.DeleteFunc(slices.Clone(allowed), func(capability RelationshipCapability) bool {
		return !slices.Contains(requested, capability)
	})
	return out, len(out) > 0 || len(allowed) == 0
}

// RelationshipOrganization is what one party may know of the other.
type RelationshipOrganization struct {
	ID   string
	Name string
	Slug string
	Type OrganizationType
	// Operational says that the organization is active and its license has not
	// expired. A workshop without a license plan is operational: it is how a
	// factory creates its stores.
	Operational bool
}

// RelationshipTerms is what two workshops agree and may change later.
type RelationshipTerms struct {
	Capabilities []RelationshipCapability
	// ValidTo is nil when the relationship has no end.
	ValidTo *time.Time
}

// RelationshipTermsProposal rules nothing until the other party accepts it.
type RelationshipTermsProposal struct {
	RelationshipTerms
	ByOrganizationID string
	At               time.Time
}

type OrganizationRelationship struct {
	ID                        string
	Source                    RelationshipOrganization
	Target                    RelationshipOrganization
	Type                      RelationshipType
	Status                    RelationshipStatus
	Capabilities              []RelationshipCapability
	Origin                    string
	ValidFrom                 time.Time
	ValidTo                   *time.Time
	TermsVersion              int
	PendingTerms              *RelationshipTermsProposal
	StatusReason              string
	SuspendedByOrganizationID string
	CreatedAt                 time.Time
	UpdatedAt                 time.Time
	Version                   int64
	// OpenWorkCount is the unfinished work that one party sells and the other
	// manufactures.
	OpenWorkCount int64
}

// Terms returns the terms in force.
func (r OrganizationRelationship) Terms() RelationshipTerms {
	return RelationshipTerms{Capabilities: r.Capabilities, ValidTo: r.ValidTo}
}

// Equal compares both terms; the capabilities are in their stable order.
func (t RelationshipTerms) Equal(other RelationshipTerms) bool {
	return slices.Equal(t.Capabilities, other.Capabilities) &&
		(t.ValidTo == nil) == (other.ValidTo == nil) && (t.ValidTo == nil || t.ValidTo.Equal(*other.ValidTo))
}

// Within reports whether t grants nothing, in capabilities or time, that other
// does not already grant. Either party may move to such terms on its own.
func (t RelationshipTerms) Within(other RelationshipTerms) bool {
	for _, capability := range t.Capabilities {
		if !slices.Contains(other.Capabilities, capability) {
			return false
		}
	}
	return other.ValidTo == nil || (t.ValidTo != nil && !t.ValidTo.After(*other.ValidTo))
}

// Has reports whether the organization is one of the two parties.
func (r OrganizationRelationship) Has(organizationID string) bool {
	return organizationID != "" && (organizationID == r.Source.ID || organizationID == r.Target.ID)
}

// Counterparty returns the other party of organizationID.
func (r OrganizationRelationship) Counterparty(organizationID string) RelationshipOrganization {
	if organizationID == r.Source.ID {
		return r.Target
	}
	return r.Source
}

// Manufacturer returns the party that manufactures, or "" when the relationship
// is not commercial.
func (r OrganizationRelationship) Manufacturer() string {
	switch r.Type {
	case RelationshipTypeSalesChannel:
		return r.Source.ID
	case RelationshipTypeManufacturer:
		return r.Target.ID
	}
	return ""
}

// UsableAt reports whether the relationship may start new operations.
func (r OrganizationRelationship) UsableAt(now time.Time) bool {
	return r.Status == RelationshipStatusActive && r.Source.Operational && r.Target.Operational &&
		!now.Before(r.ValidFrom) && (r.ValidTo == nil || now.Before(*r.ValidTo))
}

// Grants reports whether this party holds the capability in this relationship.
func (r OrganizationRelationship) Grants(organizationID string, capability RelationshipCapability) bool {
	if !r.Has(organizationID) || !slices.Contains(r.Capabilities, capability) {
		return false
	}
	for _, entry := range relationshipCapabilities {
		if entry.capability != capability {
			continue
		}
		switch entry.party {
		case partySeller:
			return r.Type.Commercial() && organizationID != r.Manufacturer()
		case partyManufacturer:
			return r.Type.Commercial() && organizationID == r.Manufacturer()
		case partySource:
			return organizationID == r.Source.ID
		case partyTarget:
			return organizationID == r.Target.ID
		}
	}
	return false
}

type RelationshipAction string

const (
	RelationshipActionAccept     RelationshipAction = "accept"
	RelationshipActionSuspend    RelationshipAction = "suspend"
	RelationshipActionReactivate RelationshipAction = "reactivate"
	RelationshipActionTerminate  RelationshipAction = "terminate"
	// The terms in force of an active relationship.
	RelationshipActionUpdateTerms  RelationshipAction = "update_terms"
	RelationshipActionAcceptTerms  RelationshipAction = "accept_terms"
	RelationshipActionDeclineTerms RelationshipAction = "decline_terms"
)

// ActionsFor returns what this party can do with the relationship now.
func (r OrganizationRelationship) ActionsFor(organizationID string) []RelationshipAction {
	out := []RelationshipAction{}
	if !r.Has(organizationID) || r.Status == RelationshipStatusTerminated {
		return out
	}
	switch {
	case r.Status == RelationshipStatusInvited && organizationID == r.Target.ID:
		out = append(out, RelationshipActionAccept)
	case r.Status == RelationshipStatusActive:
		out = append(out, RelationshipActionSuspend)
		// A proposal of the other party is answered before changing anything;
		// its author may replace it or withdraw it.
		if r.PendingTerms == nil || r.PendingTerms.ByOrganizationID == organizationID {
			out = append(out, RelationshipActionUpdateTerms)
		} else {
			out = append(out, RelationshipActionAcceptTerms)
		}
		if r.PendingTerms != nil {
			out = append(out, RelationshipActionDeclineTerms)
		}
	case r.Status == RelationshipStatusSuspended && organizationID == r.SuspendedByOrganizationID:
		out = append(out, RelationshipActionReactivate)
	}
	return append(out, RelationshipActionTerminate)
}
