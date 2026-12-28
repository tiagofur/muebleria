package application

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/storage"
)

// Contrato: comandos y autorización de los vínculos entre talleres (#453).

var (
	ErrInvalidRelationshipCommand       = errors.New("invalid relationship command")
	ErrRelationshipCounterpartyNotFound = errors.New("relationship counterparty not found")
	ErrRelationshipStatusConflict       = errors.New("relationship status conflict")
	ErrRelationshipNotActive            = errors.New("relationship is not active")
	ErrRelationshipCapabilityDenied     = errors.New("relationship does not grant this capability")
	ErrRelationshipActorDenied          = errors.New("the actor is not an active member of the organization")
	ErrFactoryNotAuthorized             = errors.New("no relationship allows this factory to manufacture")
	ErrSalesNetworkNotAllowed           = errors.New("the plan of the organization does not allow more sales partners")
)

// RelationshipOpenWorkError asks to confirm the open work before terminating.
type RelationshipOpenWorkError struct{ Count int64 }

func (e *RelationshipOpenWorkError) Error() string {
	return fmt.Sprintf("relationship has %d open projects", e.Count)
}

// FactoryChoiceError asks which of several factories manufactures.
type FactoryChoiceError struct {
	Factories []domain.RelationshipOrganization
}

func (e *FactoryChoiceError) Error() string {
	return fmt.Sprintf("choose one of %d factories", len(e.Factories))
}

const relationshipReasonMaxLength = 500

// RelationshipActor is the person and the active organization they act for.
type RelationshipActor struct {
	UserID         string
	OrganizationID string
	MembershipID   string
	IP             string
	RequestID      string
}

func (a RelationshipActor) tenant() storage.TenantActor {
	return storage.TenantActor{UserID: a.UserID, OrganizationID: a.OrganizationID, MembershipID: a.MembershipID}
}

type ProposeRelationshipCommand struct {
	RelationshipActor
	Type             domain.RelationshipType
	CounterpartySlug string
	Capabilities     []domain.RelationshipCapability
	// ValidFrom is the moment of the proposal when zero.
	ValidFrom time.Time
	ValidTo   *time.Time
}

type RelationshipCommand struct {
	RelationshipActor
	RelationshipID  string
	ExpectedVersion int64
	Reason          string
	// TermsVersion is what the accepting organization read.
	TermsVersion int
	// Terms replace the ones in force.
	Terms domain.RelationshipTerms
	// OpenWorkCount is the open work the person saw before terminating.
	OpenWorkCount int64
}

type RelationshipStore interface {
	WithinTenantTx(context.Context, storage.TenantActor, func(context.Context) error) error
	GetOrganizationByID(context.Context, string) (*domain.Organization, error)
	GetOrganizationBySlug(context.Context, string) (*domain.Organization, error)
	GetOrganizationEntitlements(context.Context, string) (*domain.OrganizationEntitlements, error)
	GetActiveMembership(context.Context, string, string) (*domain.MembershipWithOrg, error)
	GetOrganizationRelationship(context.Context, string) (*domain.OrganizationRelationship, error)
	ListOrganizationRelationships(context.Context, storage.RelationshipQuery) (*storage.RelationshipPage, error)
	CreateOrganizationRelationship(context.Context, domain.OrganizationRelationship) (*domain.OrganizationRelationship, error)
	TransitionOrganizationRelationship(context.Context, string, domain.RelationshipStatus, string, int64) (*domain.OrganizationRelationship, error)
	ApplyRelationshipTerms(context.Context, string, domain.RelationshipTerms, int64) (*domain.OrganizationRelationship, error)
	SetRelationshipTermsProposal(context.Context, string, *domain.RelationshipTerms, int64) (*domain.OrganizationRelationship, error)
	LockSalesPartnerCount(context.Context) (int64, error)
	InsertRelationshipAuditEvent(context.Context, string, storage.SecurityAuditEvent) error
}

type RelationshipService struct {
	store RelationshipStore
	now   func() time.Time
}

func NewRelationshipService(store RelationshipStore) *RelationshipService {
	return &RelationshipService{store: store, now: time.Now}
}

// ProposeRelationship leaves the relationship waiting for the other
// organization. The proposing one is always the source.
func (s *RelationshipService) ProposeRelationship(ctx context.Context, cmd ProposeRelationshipCommand) (*domain.OrganizationRelationship, error) {
	capabilities, valid := domain.NormalizeRelationshipCapabilities(cmd.Type, cmd.Capabilities)
	now := s.now()
	if !domain.IsValidRelationshipType(cmd.Type) || !valid ||
		(cmd.ValidTo != nil && (!cmd.ValidTo.After(now) || !cmd.ValidTo.After(cmd.ValidFrom))) {
		return nil, ErrInvalidRelationshipCommand
	}
	var result *domain.OrganizationRelationship
	err := s.store.WithinTenantTx(ctx, cmd.tenant(), func(ctx context.Context) error {
		source, err := s.store.GetOrganizationByID(ctx, cmd.OrganizationID)
		if err != nil {
			return err
		}
		// One answer for every reason, so a guessed name says nothing about the
		// state or the kind of somebody else's workshop.
		target, err := s.store.GetOrganizationBySlug(ctx, cmd.CounterpartySlug)
		if err != nil || target == nil || target.ID == source.ID ||
			target.Status != domain.OrganizationStatusActive || !cmd.Type.Joins(source.Type, target.Type) {
			return ErrRelationshipCounterpartyNotFound
		}
		if cmd.Type == domain.RelationshipTypeSalesChannel {
			if err := s.requireSalesPartnerRoom(ctx, source.ID, 1); err != nil {
				return err
			}
		}
		result, err = s.store.CreateOrganizationRelationship(ctx, domain.OrganizationRelationship{
			Source: domain.RelationshipOrganization{ID: source.ID}, Target: domain.RelationshipOrganization{ID: target.ID},
			Type: cmd.Type, Status: domain.RelationshipStatusInvited, Capabilities: capabilities,
			Origin: "proposal", ValidFrom: cmd.ValidFrom, ValidTo: cmd.ValidTo,
		})
		if err != nil {
			return err
		}
		return s.store.InsertRelationshipAuditEvent(ctx, result.ID, storage.SecurityAuditEvent{
			EventType: "relationship_proposed", ActorUserID: cmd.UserID, OrganizationID: cmd.OrganizationID,
			IP: cmd.IP, RequestID: cmd.RequestID, Details: relationshipAuditDetails(cmd.RelationshipActor, "", *result),
		})
	})
	return result, err
}

// AcceptRelationship activates a proposal. Only the target reaches it.
func (s *RelationshipService) AcceptRelationship(ctx context.Context, cmd RelationshipCommand) (*domain.OrganizationRelationship, error) {
	return s.transition(ctx, cmd, domain.RelationshipActionAccept, domain.RelationshipStatusActive,
		func(ctx context.Context, before domain.OrganizationRelationship) error {
			if cmd.TermsVersion != before.TermsVersion {
				return storage.ErrVersionConflict
			}
			if before.ValidTo != nil && !s.now().Before(*before.ValidTo) {
				return ErrRelationshipStatusConflict
			}
			if before.Type == domain.RelationshipTypeManufacturer {
				// The proposal already counts as one of the target's partners.
				return s.requireSalesPartnerRoom(ctx, cmd.OrganizationID, 0)
			}
			return nil
		},
		func(details map[string]interface{}) storage.SecurityAuditEvent {
			return storage.SecurityAuditEvent{EventType: "relationship_accepted", Details: details}
		})
}

// SuspendRelationship blocks new operations and keeps everything done so far.
func (s *RelationshipService) SuspendRelationship(ctx context.Context, cmd RelationshipCommand) (*domain.OrganizationRelationship, error) {
	return s.transition(ctx, cmd, domain.RelationshipActionSuspend, domain.RelationshipStatusSuspended, requireRelationshipReason(cmd),
		func(details map[string]interface{}) storage.SecurityAuditEvent {
			return storage.SecurityAuditEvent{EventType: "relationship_suspended", Details: details}
		})
}

// ReactivateRelationship belongs to the organization that suspended.
func (s *RelationshipService) ReactivateRelationship(ctx context.Context, cmd RelationshipCommand) (*domain.OrganizationRelationship, error) {
	return s.transition(ctx, cmd, domain.RelationshipActionReactivate, domain.RelationshipStatusActive, nil,
		func(details map[string]interface{}) storage.SecurityAuditEvent {
			return storage.SecurityAuditEvent{EventType: "relationship_reactivated", Details: details}
		})
}

// TerminateRelationship is final. It also withdraws or declines a proposal. The
// shared work keeps its organizations; the person confirms how much is open.
func (s *RelationshipService) TerminateRelationship(ctx context.Context, cmd RelationshipCommand) (*domain.OrganizationRelationship, error) {
	return s.transition(ctx, cmd, domain.RelationshipActionTerminate, domain.RelationshipStatusTerminated,
		func(ctx context.Context, before domain.OrganizationRelationship) error {
			if err := requireRelationshipReason(cmd)(ctx, before); err != nil {
				return err
			}
			if before.OpenWorkCount != cmd.OpenWorkCount {
				return &RelationshipOpenWorkError{Count: before.OpenWorkCount}
			}
			return nil
		},
		func(details map[string]interface{}) storage.SecurityAuditEvent {
			return storage.SecurityAuditEvent{EventType: "relationship_terminated", Details: details}
		})
}

// UpdateRelationshipTerms applies at once terms that only give something up.
// Anything wider waits for the other organization, and until then the terms in
// force do not move. What was already created under the earlier ones stays.
func (s *RelationshipService) UpdateRelationshipTerms(ctx context.Context, cmd RelationshipCommand) (*domain.OrganizationRelationship, error) {
	return s.changeTerms(ctx, cmd, domain.RelationshipActionUpdateTerms, func(ctx context.Context, before domain.OrganizationRelationship) (*domain.OrganizationRelationship, string, error) {
		capabilities, valid := domain.NormalizeRelationshipCapabilities(before.Type, cmd.Terms.Capabilities)
		next := domain.RelationshipTerms{Capabilities: capabilities, ValidTo: cmd.Terms.ValidTo}
		if !valid || next.Equal(before.Terms()) ||
			(next.ValidTo != nil && (!next.ValidTo.After(s.now()) || !next.ValidTo.After(before.ValidFrom))) {
			return nil, "", ErrInvalidRelationshipCommand
		}
		if next.Within(before.Terms()) {
			result, err := s.store.ApplyRelationshipTerms(ctx, before.ID, next, cmd.ExpectedVersion)
			return result, "relationship_policy_updated", err
		}
		if before.PendingTerms != nil && next.Equal(before.PendingTerms.RelationshipTerms) {
			return nil, "", ErrInvalidRelationshipCommand
		}
		result, err := s.store.SetRelationshipTermsProposal(ctx, before.ID, &next, cmd.ExpectedVersion)
		return result, "relationship_terms_proposed", err
	})
}

// AcceptRelationshipTerms puts in force what the other organization proposed.
func (s *RelationshipService) AcceptRelationshipTerms(ctx context.Context, cmd RelationshipCommand) (*domain.OrganizationRelationship, error) {
	return s.changeTerms(ctx, cmd, domain.RelationshipActionAcceptTerms, func(ctx context.Context, before domain.OrganizationRelationship) (*domain.OrganizationRelationship, string, error) {
		if cmd.TermsVersion != before.TermsVersion+1 {
			return nil, "", storage.ErrVersionConflict
		}
		next := before.PendingTerms.RelationshipTerms
		if next.ValidTo != nil && !next.ValidTo.After(s.now()) {
			return nil, "", ErrRelationshipStatusConflict
		}
		result, err := s.store.ApplyRelationshipTerms(ctx, before.ID, next, cmd.ExpectedVersion)
		return result, "relationship_policy_updated", err
	})
}

// DeclineRelationshipTerms drops the pending proposal: the other organization
// declines it or its author withdraws it.
func (s *RelationshipService) DeclineRelationshipTerms(ctx context.Context, cmd RelationshipCommand) (*domain.OrganizationRelationship, error) {
	return s.changeTerms(ctx, cmd, domain.RelationshipActionDeclineTerms, func(ctx context.Context, before domain.OrganizationRelationship) (*domain.OrganizationRelationship, string, error) {
		result, err := s.store.SetRelationshipTermsProposal(ctx, before.ID, nil, cmd.ExpectedVersion)
		return result, "relationship_terms_declined", err
	})
}

func (s *RelationshipService) changeTerms(ctx context.Context, cmd RelationshipCommand, action domain.RelationshipAction,
	change func(context.Context, domain.OrganizationRelationship) (*domain.OrganizationRelationship, string, error),
) (*domain.OrganizationRelationship, error) {
	var result *domain.OrganizationRelationship
	err := s.store.WithinTenantTx(ctx, cmd.tenant(), func(ctx context.Context) error {
		before, err := s.relationshipFor(ctx, cmd, action)
		if err != nil {
			return err
		}
		if err := s.requireActiveParties(ctx, *before); err != nil {
			return err
		}
		var eventType string
		if result, eventType, err = change(ctx, *before); err != nil {
			return err
		}
		details := relationshipAuditDetails(cmd.RelationshipActor, before.Status, *result)
		addTermsAuditDetails(details, "previous", before.Terms())
		addTermsAuditDetails(details, "", result.Terms())
		if result.PendingTerms != nil {
			addTermsAuditDetails(details, "proposed", result.PendingTerms.RelationshipTerms)
		} else if eventType == "relationship_terms_declined" {
			addTermsAuditDetails(details, "proposed", before.PendingTerms.RelationshipTerms)
		}
		return s.store.InsertRelationshipAuditEvent(ctx, result.ID, storage.SecurityAuditEvent{
			EventType: eventType, ActorUserID: cmd.UserID, OrganizationID: cmd.OrganizationID,
			IP: cmd.IP, RequestID: cmd.RequestID, Details: details,
		})
	})
	if err != nil {
		return nil, err
	}
	return result, nil
}

func addTermsAuditDetails(details map[string]interface{}, prefix string, terms domain.RelationshipTerms) {
	if prefix != "" {
		prefix += "_"
	}
	details[prefix+"capabilities"] = terms.Capabilities
	if terms.ValidTo != nil {
		details[prefix+"valid_to"] = terms.ValidTo.UTC().Format(time.RFC3339)
	}
}

// relationshipFor reads the relationship of a command at the version the
// person saw, when this party can run the action now.
func (s *RelationshipService) relationshipFor(ctx context.Context, cmd RelationshipCommand, action domain.RelationshipAction) (*domain.OrganizationRelationship, error) {
	before, err := s.store.GetOrganizationRelationship(ctx, cmd.RelationshipID)
	if err != nil {
		return nil, err
	}
	if before.Version != cmd.ExpectedVersion {
		return nil, storage.ErrVersionConflict
	}
	if !slices.Contains(before.ActionsFor(cmd.OrganizationID), action) {
		return nil, ErrRelationshipStatusConflict
	}
	return before, nil
}

func (s *RelationshipService) requireActiveParties(ctx context.Context, relationship domain.OrganizationRelationship) error {
	for _, id := range []string{relationship.Source.ID, relationship.Target.ID} {
		org, err := s.store.GetOrganizationByID(ctx, id)
		if err != nil {
			return err
		}
		if org.Status != domain.OrganizationStatusActive {
			return ErrRelationshipStatusConflict
		}
	}
	return nil
}

func requireRelationshipReason(cmd RelationshipCommand) func(context.Context, domain.OrganizationRelationship) error {
	return func(context.Context, domain.OrganizationRelationship) error {
		reason := strings.TrimSpace(cmd.Reason)
		if reason == "" || len([]rune(reason)) > relationshipReasonMaxLength {
			return ErrInvalidRelationshipCommand
		}
		return nil
	}
}

func (s *RelationshipService) transition(ctx context.Context, cmd RelationshipCommand, action domain.RelationshipAction, to domain.RelationshipStatus,
	check func(context.Context, domain.OrganizationRelationship) error, event func(map[string]interface{}) storage.SecurityAuditEvent,
) (*domain.OrganizationRelationship, error) {
	var result *domain.OrganizationRelationship
	err := s.store.WithinTenantTx(ctx, cmd.tenant(), func(ctx context.Context) error {
		before, err := s.relationshipFor(ctx, cmd, action)
		if err != nil {
			return err
		}
		if check != nil {
			if err := check(ctx, *before); err != nil {
				return err
			}
		}
		if to == domain.RelationshipStatusActive {
			if err := s.requireActiveParties(ctx, *before); err != nil {
				return err
			}
		}
		reason := strings.TrimSpace(cmd.Reason)
		if to == domain.RelationshipStatusActive {
			reason = ""
		}
		result, err = s.store.TransitionOrganizationRelationship(ctx, before.ID, to, reason, cmd.ExpectedVersion)
		if err != nil {
			return err
		}
		ev := event(relationshipAuditDetails(cmd.RelationshipActor, before.Status, *result))
		ev.ActorUserID, ev.OrganizationID, ev.IP, ev.RequestID = cmd.UserID, cmd.OrganizationID, cmd.IP, cmd.RequestID
		return s.store.InsertRelationshipAuditEvent(ctx, result.ID, ev)
	})
	return result, err
}

// requireSalesPartnerRoom applies the limits a platform administrator set on
// purpose. The defaults do not close the network that factories already use.
func (s *RelationshipService) requireSalesPartnerRoom(ctx context.Context, organizationID string, adding int64) error {
	entitlements, err := s.store.GetOrganizationEntitlements(ctx, organizationID)
	if err != nil {
		return err
	}
	if entitlements.Source != domain.OrganizationEntitlementSourcePlatformOverride {
		return nil
	}
	count, err := s.store.LockSalesPartnerCount(ctx)
	if err != nil {
		return err
	}
	if !entitlements.SalesNetworkEnabled || count+adding > entitlements.MaxSalesPartners {
		return ErrSalesNetworkNotAllowed
	}
	return nil
}

func relationshipAuditDetails(actor RelationshipActor, from domain.RelationshipStatus, after domain.OrganizationRelationship) map[string]interface{} {
	acting := after.Source
	if actor.OrganizationID == after.Target.ID {
		acting = after.Target
	}
	details := map[string]interface{}{
		"relationship_id": after.ID, "relationship_type": string(after.Type),
		"acting_organization": acting.Name, "acting_organization_id": acting.ID,
		"source_organization": after.Source.Name, "source_organization_id": after.Source.ID,
		"target_organization": after.Target.Name, "target_organization_id": after.Target.ID,
		"capabilities": after.Capabilities, "terms_version": after.TermsVersion, "origin": after.Origin,
		"to_status": string(after.Status), "to_version": after.Version, "open_work_count": after.OpenWorkCount,
	}
	if from != "" {
		details["from_status"] = string(from)
	}
	if after.StatusReason != "" {
		details["reason"] = after.StatusReason
	}
	return details
}

// RelationshipAction is one cross-organization operation to authorize.
type RelationshipAction struct {
	RelationshipActor
	RelationshipID string
	Capability     domain.RelationshipCapability
	// ResourceOrganizationIDs are the organizations of the shared resource, when
	// it already exists: all of them must be parties of this relationship.
	ResourceOrganizationIDs []string
}

// AuthorizeRelationshipAction is the only way to act on another organization:
// an active member of the acting one, an active relationship between both, the
// exact capability on the acting side, and a resource bound to those two. The
// role the person needs in their own organization is checked by each command.
// It returns the relationship, so the caller takes the other organization from
// it and never from the request.
func (s *RelationshipService) AuthorizeRelationshipAction(ctx context.Context, action RelationshipAction) (*domain.OrganizationRelationship, error) {
	if action.UserID == "" || action.OrganizationID == "" {
		return nil, ErrRelationshipActorDenied
	}
	var result *domain.OrganizationRelationship
	err := s.store.WithinTenantTx(ctx, action.tenant(), func(ctx context.Context) error {
		membership, err := s.store.GetActiveMembership(ctx, action.UserID, action.OrganizationID)
		if err != nil || membership == nil || membership.Status != domain.MembershipStatusActive {
			return ErrRelationshipActorDenied
		}
		relationship, err := s.store.GetOrganizationRelationship(ctx, action.RelationshipID)
		if err != nil {
			return err
		}
		if !relationship.UsableAt(s.now()) {
			return ErrRelationshipNotActive
		}
		if !relationship.Grants(action.OrganizationID, action.Capability) {
			return ErrRelationshipCapabilityDenied
		}
		for _, id := range action.ResourceOrganizationIDs {
			if !relationship.Has(id) {
				return ErrRelationshipCapabilityDenied
			}
		}
		result = relationship
		return nil
	})
	return result, err
}

// ManufacturerRelationships lists the relationships under which another factory
// manufactures for organizationID, only with factoryID when it is not empty.
func (s *RelationshipService) ManufacturerRelationships(ctx context.Context, organizationID, factoryID string) ([]domain.OrganizationRelationship, error) {
	candidates := []domain.OrganizationRelationship{}
	query := storage.RelationshipQuery{Status: domain.RelationshipStatusActive, CounterpartyID: factoryID, Limit: 100}
	for {
		page, err := s.store.ListOrganizationRelationships(ctx, query)
		if err != nil {
			return nil, err
		}
		for _, item := range page.Items {
			if item.UsableAt(s.now()) && item.Grants(organizationID, domain.RelationshipManufacturingCreate) {
				candidates = append(candidates, item)
			}
		}
		if query.Cursor = page.NextCursor; query.Cursor == "" {
			return candidates, nil
		}
	}
}

// ResolveManufacturer returns the relationship under which another factory
// manufactures for the actor's organization. With factoryID it must be that
// one; without it the only one available is taken, and with several the person
// chooses. Knowing the id of a factory is not enough to use it.
func (s *RelationshipService) ResolveManufacturer(ctx context.Context, actor RelationshipActor, factoryID string) (*domain.OrganizationRelationship, error) {
	candidates, err := s.ManufacturerRelationships(ctx, actor.OrganizationID, factoryID)
	if err != nil {
		return nil, err
	}
	if len(candidates) == 0 {
		return nil, ErrFactoryNotAuthorized
	}
	if len(candidates) > 1 {
		choice := &FactoryChoiceError{}
		for _, item := range candidates {
			choice.Factories = append(choice.Factories, item.Counterparty(actor.OrganizationID))
		}
		return nil, choice
	}
	return s.AuthorizeRelationshipAction(ctx, RelationshipAction{
		RelationshipActor: actor, RelationshipID: candidates[0].ID, Capability: domain.RelationshipManufacturingCreate,
	})
}
