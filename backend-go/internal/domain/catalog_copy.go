package domain

import (
	"slices"
	"strings"
)

// Contrato: qué mueble copiado de una tienda es cuál de su fábrica (#454). The
// system compares and never decides.

type CatalogCopyClass string

const (
	// CatalogCopyEquivalent sells and builds the same as the product.
	CatalogCopyEquivalent CatalogCopyClass = "equivalent"
	// CatalogCopyCommercial only differs in name, category, appearance or in
	// which options are offered. A sale still has to choose published ones.
	CatalogCopyCommercial CatalogCopyClass = "commercial"
	// CatalogCopyManufacturing is built or measured in another way.
	CatalogCopyManufacturing CatalogCopyClass = "manufacturing"
	// CatalogCopyUnverified: the version does not say how the product is built.
	CatalogCopyUnverified CatalogCopyClass = "unverified"
	// CatalogCopyUnmatched: no product of the version has its code.
	CatalogCopyUnmatched CatalogCopyClass = "unmatched"
)

var CatalogCopyClasses = []CatalogCopyClass{CatalogCopyEquivalent, CatalogCopyCommercial, CatalogCopyManufacturing, CatalogCopyUnverified, CatalogCopyUnmatched}

// Linkable reports whether the copy may be declared to be the product.
func (c CatalogCopyClass) Linkable() bool {
	return c == CatalogCopyEquivalent || c == CatalogCopyCommercial
}

type CatalogCopyDecision string

const (
	CatalogCopyPending CatalogCopyDecision = "pending"
	CatalogCopyLinked  CatalogCopyDecision = "linked"
	CatalogCopyOwn     CatalogCopyDecision = "own"
)

func IsValidCatalogCopyDecision(decision CatalogCopyDecision) bool {
	return decision == CatalogCopyPending || decision == CatalogCopyLinked || decision == CatalogCopyOwn
}

// StoreCatalogCopyDecision is what the store said of one copy. Version is 0
// while it has said nothing.
type StoreCatalogCopyDecision struct {
	ModuleID  string
	Decision  CatalogCopyDecision
	ProductID string
	Version   int64
}

type StoreCatalogCopy struct {
	ModuleID    string
	Code        string
	Name        string
	ProductID   string
	ProductName string
	Class       CatalogCopyClass
	Areas       []CatalogPublicationArea
	Decision    CatalogCopyDecision
	Version     int64
}

// CompareCatalogCopy classifies one copy of the store against one product.
// store is the projection of the store's own catalog. recipeMatches is nil when
// the version does not say how the product is built.
func CompareCatalogCopy(store CatalogPublicationContent, copied CatalogPublicationItem, published CatalogPublicationContent, product CatalogPublicationItem, recipeMatches *bool,
) (CatalogCopyClass, []CatalogPublicationArea) {
	// The same things have another id in each workshop: the copy is read with
	// the ids of the factory, found by code.
	options, categories := map[string]string{}, map[string]string{}
	factoryOptions := map[string]string{}
	for _, option := range published.Manifest.Options {
		factoryOptions[option.Kind+":"+option.Code] = option.ID
	}
	translated := CatalogPublicationManifest{SchemaVersion: store.Manifest.SchemaVersion}
	for _, option := range store.Manifest.Options {
		if id, ok := factoryOptions[option.Kind+":"+option.Code]; ok {
			options[option.ID] = id
			option.ID = id
		}
		translated.Options = append(translated.Options, option)
	}
	factoryCategories := categoryPaths(published.Manifest.Categories)
	for id, path := range categoryPaths(store.Manifest.Categories) {
		for factoryID, factoryPath := range factoryCategories {
			if path == factoryPath {
				categories[id] = factoryID
			}
		}
	}
	translate := func(names map[string]string, id string) string {
		if other, ok := names[id]; ok {
			return other
		}
		return id
	}
	mine, theirs := copied.Product, product.Product
	mine.ProductID, mine.CategoryID = theirs.ProductID, translate(categories, mine.CategoryID)
	sorted := func(choices []CatalogPublicationChoice, names map[string]string) []CatalogPublicationChoice {
		out := slices.Clone(choices)
		for i := range out {
			ids := make([]string, len(out[i].OptionIDs))
			for j, id := range out[i].OptionIDs {
				ids[j] = translate(names, id)
			}
			slices.Sort(ids)
			out[i].OptionIDs = ids
		}
		slices.SortStableFunc(out, func(a, b CatalogPublicationChoice) int {
			return strings.Compare(a.Kind+":"+a.Role, b.Kind+":"+b.Role)
		})
		return out
	}
	mine.Choices, theirs.Choices = sorted(mine.Choices, options), sorted(theirs.Choices, nil)
	mine.Presets, theirs.Presets = sortedMeasures(mine.Presets), sortedMeasures(theirs.Presets)
	used := func(manifest CatalogPublicationManifest, product CatalogPublicationProduct) CatalogPublicationManifest {
		out := CatalogPublicationManifest{SchemaVersion: manifest.SchemaVersion}
		for _, option := range manifest.Options {
			if slices.ContainsFunc(product.Choices, func(choice CatalogPublicationChoice) bool { return slices.Contains(choice.OptionIDs, option.ID) }) {
				out.Options = append(out.Options, option)
			}
		}
		return out
	}

	areas, manufacturing := []CatalogPublicationArea{}, false
	for _, change := range CompareCatalogPublications(
		CatalogPublicationContent{Manifest: used(published.Manifest, theirs), Items: []CatalogPublicationItem{{Product: theirs}}},
		CatalogPublicationContent{Manifest: used(translated, mine), Items: []CatalogPublicationItem{{Product: mine}}},
	) {
		for _, area := range change.Areas {
			if !slices.Contains(areas, area) {
				areas = append(areas, area)
			}
			switch area {
			case CatalogAreaName, CatalogAreaCategory, CatalogAreaAppearance:
			case CatalogAreaChoices:
				manufacturing = manufacturing || !equalJSON(decisions(mine.Choices), decisions(theirs.Choices))
			default:
				manufacturing = true
			}
		}
	}
	if recipeMatches != nil && !*recipeMatches {
		areas, manufacturing = append(areas, CatalogAreaManufacturing), true
	}
	switch {
	case manufacturing:
		return CatalogCopyManufacturing, areas
	case recipeMatches == nil:
		return CatalogCopyUnverified, areas
	case len(areas) > 0:
		return CatalogCopyCommercial, areas
	}
	return CatalogCopyEquivalent, areas
}

// decisions are what a sale has to answer, without the answers offered.
func decisions(choices []CatalogPublicationChoice) []CatalogPublicationChoice {
	out := make([]CatalogPublicationChoice, len(choices))
	for i, choice := range choices {
		out[i] = CatalogPublicationChoice{Role: choice.Role, Kind: choice.Kind, Required: choice.Required}
	}
	return out
}

func sortedMeasures(presets []CatalogPublicationMeasures) []CatalogPublicationMeasures {
	out := slices.Clone(presets)
	slices.SortFunc(out, func(a, b CatalogPublicationMeasures) int {
		if c := strings.Compare(a.Name, b.Name); c != 0 {
			return c
		}
		return slices.Compare([]int{a.WidthMm, a.HeightMm, a.DepthMm}, []int{b.WidthMm, b.HeightMm, b.DepthMm})
	})
	return out
}

func categoryPaths(categories []CatalogPublicationCategory) map[string]string {
	byID := make(map[string]CatalogPublicationCategory, len(categories))
	for _, category := range categories {
		byID[category.ID] = category
	}
	out := make(map[string]string, len(categories))
	for _, category := range categories {
		path, at := category.Name, category
		for range categories { // a cycle does not hang it
			parent, ok := byID[at.ParentID]
			if !ok {
				break
			}
			path, at = parent.Name+"\x00"+path, parent
		}
		out[category.ID] = path
	}
	return out
}
