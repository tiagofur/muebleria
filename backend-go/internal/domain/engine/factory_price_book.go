package engine

import (
	"errors"
	"math"
	"slices"
	"sort"

	"github.com/tiagofur/muebles-backend/internal/domain"
)

// Contrato: precio de la fábrica para sus tiendas (#455).

var (
	ErrFactoryPriceNoRule = errors.New("the price list has no rule for the product")
	// ErrFactoryPriceSpecialMeasures: a fixed price covers the published
	// measures only; anything else needs the factory to quote it.
	ErrFactoryPriceSpecialMeasures = errors.New("a fixed price does not cover special measures")
)

// FactoryPriceBasis is what the workshop needs to price the products again
// later exactly as today: their recipes and every cost.
func FactoryPriceBasis(catalog domain.Catalog, productIDs []string) domain.Catalog {
	basis := catalog
	basis.Categories = nil
	basis.Modules = []domain.Module{}
	for _, module := range catalog.Modules {
		if slices.Contains(productIDs, module.ID) {
			// The database gives these lines in no particular order.
			module.HardwareLines = slices.Clone(module.HardwareLines)
			sort.Slice(module.HardwareLines, func(i, j int) bool { return module.HardwareLines[i].ID < module.HardwareLines[j].ID })
			basis.Modules = append(basis.Modules, module)
		}
	}
	return basis
}

// FactoryUnitPrice is what one unit costs a store under these terms, and what
// it costs the factory. The rule is the one of the workshop's own quotes: the
// factor multiplies materials and hardware, and the labor of the furniture is
// added as it is.
func FactoryUnitPrice(basis domain.Catalog, terms domain.FactoryPriceTerms, item domain.ProjectItem) (price, cost float64, err error) {
	rule, ok := terms.Rule(item.ModuleID)
	if !ok {
		return 0, 0, ErrFactoryPriceNoRule
	}
	module, _ := findModule(basis, item.ModuleID)
	if rule.Price != nil && (!item.InnerEdits.IsEmpty() || !publishedMeasures(module, item.CustomDims)) {
		return 0, 0, ErrFactoryPriceSpecialMeasures
	}
	factor := 1.0
	if rule.Factor != nil {
		factor = *rule.Factor
	}
	item.Quantity = 1
	breakdown, err := CalcProjectBreakdown(domain.Project{MarginFactor: factor, Items: []domain.ProjectItem{item}}, basis)
	if err != nil {
		return 0, 0, err
	}
	cost = roundMoney(breakdown.DirectCost + breakdown.LaborModular)
	if rule.Price != nil {
		return *rule.Price, cost, nil
	}
	return roundMoney(breakdown.SalePrice), cost, nil
}

func roundMoney(value float64) float64 { return math.Round(value*100) / 100 }

func publishedMeasures(module domain.Module, dims *domain.ItemCustomDims) bool {
	if dims == nil || *dims == (domain.ItemCustomDims{WidthMm: module.WidthMm, HeightMm: module.HeightMm, DepthMm: module.DepthMm}) {
		return true
	}
	return slices.ContainsFunc(module.Presets, func(preset domain.DimensionPreset) bool {
		return *dims == domain.ItemCustomDims{WidthMm: preset.WidthMm, HeightMm: preset.HeightMm, DepthMm: preset.DepthMm}
	})
}

// ReviewFactoryPrices calculates an example of each published product and says
// what keeps the terms from being applied to that version of the catalog.
func ReviewFactoryPrices(basis domain.Catalog, published domain.CatalogPublicationContent, terms domain.FactoryPriceTerms,
) ([]domain.FactoryPriceExample, []domain.FactoryPriceIssue, error) {
	examples, issues := []domain.FactoryPriceExample{}, []domain.FactoryPriceIssue{}
	ids := make([]string, len(published.Items))
	for i, item := range published.Items {
		ids[i] = item.Product.ProductID
	}
	today, _, err := BuildCatalogPublication(basis, ids)
	if err != nil {
		return nil, nil, err
	}
	recipes := map[string]string{}
	for _, item := range today.Items {
		recipes[item.Product.ProductID] = item.RecipeFingerprint
	}
	options := publicationOptions(basis)
	for _, option := range published.Manifest.Options {
		if _, ok := options[option.ID]; !ok {
			issues = append(issues, domain.FactoryPriceIssue{Code: domain.FactoryPriceIssueOptionMissing, OptionName: option.Name})
		}
	}
	for _, line := range terms.Lines {
		if !slices.Contains(ids, line.ProductID) {
			issues = append(issues, domain.FactoryPriceIssue{Code: domain.FactoryPriceIssueNotInCatalog, ProductID: line.ProductID})
		}
	}
	for _, item := range published.Items {
		product := item.Product
		issue := func(code domain.FactoryPriceIssueCode) {
			issues = append(issues, domain.FactoryPriceIssue{Code: code, ProductID: product.ProductID, ProductCode: product.Code, ProductName: product.Name})
		}
		if recipe := recipes[product.ProductID]; recipe == "" || recipe != item.RecipeFingerprint {
			issue(domain.FactoryPriceIssueProductChanged)
			continue
		}
		rule, ok := terms.Rule(product.ProductID)
		if !ok {
			issue(domain.FactoryPriceIssueNoRule)
			continue
		}
		price, cost, err := FactoryUnitPrice(basis, terms, exampleItem(basis, product))
		if err != nil {
			issue(domain.FactoryPriceIssueNotCalculable)
			continue
		}
		if price <= 0 {
			issue(domain.FactoryPriceIssueZeroPrice)
		}
		examples = append(examples, domain.FactoryPriceExample{ProductID: product.ProductID, ProductCode: product.Code, ProductName: product.Name,
			Rule: rule, Cost: cost, Price: price})
	}
	return examples, issues, nil
}

// exampleItem is the product with its own measures and the first option of
// each choice that must be made.
func exampleItem(basis domain.Catalog, product domain.CatalogPublicationProduct) domain.ProjectItem {
	item := domain.ProjectItem{ID: product.ProductID, ModuleID: product.ProductID, Quantity: 1, OptionChoices: map[string]string{}, DimsAuthoritative: true}
	// Only a parametric furniture takes measures; the others have their own.
	if module, _ := findModule(basis, product.ProductID); module.StructureID != "" {
		item.CustomDims = &domain.ItemCustomDims{WidthMm: product.WidthMm, HeightMm: product.HeightMm, DepthMm: product.DepthMm}
	}
	for _, choice := range product.Choices {
		if choice.Required && len(choice.OptionIDs) > 0 {
			item.OptionChoices[choice.Role] = choice.OptionIDs[0]
		}
	}
	return item
}
