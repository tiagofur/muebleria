package domain

import "testing"

func TestStoreSetupStepsAndReadiness(t *testing.T) {
	ready := StoreSetup{Usable: true, TeamJoined: true, Published: true, Subscribed: true, Products: 2, Linked: 2, PurchaseCurrent: true, Priced: 2, Sellable: 1, RetailCurrent: true}
	for name, tc := range map[string]struct {
		change func(*StoreSetup)
		key    StoreSetupStepKey
		want   StoreSetupStatus
		ready  bool
	}{
		"ready":                        {func(*StoreSetup) {}, StoreSetupRelationship, StoreSetupDone, true},
		"invited":                      {func(s *StoreSetup) { s.Usable, s.Invited = false, true }, StoreSetupRelationship, StoreSetupWaiting, false},
		"suspended":                    {func(s *StoreSetup) { s.Usable = false }, StoreSetupRelationship, StoreSetupTodo, false},
		"nobody in the team":           {func(s *StoreSetup) { s.TeamJoined = false }, StoreSetupTeam, StoreSetupTodo, true},
		"team invited":                 {func(s *StoreSetup) { s.TeamJoined, s.TeamInvited = false, true }, StoreSetupTeam, StoreSetupWaiting, true},
		"retired version still in use": {func(s *StoreSetup) { s.Published = false }, StoreSetupPublication, StoreSetupDone, true},
		"no catalog in use":            {func(s *StoreSetup) { s.Subscribed, s.Priced, s.Linked, s.Sellable = false, 0, 0, 0 }, StoreSetupSubscription, StoreSetupTodo, false},
		"price before the catalog":     {func(s *StoreSetup) { s.Subscribed, s.Priced, s.Linked, s.Sellable = false, 0, 0, 0 }, StoreSetupPurchasePrices, StoreSetupDone, false},
		"list of another version":      {func(s *StoreSetup) { s.Priced, s.Sellable = 0, 0 }, StoreSetupPurchasePrices, StoreSetupTodo, false},
		"price scheduled":              {func(s *StoreSetup) { s.PurchaseCurrent, s.PurchaseScheduled, s.Priced, s.Sellable = false, true, 0, 0 }, StoreSetupPurchasePrices, StoreSetupWaiting, false},
		"confirmed without a price":    {func(s *StoreSetup) { s.Sellable = 0 }, StoreSetupFurniture, StoreSetupDone, false},
		"retail scheduled":             {func(s *StoreSetup) { s.RetailCurrent, s.RetailScheduled = false, true }, StoreSetupRetailPrices, StoreSetupWaiting, false},
	} {
		setup := ready
		tc.change(&setup)
		if setup.Ready() != tc.ready {
			t.Errorf("%s: ready = %v", name, setup.Ready())
		}
		for _, step := range setup.Steps() {
			if step.Key == tc.key && step.Status != tc.want {
				t.Errorf("%s: %s is %s", name, step.Key, step.Status)
			}
		}
	}
}
