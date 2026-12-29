package domain

import (
	"math"
	"slices"
	"strings"
	"time"
	"unicode/utf8"
)

// Contrato: listas de precios de una fábrica para sus tiendas (#455).
//
// The factory decides either how much a product costs its stores or by how
// much its own cost is multiplied. The cost itself never leaves the factory.

type FactoryPriceBookStatus string

const (
	FactoryPriceBookDraft   FactoryPriceBookStatus = "draft"
	FactoryPriceBookActive  FactoryPriceBookStatus = "active"
	FactoryPriceBookRetired FactoryPriceBookStatus = "retired"
)

func IsValidFactoryPriceBookStatus(status FactoryPriceBookStatus) bool {
	return slices.Contains([]FactoryPriceBookStatus{FactoryPriceBookDraft, FactoryPriceBookActive, FactoryPriceBookRetired}, status)
}

// FactoryPriceLine is the rule of one product: a factor over its cost or a
// fixed price, never both.
type FactoryPriceLine struct {
	ProductID string   `json:"product_id"`
	Factor    *float64 `json:"factor,omitempty"`
	Price     *float64 `json:"price,omitempty"`
}

// FactoryPriceTerms is what the factory writes in a draft.
type FactoryPriceTerms struct {
	PublicationID string
	Name          string
	Notes         string
	Currency      string
	// Factor applies to the products without a line. Nil: all need a line.
	Factor *float64
	Lines  []FactoryPriceLine
	// EffectiveFrom nil means from the moment it is activated.
	EffectiveFrom *time.Time
	EffectiveTo   *time.Time
}

// FactoryPriceBook is one price list of a factory.
type FactoryPriceBook struct {
	FactoryPriceTerms
	ID             string
	OrganizationID string
	Status         FactoryPriceBookStatus
	// Version numbers the lists of the factory: 1, 2, 3… Zero in a draft.
	Version int64
	// Revision is the optimistic-concurrency token of the row.
	Revision int64
	// BasisFingerprint identifies the costs it was calculated with. Factory only.
	BasisFingerprint string
	RetireReason     string
	CreatedAt        time.Time
	UpdatedAt        time.Time
	ActivatedAt      *time.Time
	RetiredAt        *time.Time
}

const (
	factoryPriceNameMax   = 100
	factoryPriceNotesMax  = 1000
	factoryPriceFactorMax = 100
	factoryPriceMax       = 1e12
)

// Normalized trims the texts and rounds factors to four decimals and prices to
// two. It reports false when the terms cannot be kept.
func (t FactoryPriceTerms) Normalized() (FactoryPriceTerms, bool) {
	t.Name, t.Notes, t.Currency = strings.TrimSpace(t.Name), strings.TrimSpace(t.Notes), strings.TrimSpace(t.Currency)
	valid := t.Name != "" && utf8.RuneCountInString(t.Name) <= factoryPriceNameMax && utf8.RuneCountInString(t.Notes) <= factoryPriceNotesMax &&
		depositCurrencyPattern.MatchString(t.Currency) && len(t.Lines) <= CatalogPublicationMaxProducts &&
		(t.EffectiveFrom == nil || t.EffectiveTo == nil || t.EffectiveTo.After(*t.EffectiveFrom))
	round := func(value *float64, scale, limit float64) *float64 {
		if value == nil {
			return nil
		}
		out := math.Round(*value*scale) / scale
		valid = valid && out > 0 && out <= limit
		return &out
	}
	t.Factor = round(t.Factor, 10000, factoryPriceFactorMax)
	lines, seen := make([]FactoryPriceLine, 0, len(t.Lines)), map[string]bool{}
	for _, line := range t.Lines {
		line.ProductID = strings.ToLower(line.ProductID)
		valid = valid && !seen[line.ProductID] && (line.Factor == nil) != (line.Price == nil)
		seen[line.ProductID] = true
		line.Factor, line.Price = round(line.Factor, 10000, factoryPriceFactorMax), round(line.Price, 100, factoryPriceMax)
		lines = append(lines, line)
	}
	t.Lines = lines
	return t, valid
}

// Rule is what decides the price of a product: its line or the general factor.
// It reports false when the list has none for it.
func (t FactoryPriceTerms) Rule(productID string) (FactoryPriceLine, bool) {
	for _, line := range t.Lines {
		if line.ProductID == productID {
			return line, true
		}
	}
	return FactoryPriceLine{ProductID: productID, Factor: t.Factor}, t.Factor != nil
}

type FactoryPriceIssueCode string

const (
	// FactoryPriceIssueCatalogNotOffered: the version of the catalog was retired.
	FactoryPriceIssueCatalogNotOffered FactoryPriceIssueCode = "catalog_not_offered"
	// FactoryPriceIssueProductChanged: the factory no longer builds the product
	// as published, so today's cost is not the cost of what the stores sell.
	FactoryPriceIssueProductChanged FactoryPriceIssueCode = "product_changed"
	FactoryPriceIssueOptionMissing  FactoryPriceIssueCode = "option_missing"
	FactoryPriceIssueNoRule         FactoryPriceIssueCode = "no_rule"
	// FactoryPriceIssueNotInCatalog: a line of a product that is not published.
	FactoryPriceIssueNotInCatalog  FactoryPriceIssueCode = "not_in_catalog"
	FactoryPriceIssueNotCalculable FactoryPriceIssueCode = "not_calculable"
	// FactoryPriceIssueZeroPrice: the costs of the product are not loaded.
	FactoryPriceIssueZeroPrice    FactoryPriceIssueCode = "zero_price"
	FactoryPriceIssueValidityOver FactoryPriceIssueCode = "validity_over"
)

// FactoryPriceIssue is something that keeps a draft from being activated.
type FactoryPriceIssue struct {
	Code        FactoryPriceIssueCode
	ProductID   string
	ProductCode string
	ProductName string
	// OptionName is the option the workshop no longer has.
	OptionName string
}

// FactoryPriceExample is what a product costs the factory and its stores with
// its own measures and the first option of each choice. Factory only.
type FactoryPriceExample struct {
	ProductID   string
	ProductCode string
	ProductName string
	Rule        FactoryPriceLine
	Cost        float64
	Price       float64
}

// BelowCost warns that the factory would lose money. It does not stop it.
func (e FactoryPriceExample) BelowCost() bool { return e.Price < e.Cost }
