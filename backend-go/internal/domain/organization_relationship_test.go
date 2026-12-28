package domain

import (
	"reflect"
	"slices"
	"testing"
	"time"
)

func testRelationship(relationshipType RelationshipType) OrganizationRelationship {
	return OrganizationRelationship{
		Source: RelationshipOrganization{ID: "source", Operational: true}, Target: RelationshipOrganization{ID: "target", Operational: true},
		Type: relationshipType, Status: RelationshipStatusActive, Capabilities: CapabilitiesForRelationship(relationshipType),
		ValidFrom: time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC),
	}
}

// Each capability belongs to one side. Reversing who proposed does not hand the
// store's permissions to the factory.
func TestRelationshipGrantsEachCapabilityToOneParty(t *testing.T) {
	seller := []RelationshipCapability{RelationshipCatalogConsume, RelationshipCatalogReceiveUpdates, RelationshipQuoteSubmit,
		RelationshipManufacturingCreate, RelationshipManufacturingViewStatus, RelationshipCommercialStatusShare}
	manufacturer := []RelationshipCapability{RelationshipQuoteView, RelationshipManufacturingReview}
	for _, test := range []struct {
		relationshipType RelationshipType
		source, target   []RelationshipCapability
	}{
		{RelationshipTypeSalesChannel, manufacturer, seller},
		{RelationshipTypeManufacturer, seller, manufacturer},
		{RelationshipTypeInstallationPartner, []RelationshipCapability{RelationshipInstallationAssign}, []RelationshipCapability{RelationshipInstallationExecute}},
		{RelationshipTypeServicePartner, nil, nil},
	} {
		relationship := testRelationship(test.relationshipType)
		for _, entry := range relationshipCapabilities {
			for party, want := range map[string][]RelationshipCapability{"source": test.source, "target": test.target, "stranger": nil, "": nil} {
				if got := relationship.Grants(party, entry.capability); got != slices.Contains(want, entry.capability) {
					t.Errorf("%s: %q grants %s = %v", test.relationshipType, party, entry.capability, got)
				}
			}
		}
	}
	narrow := testRelationship(RelationshipTypeSalesChannel)
	narrow.Capabilities = []RelationshipCapability{RelationshipQuoteSubmit}
	if narrow.Grants("target", RelationshipManufacturingCreate) {
		t.Error("a capability that was not agreed was granted")
	}
}

func TestNormalizeRelationshipCapabilities(t *testing.T) {
	got, ok := NormalizeRelationshipCapabilities(RelationshipTypeSalesChannel,
		[]RelationshipCapability{RelationshipManufacturingCreate, RelationshipQuoteSubmit, RelationshipQuoteSubmit})
	if !ok || !reflect.DeepEqual(got, []RelationshipCapability{RelationshipQuoteSubmit, RelationshipManufacturingCreate}) {
		t.Fatalf("normalized = %v ok=%v", got, ok)
	}
	for name, test := range map[string]struct {
		relationshipType RelationshipType
		requested        []RelationshipCapability
		ok               bool
	}{
		"nothing asked":        {RelationshipTypeSalesChannel, nil, false},
		"of another type":      {RelationshipTypeSalesChannel, []RelationshipCapability{RelationshipInstallationAssign}, false},
		"unknown":              {RelationshipTypeSalesChannel, []RelationshipCapability{"admin_all_other_org"}, false},
		"service has none yet": {RelationshipTypeServicePartner, nil, true},
	} {
		if _, ok := NormalizeRelationshipCapabilities(test.relationshipType, test.requested); ok != test.ok {
			t.Errorf("%s: ok = %v", name, ok)
		}
	}
}

func TestRelationshipUsableOnlyWhileEverythingHolds(t *testing.T) {
	now := time.Date(2026, 6, 1, 0, 0, 0, 0, time.UTC)
	past, future := now.Add(-time.Hour), now.Add(time.Hour)
	for name, test := range map[string]struct {
		change func(*OrganizationRelationship)
		want   bool
	}{
		"active":             {func(*OrganizationRelationship) {}, true},
		"until later":        {func(r *OrganizationRelationship) { r.ValidTo = &future }, true},
		"ended":              {func(r *OrganizationRelationship) { r.ValidTo = &past }, false},
		"ends now":           {func(r *OrganizationRelationship) { r.ValidTo = &now }, false},
		"starts later":       {func(r *OrganizationRelationship) { r.ValidFrom = future }, false},
		"invited":            {func(r *OrganizationRelationship) { r.Status = RelationshipStatusInvited }, false},
		"suspended":          {func(r *OrganizationRelationship) { r.Status = RelationshipStatusSuspended }, false},
		"terminated":         {func(r *OrganizationRelationship) { r.Status = RelationshipStatusTerminated }, false},
		"source is not open": {func(r *OrganizationRelationship) { r.Source.Operational = false }, false},
		"target is not open": {func(r *OrganizationRelationship) { r.Target.Operational = false }, false},
	} {
		relationship := testRelationship(RelationshipTypeSalesChannel)
		test.change(&relationship)
		if got := relationship.UsableAt(now); got != test.want {
			t.Errorf("%s: usable = %v", name, got)
		}
	}
}

func TestRelationshipActionsFollowTheParty(t *testing.T) {
	for _, test := range []struct {
		status         RelationshipStatus
		source, target []RelationshipAction
	}{
		{RelationshipStatusInvited, []RelationshipAction{RelationshipActionTerminate}, []RelationshipAction{RelationshipActionAccept, RelationshipActionTerminate}},
		{RelationshipStatusActive, []RelationshipAction{RelationshipActionSuspend, RelationshipActionUpdateTerms, RelationshipActionTerminate}, []RelationshipAction{RelationshipActionSuspend, RelationshipActionUpdateTerms, RelationshipActionTerminate}},
		{RelationshipStatusSuspended, []RelationshipAction{RelationshipActionReactivate, RelationshipActionTerminate}, []RelationshipAction{RelationshipActionTerminate}},
		{RelationshipStatusTerminated, []RelationshipAction{}, []RelationshipAction{}},
	} {
		relationship := testRelationship(RelationshipTypeSalesChannel)
		relationship.Status, relationship.SuspendedByOrganizationID = test.status, "source"
		if got := relationship.ActionsFor("source"); !reflect.DeepEqual(got, test.source) {
			t.Errorf("%s source = %v", test.status, got)
		}
		if got := relationship.ActionsFor("target"); !reflect.DeepEqual(got, test.target) {
			t.Errorf("%s target = %v", test.status, got)
		}
		if got := relationship.ActionsFor("stranger"); len(got) != 0 {
			t.Errorf("%s stranger = %v", test.status, got)
		}
	}
}

// Whoever proposed replaces or withdraws; the other party answers first.
func TestRelationshipActionsWithPendingTerms(t *testing.T) {
	relationship := testRelationship(RelationshipTypeSalesChannel)
	relationship.PendingTerms = &RelationshipTermsProposal{ByOrganizationID: "source"}
	if got := relationship.ActionsFor("source"); !slices.Contains(got, RelationshipActionUpdateTerms) || !slices.Contains(got, RelationshipActionDeclineTerms) || slices.Contains(got, RelationshipActionAcceptTerms) {
		t.Errorf("author = %v", got)
	}
	if got := relationship.ActionsFor("target"); slices.Contains(got, RelationshipActionUpdateTerms) || !slices.Contains(got, RelationshipActionDeclineTerms) || !slices.Contains(got, RelationshipActionAcceptTerms) {
		t.Errorf("other party = %v", got)
	}
}

func TestRelationshipTermsWithin(t *testing.T) {
	early, late := time.Date(2027, 1, 1, 0, 0, 0, 0, time.UTC), time.Date(2028, 1, 1, 0, 0, 0, 0, time.UTC)
	both := []RelationshipCapability{RelationshipQuoteSubmit, RelationshipQuoteView}
	one := both[:1]
	for _, test := range []struct {
		name          string
		next, current RelationshipTerms
		within, equal bool
	}{
		{"same", RelationshipTerms{both, &early}, RelationshipTerms{both, &early}, true, true},
		{"fewer", RelationshipTerms{one, nil}, RelationshipTerms{both, nil}, true, false},
		{"more", RelationshipTerms{both, nil}, RelationshipTerms{one, nil}, false, false},
		{"sooner", RelationshipTerms{both, &early}, RelationshipTerms{both, &late}, true, false},
		{"later", RelationshipTerms{both, &late}, RelationshipTerms{both, &early}, false, false},
		{"gains an end", RelationshipTerms{both, &late}, RelationshipTerms{both, nil}, true, false},
		{"loses its end", RelationshipTerms{both, nil}, RelationshipTerms{both, &late}, false, false},
		{"fewer but later", RelationshipTerms{one, &late}, RelationshipTerms{both, &early}, false, false},
	} {
		if within, equal := test.next.Within(test.current), test.next.Equal(test.current); within != test.within || equal != test.equal {
			t.Errorf("%s: within=%v equal=%v", test.name, within, equal)
		}
	}
}
