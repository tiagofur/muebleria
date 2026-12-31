package domain

// StoreRecipesBlocker is why a factory cannot hide its recipes from a store yet.
type StoreRecipesBlocker string

const (
	// StoreRecipesLinkStopped: the relationship is not active or does not include the catalog.
	StoreRecipesLinkStopped StoreRecipesBlocker = "relationship_not_usable"
	// StoreRecipesCostsFirst: a store with costs calculates its prices with the recipe.
	StoreRecipesCostsFirst StoreRecipesBlocker = "costs_not_removed"
	// StoreRecipesOwn: the store would stop reading recipes that it made itself.
	StoreRecipesOwn StoreRecipesBlocker = "store_has_own_recipes"
)

// StoreRecipesReview is what a factory sees before it hides its recipes from a
// store it created (#454).
type StoreRecipesReview struct {
	// Copied: the catalog of the store came from this factory.
	Copied bool
	// Withheld: the store already reads no recipe.
	Withheld      bool
	Usable        bool
	CostsWithheld bool
	OwnRecipes    bool
	Furniture     int64
}

// Blockers is empty when the recipes can be hidden, or when there is nothing to hide.
func (r StoreRecipesReview) Blockers() []StoreRecipesBlocker {
	out := []StoreRecipesBlocker{}
	if !r.Copied || r.Withheld {
		return out
	}
	if !r.Usable {
		out = append(out, StoreRecipesLinkStopped)
	}
	if !r.CostsWithheld {
		out = append(out, StoreRecipesCostsFirst)
	}
	if r.OwnRecipes {
		out = append(out, StoreRecipesOwn)
	}
	return out
}

func (r StoreRecipesReview) Withholdable() bool {
	return r.Copied && !r.Withheld && len(r.Blockers()) == 0
}
