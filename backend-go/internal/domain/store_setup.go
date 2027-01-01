package domain

// StoreSetupStepKey is something a factory or its store decides before the
// store quotes with the catalog and the prices of the factory (#459).
type StoreSetupStepKey string

const (
	StoreSetupRelationship   StoreSetupStepKey = "relationship"
	StoreSetupTeam           StoreSetupStepKey = "team"
	StoreSetupPublication    StoreSetupStepKey = "catalog_published"
	StoreSetupSubscription   StoreSetupStepKey = "catalog_in_use"
	StoreSetupFurniture      StoreSetupStepKey = "furniture_confirmed"
	StoreSetupPurchasePrices StoreSetupStepKey = "purchase_prices"
	StoreSetupRetailPrices   StoreSetupStepKey = "retail_prices"
)

type StoreSetupStatus string

const (
	StoreSetupDone StoreSetupStatus = "done"
	// StoreSetupWaiting: somebody acted, and it is not in force yet.
	StoreSetupWaiting StoreSetupStatus = "waiting"
	StoreSetupTodo    StoreSetupStatus = "todo"
)

type StoreSetupStep struct {
	Key    StoreSetupStepKey
	Status StoreSetupStatus
	// Owner is the side that does it.
	Owner StoreSetupOwner
}

type StoreSetupOwner string

const (
	StoreSetupByFactory StoreSetupOwner = "factory"
	StoreSetupByStore   StoreSetupOwner = "store"
	StoreSetupByEither  StoreSetupOwner = "either"
)

// StoreSetup is what both sides may know of the way of a store to its first quote.
type StoreSetup struct {
	RelationshipID         string
	StoreID, StoreName     string
	FactoryID, FactoryName string
	// CanEnter: the person is also a member of the store.
	CanEnter          bool
	Invited           bool
	Usable            bool
	TeamJoined        bool
	TeamInvited       bool
	Published         bool
	Subscribed        bool
	Products          int64
	Linked            int64
	PurchaseCurrent   bool
	PurchaseScheduled bool
	// Priced counts the products of the version in use that have a price today.
	Priced          int64
	Sellable        int64
	RetailCurrent   bool
	RetailScheduled bool
	CostsWithheld   bool
}

// Steps in the order that lets each one be done.
func (s StoreSetup) Steps() []StoreSetupStep {
	status := func(done, waiting bool) StoreSetupStatus {
		switch {
		case done:
			return StoreSetupDone
		case waiting:
			return StoreSetupWaiting
		}
		return StoreSetupTodo
	}
	// A list made over another version may give no price to the one in use.
	bought := s.PurchaseCurrent && (!s.Subscribed || s.Priced > 0)
	return []StoreSetupStep{
		{StoreSetupRelationship, status(s.Usable, s.Invited), StoreSetupByEither},
		{StoreSetupTeam, status(s.TeamJoined, s.TeamInvited), StoreSetupByStore},
		{StoreSetupPublication, status(s.Published || s.Subscribed, false), StoreSetupByFactory},
		{StoreSetupSubscription, status(s.Subscribed, false), StoreSetupByStore},
		{StoreSetupFurniture, status(s.Linked > 0, false), StoreSetupByStore},
		{StoreSetupPurchasePrices, status(bought, s.PurchaseScheduled), StoreSetupByFactory},
		{StoreSetupRetailPrices, status(s.RetailCurrent, s.RetailScheduled), StoreSetupByStore},
	}
}

// Ready: the store can quote at least one piece of furniture of the factory.
// The team does not count: the person who created the store can quote too.
func (s StoreSetup) Ready() bool {
	return s.Usable && s.Subscribed && s.Sellable > 0 && s.RetailCurrent
}
