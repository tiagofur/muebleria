package domain

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"slices"
	"time"
)

// Contrato: publicaciones del catálogo de una fábrica para sus tiendas (#454).
//
// A publication carries what a store needs to sell and nothing else. Every
// type here is an explicit projection: a field of the workshop's catalog only
// leaves the factory when somebody adds it on purpose. Costs, waste, suppliers,
// recipes, formulas, machining and internal notes have no place in them.

const CatalogPublicationSchemaVersion = 1

// CatalogPublicationMaxProducts bounds one publication.
const CatalogPublicationMaxProducts = 2000

type CatalogPublicationStatus string

const (
	CatalogPublicationDraft     CatalogPublicationStatus = "draft"
	CatalogPublicationPublished CatalogPublicationStatus = "published"
	CatalogPublicationRetired   CatalogPublicationStatus = "retired"
)

func IsValidCatalogPublicationStatus(status CatalogPublicationStatus) bool {
	return slices.Contains([]CatalogPublicationStatus{CatalogPublicationDraft, CatalogPublicationPublished, CatalogPublicationRetired}, status)
}

// CatalogPublication is one version of the catalog a factory offers.
type CatalogPublication struct {
	ID             string
	OrganizationID string
	Status         CatalogPublicationStatus
	// Version numbers the publications of the factory: 1, 2, 3… Zero in a draft.
	Version int64
	// Revision is the optimistic-concurrency token of the row.
	Revision int64
	Notes    string
	// ProductIDs are the pieces of furniture the factory chose.
	ProductIDs []string
	// ContentFingerprint identifies what the stores receive.
	ContentFingerprint string
	// SourceFingerprint also covers the private definitions. Factory only.
	SourceFingerprint string
	RetireReason      string
	CreatedAt         time.Time
	UpdatedAt         time.Time
	PublishedAt       *time.Time
	RetiredAt         *time.Time
}

type CatalogPublicationCategory struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	ParentID  string `json:"parent_id,omitempty"`
	SortOrder int    `json:"sort_order"`
}

// CatalogPublicationOption is a board, edge band, hardware or subassembly the
// store may choose.
type CatalogPublicationOption struct {
	ID                string  `json:"id"`
	Kind              string  `json:"kind"`
	Code              string  `json:"code"`
	Name              string  `json:"name"`
	ThicknessMm       float64 `json:"thickness_mm,omitempty"`
	Grain             bool    `json:"grain,omitempty"`
	ImageURL          string  `json:"image_url,omitempty"`
	PreviewColor      string  `json:"preview_color,omitempty"`
	PreviewTextureURL string  `json:"preview_texture_url,omitempty"`
}

type CatalogPublicationMeasures struct {
	Name     string `json:"name,omitempty"`
	WidthMm  int    `json:"width_mm"`
	HeightMm int    `json:"height_mm"`
	DepthMm  int    `json:"depth_mm"`
}

// CatalogPublicationParameter is a parameter without the consumer it drives.
type CatalogPublicationParameter struct {
	Name         string                     `json:"name"`
	Label        string                     `json:"label"`
	Type         FurnitureParameterType     `json:"type"`
	Category     FurnitureParameterCategory `json:"category"`
	Unit         FurnitureParameterUnit     `json:"unit,omitempty"`
	Required     bool                       `json:"required"`
	DefaultValue any                        `json:"default_value,omitempty"`
	Min          *float64                   `json:"min,omitempty"`
	Max          *float64                   `json:"max,omitempty"`
	Step         *float64                   `json:"step,omitempty"`
	Integer      bool                       `json:"integer,omitempty"`
	MaxLength    *int                       `json:"max_length,omitempty"`
	Options      []string                   `json:"options,omitempty"`
}

// CatalogPublicationChoice is one decision of the sale and what may be chosen.
type CatalogPublicationChoice struct {
	Role      string   `json:"role"`
	Name      string   `json:"name"`
	Kind      string   `json:"kind"`
	Required  bool     `json:"required"`
	OptionIDs []string `json:"option_ids"`
}

// CatalogPublicationProduct is one piece of furniture as the store sees it.
type CatalogPublicationProduct struct {
	// ProductID stays the same through every publication of the factory.
	ProductID         string                        `json:"product_id"`
	Code              string                        `json:"code"`
	Name              string                        `json:"name"`
	CategoryID        string                        `json:"category_id,omitempty"`
	FurnitureType     string                        `json:"furniture_type"`
	PanelThicknessDim string                        `json:"panel_thickness_dim,omitempty"`
	ImageURL          string                        `json:"image_url,omitempty"`
	WidthMm           int                           `json:"width_mm"`
	HeightMm          int                           `json:"height_mm"`
	DepthMm           int                           `json:"depth_mm"`
	BaseMode          string                        `json:"base_mode"`
	BaseClearanceMm   *int                          `json:"base_clearance_mm,omitempty"`
	Presets           []CatalogPublicationMeasures  `json:"presets"`
	Parameters        []CatalogPublicationParameter `json:"parameters"`
	Choices           []CatalogPublicationChoice    `json:"choices"`
}

// CatalogPublicationItem is a product with its evidence.
type CatalogPublicationItem struct {
	Product  CatalogPublicationProduct
	Checksum string
	// SourceVersion is the version of the furniture in the factory's catalog.
	SourceVersion int64
	// SourceFingerprint covers how the factory builds it. Factory only.
	SourceFingerprint string
	// RecipeFingerprint covers the same without the ids of the catalog, to
	// compare it with a copy in another workshop. Factory only.
	RecipeFingerprint string
}

// CatalogPublicationManifest is what the products of a publication share.
type CatalogPublicationManifest struct {
	SchemaVersion int                          `json:"schema_version"`
	Categories    []CatalogPublicationCategory `json:"categories"`
	Options       []CatalogPublicationOption   `json:"options"`
}

type CatalogPublicationContent struct {
	Manifest CatalogPublicationManifest
	Items    []CatalogPublicationItem
}

// ContentFingerprint identifies what the stores receive.
func (c CatalogPublicationContent) ContentFingerprint() (string, error) {
	checksums := make([]string, len(c.Items))
	for i, item := range c.Items {
		checksums[i] = item.Checksum
	}
	return CatalogPublicationHash([]any{c.Manifest, checksums})
}

// SourceFingerprint also moves when only the private definition changed.
func (c CatalogPublicationContent) SourceFingerprint() (string, error) {
	content, err := c.ContentFingerprint()
	if err != nil {
		return "", err
	}
	sources := []string{content}
	for _, item := range c.Items {
		sources = append(sources, item.SourceFingerprint)
	}
	return CatalogPublicationHash(sources)
}

// CatalogPublicationHash hashes the JSON of a value: struct fields keep their
// order and map keys are sorted, so equal values hash equal.
func CatalogPublicationHash(value any) (string, error) {
	raw, err := json.Marshal(value)
	if err != nil {
		return "", fmt.Errorf("catalog publication fingerprint: %w", err)
	}
	return fmt.Sprintf("sha256-%x", sha256.Sum256(raw)), nil
}

type CatalogPublicationIssueCode string

const (
	CatalogIssueNoProducts           CatalogPublicationIssueCode = "no_products"
	CatalogIssueUnchanged            CatalogPublicationIssueCode = "unchanged"
	CatalogIssueProductMissing       CatalogPublicationIssueCode = "product_missing"
	CatalogIssueMeasuresMissing      CatalogPublicationIssueCode = "measures_missing"
	CatalogIssueDefinitionIncomplete CatalogPublicationIssueCode = "definition_incomplete"
	CatalogIssueChoiceWithoutOptions CatalogPublicationIssueCode = "choice_without_options"
)

// CatalogPublicationIssue is a reason not to publish.
type CatalogPublicationIssue struct {
	Code        CatalogPublicationIssueCode
	ProductID   string
	ProductCode string
	ProductName string
	// Role is the choice nobody could answer.
	Role string
}

type CatalogPublicationChangeKind string

const (
	CatalogProductAdded   CatalogPublicationChangeKind = "product_added"
	CatalogProductRemoved CatalogPublicationChangeKind = "product_removed"
	CatalogProductChanged CatalogPublicationChangeKind = "product_changed"
	CatalogOptionChanged  CatalogPublicationChangeKind = "option_changed"
)

type CatalogPublicationArea string

const (
	CatalogAreaName          CatalogPublicationArea = "name"
	CatalogAreaCategory      CatalogPublicationArea = "category"
	CatalogAreaAppearance    CatalogPublicationArea = "appearance"
	CatalogAreaFurnitureType CatalogPublicationArea = "furniture_type"
	CatalogAreaMeasures      CatalogPublicationArea = "measures"
	CatalogAreaBase          CatalogPublicationArea = "base"
	CatalogAreaParameters    CatalogPublicationArea = "parameters"
	CatalogAreaChoices       CatalogPublicationArea = "choices"
	CatalogAreaThickness     CatalogPublicationArea = "thickness"
	CatalogAreaManufacturing CatalogPublicationArea = "manufacturing"
)

// CatalogPublicationChange is one difference between two publications.
// Breaking means that something sold with the earlier one may stop being valid.
type CatalogPublicationChange struct {
	Kind     CatalogPublicationChangeKind
	ID       string
	Code     string
	Name     string
	Areas    []CatalogPublicationArea
	Breaking bool
}

// CompareCatalogPublications lists what changes for whoever moves from one
// publication to the next, in the order of the products.
func CompareCatalogPublications(before, after CatalogPublicationContent) []CatalogPublicationChange {
	changes := []CatalogPublicationChange{}
	previous := make(map[string]CatalogPublicationItem, len(before.Items))
	for _, item := range before.Items {
		previous[item.Product.ProductID] = item
	}
	kept := map[string]bool{}
	for _, item := range after.Items {
		product := item.Product
		kept[product.ProductID] = true
		change := CatalogPublicationChange{Kind: CatalogProductAdded, ID: product.ProductID, Code: product.Code, Name: product.Name}
		if old, ok := previous[product.ProductID]; ok {
			change.Kind = CatalogProductChanged
			change.Areas, change.Breaking = compareCatalogProducts(old.Product, product)
			if old.SourceFingerprint != item.SourceFingerprint {
				change.Areas = append(change.Areas, CatalogAreaManufacturing)
			}
			if len(change.Areas) == 0 {
				continue
			}
		}
		changes = append(changes, change)
	}
	for _, item := range before.Items {
		if product := item.Product; !kept[product.ProductID] {
			changes = append(changes, CatalogPublicationChange{Kind: CatalogProductRemoved, ID: product.ProductID, Code: product.Code, Name: product.Name, Breaking: true})
		}
	}
	options := make(map[string]CatalogPublicationOption, len(before.Manifest.Options))
	for _, option := range before.Manifest.Options {
		options[option.ID] = option
	}
	for _, option := range after.Manifest.Options {
		old, ok := options[option.ID]
		if !ok || old == option {
			continue
		}
		change := CatalogPublicationChange{Kind: CatalogOptionChanged, ID: option.ID, Code: option.Code, Name: option.Name}
		if old.Name != option.Name || old.Code != option.Code {
			change.Areas = append(change.Areas, CatalogAreaName)
		}
		if old.ImageURL != option.ImageURL || old.PreviewColor != option.PreviewColor || old.PreviewTextureURL != option.PreviewTextureURL || old.Grain != option.Grain {
			change.Areas = append(change.Areas, CatalogAreaAppearance)
		}
		if old.ThicknessMm != option.ThicknessMm || old.Kind != option.Kind {
			change.Areas, change.Breaking = append(change.Areas, CatalogAreaThickness), true
		}
		changes = append(changes, change)
	}
	return changes
}

func compareCatalogProducts(old, next CatalogPublicationProduct) ([]CatalogPublicationArea, bool) {
	areas, breaking := []CatalogPublicationArea{}, false
	note := func(changed, breaks bool, area CatalogPublicationArea) {
		if changed {
			areas, breaking = append(areas, area), breaking || breaks
		}
	}
	note(old.Name != next.Name || old.Code != next.Code, false, CatalogAreaName)
	note(old.CategoryID != next.CategoryID, false, CatalogAreaCategory)
	note(old.ImageURL != next.ImageURL, false, CatalogAreaAppearance)
	note(old.FurnitureType != next.FurnitureType || old.PanelThicknessDim != next.PanelThicknessDim, true, CatalogAreaFurnitureType)
	presetLost := slices.ContainsFunc(old.Presets, func(preset CatalogPublicationMeasures) bool {
		return !slices.ContainsFunc(next.Presets, func(other CatalogPublicationMeasures) bool {
			return other.WidthMm == preset.WidthMm && other.HeightMm == preset.HeightMm && other.DepthMm == preset.DepthMm
		})
	})
	note(old.WidthMm != next.WidthMm || old.HeightMm != next.HeightMm || old.DepthMm != next.DepthMm || !slices.Equal(old.Presets, next.Presets),
		presetLost, CatalogAreaMeasures)
	note(old.BaseMode != next.BaseMode || !equalPointer(old.BaseClearanceMm, next.BaseClearanceMm), old.BaseMode != next.BaseMode, CatalogAreaBase)
	note(!equalJSON(old.Parameters, next.Parameters), parametersBreak(old.Parameters, next.Parameters), CatalogAreaParameters)
	note(!equalJSON(old.Choices, next.Choices), choicesBreak(old.Choices, next.Choices), CatalogAreaChoices)
	return areas, breaking
}

// parametersBreak reports whether a value valid before may be refused now, or
// a new one has to be given.
func parametersBreak(old, next []CatalogPublicationParameter) bool {
	before := map[string]CatalogPublicationParameter{}
	for _, parameter := range old {
		before[parameter.Name] = parameter
	}
	for _, now := range next {
		was, existed := before[now.Name]
		delete(before, now.Name)
		if now.Required && now.DefaultValue == nil && (!existed || !was.Required || was.DefaultValue != nil) {
			return true
		}
		if !existed {
			continue
		}
		narrower := func(was, now *float64, tighter func(a, b float64) bool) bool {
			return now != nil && (was == nil || tighter(*now, *was))
		}
		if was.Type != now.Type || was.Unit != now.Unit || (now.Integer && !was.Integer) ||
			narrower(was.Min, now.Min, func(a, b float64) bool { return a > b }) ||
			narrower(was.Max, now.Max, func(a, b float64) bool { return a < b }) ||
			(now.Step != nil && !equalPointer(was.Step, now.Step)) ||
			(now.MaxLength != nil && (was.MaxLength == nil || *now.MaxLength < *was.MaxLength)) ||
			missesAny(was.Options, now.Options) {
			return true
		}
	}
	return len(before) > 0
}

// choicesBreak reports whether a choice made before may be refused now, or a
// new one has to be made.
func choicesBreak(old, next []CatalogPublicationChoice) bool {
	before := map[string]CatalogPublicationChoice{}
	for _, choice := range old {
		before[choice.Kind+":"+choice.Role] = choice
	}
	for _, now := range next {
		key := now.Kind + ":" + now.Role
		was, existed := before[key]
		delete(before, key)
		if (now.Required && !was.Required) || (existed && missesAny(was.OptionIDs, now.OptionIDs)) {
			return true
		}
	}
	return len(before) > 0
}

func missesAny(old, next []string) bool {
	return slices.ContainsFunc(old, func(value string) bool { return !slices.Contains(next, value) })
}

func equalPointer[T comparable](a, b *T) bool {
	return a == b || (a != nil && b != nil && *a == *b)
}

// equalJSON compares through the stored form: a number that came back from the
// database equals the one that was never saved.
func equalJSON(a, b any) bool {
	left, errLeft := json.Marshal(a)
	right, errRight := json.Marshal(b)
	return errLeft == nil && errRight == nil && string(left) == string(right)
}

// Page returns the products after one of them and only the options and
// categories they use.
func (c CatalogPublicationContent) Page(afterProductID string, limit int) (CatalogPublicationContent, bool, bool) {
	start := 0
	if afterProductID != "" {
		index := slices.IndexFunc(c.Items, func(item CatalogPublicationItem) bool { return item.Product.ProductID == afterProductID })
		if index < 0 {
			return CatalogPublicationContent{}, false, false
		}
		start = index + 1
	}
	end := min(start+limit, len(c.Items))
	page := CatalogPublicationContent{Items: c.Items[start:end],
		Manifest: CatalogPublicationManifest{SchemaVersion: c.Manifest.SchemaVersion, Categories: []CatalogPublicationCategory{}, Options: []CatalogPublicationOption{}}}
	options, categories := map[string]bool{}, map[string]bool{}
	for _, item := range page.Items {
		categories[item.Product.CategoryID] = true
		for _, choice := range item.Product.Choices {
			for _, id := range choice.OptionIDs {
				options[id] = true
			}
		}
	}
	for _, option := range c.Manifest.Options {
		if options[option.ID] {
			page.Manifest.Options = append(page.Manifest.Options, option)
		}
	}
	for _, category := range CatalogPublicationCategoryPath(c.Manifest.Categories, categories) {
		page.Manifest.Categories = append(page.Manifest.Categories, category)
	}
	return page, end < len(c.Items), true
}

// CatalogPublicationCategoryPath keeps the used categories and the ones that
// contain them, in the given order.
func CatalogPublicationCategoryPath(all []CatalogPublicationCategory, used map[string]bool) []CatalogPublicationCategory {
	parents := map[string]string{}
	for _, category := range all {
		parents[category.ID] = category.ParentID
	}
	keep := map[string]bool{}
	for id := range used {
		for id != "" && !keep[id] {
			keep[id] = true
			id = parents[id]
		}
	}
	out := []CatalogPublicationCategory{}
	for _, category := range all {
		if keep[category.ID] {
			out = append(out, category)
		}
	}
	return out
}
