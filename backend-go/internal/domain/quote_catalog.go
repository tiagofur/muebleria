package domain

import (
	"slices"
	"strings"
)

// Contrato: versión del catálogo de la fábrica con la que se hizo una
// cotización de tienda y producto publicado de cada unidad (#454).

// QuoteCatalogReason says why a unit is not a product of the version.
type QuoteCatalogReason string

const (
	// QuoteCatalogOwnProduct: the store keeps this furniture as its own.
	QuoteCatalogOwnProduct QuoteCatalogReason = "own_product"
	// QuoteCatalogNotLinked: nobody of the store said which product it is.
	QuoteCatalogNotLinked QuoteCatalogReason = "not_linked"
	// QuoteCatalogCopyChanged: it was linked and is no longer built like the
	// product, or the version cannot say it.
	QuoteCatalogCopyChanged QuoteCatalogReason = "copy_changed"
	// QuoteCatalogProductNotPublished: the version does not have the product.
	QuoteCatalogProductNotPublished QuoteCatalogReason = "product_not_published"
	// QuoteCatalogOptionNotPublished: a chosen option is not offered with it.
	QuoteCatalogOptionNotPublished QuoteCatalogReason = "option_not_published"
)

var QuoteCatalogReasons = []QuoteCatalogReason{QuoteCatalogOwnProduct, QuoteCatalogNotLinked, QuoteCatalogCopyChanged, QuoteCatalogProductNotPublished, QuoteCatalogOptionNotPublished}

// QuoteCatalogOption is one choice of the unit with the id of the factory.
type QuoteCatalogOption struct {
	Role     string `json:"role"`
	OptionID string `json:"option_id"`
}

// QuoteCatalogUnit is one quoted unit. Reason is empty when it is exactly a
// product of the version, and only then it has a product.
type QuoteCatalogUnit struct {
	FurnitureInstanceID string
	Reason              QuoteCatalogReason
	ProductID           string
	SourceVersion       int64
	Checksum            string
	Options             []QuoteCatalogOption
}

// QuoteCatalog never moves to another version: a new quote revision does.
type QuoteCatalog struct {
	FactoryOrganizationID string
	RelationshipID        string
	SubscriptionID        string
	PublicationID         string
	CatalogVersion        int64
	Units                 []QuoteCatalogUnit
}

// Complete reports whether every unit is a product of the version.
func (c QuoteCatalog) Complete() bool {
	return !slices.ContainsFunc(c.Units, func(unit QuoteCatalogUnit) bool { return unit.Reason != "" })
}

// PublishedQuoteOptions finds the published option of each choice of a sale,
// given with the ids of the store by role. It reports false when one of them is
// not offered with the product.
func PublishedQuoteOptions(store CatalogPublicationManifest, published CatalogPublicationManifest, product CatalogPublicationProduct, choices map[string]string) ([]QuoteCatalogOption, bool) {
	mine, theirs := map[string]CatalogPublicationOption{}, map[string]string{}
	for _, option := range store.Options {
		mine[option.ID] = option
	}
	for _, option := range published.Options {
		theirs[option.Kind+":"+option.Code] = option.ID
	}
	out := []QuoteCatalogOption{}
	for key, id := range choices {
		// A drawer may have its own insert: it is a choice of the same group.
		role, _, _ := strings.Cut(key, AccessoryBayChoiceSeparator)
		role = strings.TrimSpace(role)
		chosen, known := mine[id]
		offered := theirs[chosen.Kind+":"+chosen.Code]
		if !known && id != AccessoryChoiceNone {
			return nil, false
		}
		if !slices.ContainsFunc(product.Choices, func(choice CatalogPublicationChoice) bool {
			if id == AccessoryChoiceNone {
				return choice.Kind == "hardware" && !choice.Required && strings.EqualFold(choice.Role, role)
			}
			// As the resolver: only the role of a board is exact.
			same := choice.Role == role || (choice.Kind != "board" && strings.EqualFold(choice.Role, role))
			return same && choice.Kind == chosen.Kind && offered != "" && slices.Contains(choice.OptionIDs, offered)
		}) {
			return nil, false
		}
		if id == AccessoryChoiceNone {
			offered = AccessoryChoiceNone
		}
		out = append(out, QuoteCatalogOption{Role: key, OptionID: offered})
	}
	slices.SortFunc(out, func(a, b QuoteCatalogOption) int { return strings.Compare(a.Role, b.Role) })
	return out, true
}
