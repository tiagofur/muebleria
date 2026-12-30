package domain

import (
	"errors"
	"fmt"
	"math"
	"sort"
	"strings"
	"time"
)

// #393 / DT-9: QuoteRevision ↔ DesignRevision reconciliation by FurnitureInstance
// (ADR-0003, digital-thread §§15–16, 25, 26, 28, 30–31).
//
// Reconciliation is a pure comparison operation between an exact QuoteRevision
// and an exact DesignRevision. It DETECTS differences and NEVER mutates either side.
// Join key is strictly FurnitureInstance.id (physical unit identity).

type ReconciliationStatus string

const (
	ReconciliationStatusSynced           ReconciliationStatus = "synced"
	ReconciliationStatusQuotedNotModeled ReconciliationStatus = "quoted_not_modeled"
	ReconciliationStatusModeledNotQuoted ReconciliationStatus = "modeled_not_quoted"
	ReconciliationStatusModified         ReconciliationStatus = "modified"
	ReconciliationStatusRemoved          ReconciliationStatus = "removed"
	ReconciliationStatusConflict         ReconciliationStatus = "conflict"
)

func IsValidReconciliationStatus(status ReconciliationStatus) bool {
	switch status {
	case ReconciliationStatusSynced,
		ReconciliationStatusQuotedNotModeled,
		ReconciliationStatusModeledNotQuoted,
		ReconciliationStatusModified,
		ReconciliationStatusRemoved,
		ReconciliationStatusConflict:
		return true
	default:
		return false
	}
}

var (
	ErrCrossProjectReconciliation = errors.New("cross-project reconciliation rejected")
	ErrInvalidRevisionID          = errors.New("invalid revision ID")
	ErrMissingProjectID           = errors.New("missing project ID")
	ErrQuoteRevisionNotFound      = errors.New("quote revision not found")
	ErrQuoteRevisionConflict      = errors.New("quote revision conflict: base revision is stale or concurrent modification detected")
	// ErrQuoteRevisionInvalidTransition: the exact revision cannot move to the
	// requested lifecycle state from its current one (#571). Distinct from
	// ErrQuoteRevisionConflict (stale base / concurrent modification).
	ErrQuoteRevisionInvalidTransition = errors.New("quote revision invalid transition")
	// ErrQuoteRevisionExpired (#1648): accepting a published quote past its
	// valid_until requires an explicit acknowledgement (warn, never block).
	ErrQuoteRevisionExpired = errors.New("quote revision expired")
	// ErrPriceRefreshNoChange (#1662): the current catalog yields the same
	// total — a price-only requote would be an empty revision.
	ErrPriceRefreshNoChange = errors.New("price refresh: total unchanged")
	// ErrPriceRefreshConfigurationChanged (#1662): the frozen opening section
	// would change shape under the current project grip — a configuration
	// change that belongs to the design requote, not a price refresh.
	ErrPriceRefreshConfigurationChanged = errors.New("price refresh: opening configuration changed")
	ErrInvalidRevisionSnapshot          = errors.New("invalid revision snapshot: corrupt or malformed payload")
	// ErrQuoteUnitUnfreezable (#1312): a specific draft unit cannot get its
	// commercial pricing context frozen — a distinct cause from a corrupt
	// snapshot payload, so the API surfaces the wrapped unit-level detail
	// instead of the generic «corrupt or malformed payload» message.
	ErrQuoteUnitUnfreezable = errors.New("no se pudo congelar el contexto comercial de una unidad del borrador")
)

// QuoteRevision represents an immutable commercial revision snapshot entity.
type QuoteRevision struct {
	ID             string `json:"id"`
	OrganizationID string `json:"organization_id"`
	ProjectID      string `json:"project_id"`
	RevisionNumber int    `json:"revision_number"`
	Status         string `json:"status"`
	SourceType     string `json:"source_type"`
	Notes          string `json:"notes,omitempty"`
	CreatedBy      string `json:"created_by,omitempty"`
	// Requote provenance (#394 / DT-10): a revision born from the explicit
	// re-quote workflow records the exact source quote revision and the exact
	// DesignRevision whose commercial state it incorporates. Empty for
	// revisions with other origins.
	BaseQuoteRevisionID    string `json:"baseQuoteRevisionId,omitempty"`
	SourceDesignRevisionID string `json:"sourceDesignRevisionId,omitempty"`
	// #642 / QUOTE-AUTH: real lifecycle event timestamps, set exactly once by
	// the draft → published and published → accepted transitions. They are
	// never derived from created_at/updated_at. NULL on legacy rows whose
	// event was never recorded (honest absence, not fabricated dates).
	PublishedAt *time.Time `json:"publishedAt,omitempty"`
	AcceptedAt  *time.Time `json:"acceptedAt,omitempty"`
	// ValidUntil (#1648) is the YYYY-MM-DD date the published quote holds
	// until: frozen at the draft → published transition from the factory
	// default. nil on drafts and on revisions published before #1648.
	ValidUntil *string `json:"validUntil,omitempty"`
	// CommercialSnapshot is returned by every exact revision command/read. It
	// is nil only for legacy revisions that predate canonical capture.
	CommercialSnapshot *QuoteCommercialSnapshot `json:"commercialSnapshot,omitempty"`
}

// QuoteRevisionItem is the immutable commercial snapshot of ONE physical
// furniture unit inside an exact QuoteRevision (#393 / DT-9). Join key is
// strictly FurnitureInstance.id.
type QuoteRevisionItem struct {
	FurnitureInstanceID   string
	FurnitureDefinitionID string
	DefinitionVersion     *int
	Parameters            map[string]any
	MaterialChoices       map[string]string
	LifecycleStatus       string
}

// QuoteRevisionDetail is the #500 / WEB-DT-1 read model: the immutable
// revision header plus its per-unit items, so commercial presence derives
// from the exact selected revision instead of the live mutable quote.
// #642: CommercialSnapshot is the frozen commercial authority; NULL means the
// revision never froze one (legacy) and consumers must fail closed — never
// recalculate from mutable state.
// #642/3: CommercialAmountsWithheld marks a read-time org policy redaction —
// a caller whose organization reaches the project only as manufacturing
// organization is not authorized for the frozen retail amounts (mirrors the
// commercial-summaries saleTotal rule). The stored snapshot is intact; the
// served copy carries zeroed retail amounts plus this flag so clients render
// honest absence instead of a misleading 0.
type QuoteRevisionDetail struct {
	QuoteRevision
	CreatedAt                 time.Time
	Items                     []QuoteRevisionItem
	CommercialAmountsWithheld bool `json:"commercialAmountsWithheld,omitempty"`
	// Catalog (#454) is the version of the factory's catalog the quote of a
	// store was made with. nil when it was made without one.
	Catalog *QuoteCatalog `json:"catalog,omitempty"`
	// Prices (#455) is what each unit costs the store and what it charges. It is
	// private to the store and each role gets its part, so it is never encoded
	// as it is.
	Prices *QuotePrices `json:"-"`
}

// StructuredDifference captures a specific property difference between quote and design.
type StructuredDifference struct {
	Path        string `json:"path"`
	QuoteValue  any    `json:"quoteValue,omitempty"`
	DesignValue any    `json:"designValue,omitempty"`
}

// ReconciliationItem is the unit-level comparison result for one FurnitureInstance.
type ReconciliationItem struct {
	FurnitureInstanceID string                 `json:"furnitureInstanceId"`
	Status              ReconciliationStatus   `json:"status"`
	Differences         []StructuredDifference `json:"differences"`
	Notes               string                 `json:"notes,omitempty"`
}

// ReconciliationSummary aggregates counts strictly derived from the items list.
type ReconciliationSummary struct {
	Total            int `json:"total"`
	Synced           int `json:"synced"`
	QuotedNotModeled int `json:"quotedNotModeled"`
	ModeledNotQuoted int `json:"modeledNotQuoted"`
	Modified         int `json:"modified"`
	Removed          int `json:"removed"`
	Conflict         int `json:"conflict"`
}

// ReconciliationResult is the full deterministic comparison result.
type ReconciliationResult struct {
	ProjectID        string                `json:"projectId"`
	QuoteRevisionID  string                `json:"quoteRevisionId"`
	DesignRevisionID string                `json:"designRevisionId"`
	Summary          ReconciliationSummary `json:"summary"`
	Items            []ReconciliationItem  `json:"items"`
}

// CommercialItemSnapshot is the historical commercial representation of one physical unit in a QuoteRevision.
type CommercialItemSnapshot struct {
	FurnitureInstanceID   string            `json:"furnitureInstanceId"`
	FurnitureDefinitionID string            `json:"furnitureDefinitionId,omitempty"`
	DefinitionVersion     *int              `json:"definitionVersion,omitempty"`
	Parameters            map[string]any    `json:"parameters,omitempty"`
	MaterialChoices       map[string]string `json:"materialChoices,omitempty"`
	OptionFinishes        map[string]string `json:"optionFinishes,omitempty"`
	LifecycleStatus       string            `json:"lifecycleStatus,omitempty"`
	// InnerEdits (#1863): the edits inside the unit the quote priced.
	// InnerEffect is what they change of what was sold (nil = unresolved).
	InnerEdits  *DesignInnerEdits       `json:"innerEdits,omitempty"`
	InnerEffect *DesignInnerEditsEffect `json:"-"`

	// Spatial evidence is OPTIONAL and is never persisted in
	// quote_revision_items (#394 / digital-thread §20: a QuoteRevision stores
	// only commercially relevant state). It exists so a snapshot consumer that
	// legitimately knows the placement the quote was made against (e.g. a
	// future ChangeOrder provenance) can have pure spatial moves classified
	// as spatial-only. Reconcile only compares spatial data when BOTH sides
	// carry explicit evidence; absence is never a difference (#393 §42).
	Transform *Transform3D `json:"transform,omitempty"`
	RoomID    string       `json:"roomId,omitempty"`
}

// QuoteRevisionSnapshot is the exact commercial revision input.
type QuoteRevisionSnapshot struct {
	ProjectID          string                   `json:"projectId"`
	QuoteRevisionID    string                   `json:"quoteRevisionId"`
	Items              []CommercialItemSnapshot `json:"items"`
	CommercialSnapshot *QuoteCommercialSnapshot `json:"commercialSnapshot,omitempty"`
}

// DesignRevisionSnapshot is the exact design revision input.
type DesignRevisionSnapshot struct {
	ProjectID        string               `json:"projectId"`
	DesignRevisionID string               `json:"designRevisionId"`
	Items            []DesignRevisionItem `json:"items"`
	// InnerEffects (#1863) keys the resolved effect of each unit's inner
	// edits; a missing entry means it could not be resolved.
	InnerEffects map[string]*DesignInnerEditsEffect `json:"-"`
	// OpeningDifferences (#1968) keys the units whose gola is not the one the
	// quote charged. The grip belongs to the project, not to either snapshot.
	OpeningDifferences map[string]StructuredDifference `json:"-"`
}

// Reconcile performs a pure, deterministic comparison between an exact QuoteRevision
// and an exact DesignRevision.
func Reconcile(quote QuoteRevisionSnapshot, design DesignRevisionSnapshot) (*ReconciliationResult, error) {
	if quote.ProjectID == "" || design.ProjectID == "" {
		return nil, ErrMissingProjectID
	}
	if quote.QuoteRevisionID == "" || design.DesignRevisionID == "" {
		return nil, ErrInvalidRevisionID
	}
	if quote.ProjectID != design.ProjectID {
		return nil, ErrCrossProjectReconciliation
	}

	quoteItemsByID := make(map[string]CommercialItemSnapshot)
	duplicateQuoteIDs := make(map[string]bool)
	malformedQuoteIDs := make(map[string]bool)

	for _, item := range quote.Items {
		trimmedID := strings.TrimSpace(item.FurnitureInstanceID)
		if trimmedID == "" {
			malformedQuoteIDs[item.FurnitureInstanceID] = true
			continue
		}
		if _, exists := quoteItemsByID[trimmedID]; exists {
			duplicateQuoteIDs[trimmedID] = true
		} else {
			quoteItemsByID[trimmedID] = item
		}
	}

	designItemsByID := make(map[string]DesignRevisionItem)
	duplicateDesignIDs := make(map[string]bool)
	malformedDesignIDs := make(map[string]bool)

	for _, item := range design.Items {
		trimmedID := strings.TrimSpace(item.FurnitureInstanceID)
		if trimmedID == "" {
			malformedDesignIDs[item.FurnitureInstanceID] = true
			continue
		}
		if _, exists := designItemsByID[trimmedID]; exists {
			duplicateDesignIDs[trimmedID] = true
		} else {
			designItemsByID[trimmedID] = item
		}
	}

	// Union of all unique furniture instance IDs
	allIDsMap := make(map[string]bool)
	for id := range quoteItemsByID {
		allIDsMap[id] = true
	}
	for id := range designItemsByID {
		allIDsMap[id] = true
	}
	for id := range duplicateQuoteIDs {
		allIDsMap[id] = true
	}
	for id := range duplicateDesignIDs {
		allIDsMap[id] = true
	}

	allIDs := make([]string, 0, len(allIDsMap))
	for id := range allIDsMap {
		allIDs = append(allIDs, id)
	}
	// Deterministic ordering by furnitureInstanceId
	sort.Strings(allIDs)

	items := make([]ReconciliationItem, 0, len(allIDs))
	summary := ReconciliationSummary{}

	// Handle malformed IDs if any
	for id := range malformedQuoteIDs {
		item := ReconciliationItem{
			FurnitureInstanceID: id,
			Status:              ReconciliationStatusConflict,
			Differences:         []StructuredDifference{},
			Notes:               "malformed furniture instance identity in quote revision snapshot",
		}
		items = append(items, item)
		summary.Conflict++
		summary.Total++
	}
	for id := range malformedDesignIDs {
		item := ReconciliationItem{
			FurnitureInstanceID: id,
			Status:              ReconciliationStatusConflict,
			Differences:         []StructuredDifference{},
			Notes:               "malformed furniture instance identity in design revision snapshot",
		}
		items = append(items, item)
		summary.Conflict++
		summary.Total++
	}

	for _, id := range allIDs {
		// Conflict check: duplicate identity in either snapshot
		if duplicateQuoteIDs[id] || duplicateDesignIDs[id] {
			var reasons []string
			if duplicateQuoteIDs[id] {
				reasons = append(reasons, "duplicate identity in quote revision snapshot")
			}
			if duplicateDesignIDs[id] {
				reasons = append(reasons, "duplicate identity in design revision snapshot")
			}
			recItem := ReconciliationItem{
				FurnitureInstanceID: id,
				Status:              ReconciliationStatusConflict,
				Differences:         []StructuredDifference{},
				Notes:               strings.Join(reasons, "; "),
			}
			items = append(items, recItem)
			summary.Conflict++
			summary.Total++
			continue
		}

		qItem, inQuote := quoteItemsByID[id]
		dItem, inDesign := designItemsByID[id]

		if inQuote && !inDesign {
			// Quoted but not modeled, unless lifecycle status indicates terminal removal
			if qItem.LifecycleStatus == "removed" || qItem.LifecycleStatus == "cancelled" {
				recItem := ReconciliationItem{
					FurnitureInstanceID: id,
					Status:              ReconciliationStatusRemoved,
					Differences:         []StructuredDifference{},
					Notes:               fmt.Sprintf("instance lifecycle is %s", qItem.LifecycleStatus),
				}
				items = append(items, recItem)
				summary.Removed++
				summary.Total++
			} else {
				recItem := ReconciliationItem{
					FurnitureInstanceID: id,
					Status:              ReconciliationStatusQuotedNotModeled,
					Differences:         []StructuredDifference{},
				}
				items = append(items, recItem)
				summary.QuotedNotModeled++
				summary.Total++
			}
			continue
		}

		if !inQuote && inDesign {
			// Modeled in design but not in quote (design-first)
			recItem := ReconciliationItem{
				FurnitureInstanceID: id,
				Status:              ReconciliationStatusModeledNotQuoted,
				Differences:         []StructuredDifference{},
			}
			items = append(items, recItem)
			summary.ModeledNotQuoted++
			summary.Total++
			continue
		}

		// Present in both: check differences
		if qItem.LifecycleStatus == "removed" || qItem.LifecycleStatus == "cancelled" {
			recItem := ReconciliationItem{
				FurnitureInstanceID: id,
				Status:              ReconciliationStatusRemoved,
				Differences:         []StructuredDifference{},
				Notes:               fmt.Sprintf("instance lifecycle is %s", qItem.LifecycleStatus),
			}
			items = append(items, recItem)
			summary.Removed++
			summary.Total++
			continue
		}

		diffs := compareItems(qItem, dItem)
		diffs = append(diffs, compareInnerEdits(qItem, dItem, design.InnerEffects[id])...)
		if opening, ok := design.OpeningDifferences[id]; ok {
			diffs = append(diffs, opening)
		}
		if len(diffs) > 0 {
			recItem := ReconciliationItem{
				FurnitureInstanceID: id,
				Status:              ReconciliationStatusModified,
				Differences:         diffs,
			}
			items = append(items, recItem)
			summary.Modified++
		} else {
			recItem := ReconciliationItem{
				FurnitureInstanceID: id,
				Status:              ReconciliationStatusSynced,
				Differences:         []StructuredDifference{},
			}
			items = append(items, recItem)
			summary.Synced++
		}
		summary.Total++
	}

	// Deterministic ordering of items
	sort.Slice(items, func(i, j int) bool {
		return items[i].FurnitureInstanceID < items[j].FurnitureInstanceID
	})

	return &ReconciliationResult{
		ProjectID:        quote.ProjectID,
		QuoteRevisionID:  quote.QuoteRevisionID,
		DesignRevisionID: design.DesignRevisionID,
		Summary:          summary,
		Items:            items,
	}, nil
}

func compareItems(quote CommercialItemSnapshot, design DesignRevisionItem) []StructuredDifference {
	var diffs []StructuredDifference

	// 1. Definition comparison (if specified in both)
	qDef := strings.TrimSpace(quote.FurnitureDefinitionID)
	dDef := strings.TrimSpace(design.FurnitureDefinitionID)
	if qDef != "" && dDef != "" && qDef != dDef {
		diffs = append(diffs, StructuredDifference{
			Path:        "furnitureDefinitionId",
			QuoteValue:  qDef,
			DesignValue: dDef,
		})
	}

	// 1b. Definition version comparison (if specified in both)
	if quote.DefinitionVersion != nil && design.DefinitionVersion != nil && *quote.DefinitionVersion != *design.DefinitionVersion {
		diffs = append(diffs, StructuredDifference{
			Path:        "definitionVersion",
			QuoteValue:  *quote.DefinitionVersion,
			DesignValue: *design.DefinitionVersion,
		})
	}

	// 2. Parameters comparison
	paramDiffs := compareParameters(quote.Parameters, design.Parameters)
	diffs = append(diffs, paramDiffs...)

	// 3. Material choices comparison
	matDiffs := compareMaterialChoices(quote.MaterialChoices, design.MaterialChoices)
	diffs = append(diffs, matDiffs...)

	// 3b. Finish per option group (#1834 M8): a finish is sold and fabricated,
	// so changing it is a commercial + manufacturing difference.
	diffs = append(diffs, compareKeyedChoices("optionFinishes", quote.OptionFinishes, design.OptionFinishes)...)

	// 4. Spatial comparison — evidence-gated (#394 / DT-10).
	// Digital-thread §15 and #393 requirement §42: spatial data is compared
	// ONLY when BOTH sides carry explicit evidence. A quote snapshot without
	// transform/room never produces a difference — absence of spatial
	// evidence is not a modification, and spatial presence is never promoted
	// to commercial truth. When both sides carry it, a pure move/rotation
	// surfaces as transform/room differences that classify as spatial-only.
	diffs = append(diffs, compareSpatialEvidence(quote, design)...)

	// Technical locators (e.g. SketchUp persistent_id) are excluded (rule §37).

	// Sort differences deterministically by path
	sort.Slice(diffs, func(i, j int) bool {
		return diffs[i].Path < diffs[j].Path
	})

	return diffs
}

// compareSpatialEvidence compares placement data only when both snapshots
// carry explicit spatial evidence. One-sided evidence is a no-op.
func compareSpatialEvidence(quote CommercialItemSnapshot, design DesignRevisionItem) []StructuredDifference {
	var diffs []StructuredDifference
	if quote.Transform != nil && design.Transform != nil {
		if !vectorsEqual(quote.Transform.TranslationMm, design.Transform.TranslationMm) {
			diffs = append(diffs, StructuredDifference{
				Path:        "transform.translationMm",
				QuoteValue:  normalizeVector(quote.Transform.TranslationMm),
				DesignValue: normalizeVector(design.Transform.TranslationMm),
			})
		}
		if !vectorsEqual(quote.Transform.RotationDeg, design.Transform.RotationDeg) {
			diffs = append(diffs, StructuredDifference{
				Path:        "transform.rotationDeg",
				QuoteValue:  normalizeVector(quote.Transform.RotationDeg),
				DesignValue: normalizeVector(design.Transform.RotationDeg),
			})
		}
	}
	qRoom := strings.TrimSpace(quote.RoomID)
	dRoom := strings.TrimSpace(design.RoomID)
	if qRoom != "" && dRoom != "" && qRoom != dRoom {
		diffs = append(diffs, StructuredDifference{
			Path:        "room",
			QuoteValue:  qRoom,
			DesignValue: dRoom,
		})
	}
	return diffs
}

func vectorsEqual(a, b [3]float64) bool {
	for i := range a {
		if !valuesEqual(a[i], b[i]) {
			return false
		}
	}
	return true
}

func normalizeVector(v [3]float64) []float64 {
	out := make([]float64, len(v))
	for i, x := range v {
		out[i] = x
	}
	return out
}

func compareParameters(qParams, dParams map[string]any) []StructuredDifference {
	var diffs []StructuredDifference
	if qParams == nil && dParams == nil {
		return nil
	}

	// Collect all keys
	keysMap := make(map[string]bool)
	for k := range qParams {
		keysMap[k] = true
	}
	for k := range dParams {
		keysMap[k] = true
	}

	keys := make([]string, 0, len(keysMap))
	for k := range keysMap {
		keys = append(keys, k)
	}
	sort.Strings(keys)

	for _, k := range keys {
		qVal, qOk := qParams[k]
		dVal, dOk := dParams[k]

		if !qOk || !dOk {
			// If key only in one side, it is a difference
			diffs = append(diffs, StructuredDifference{
				Path:        fmt.Sprintf("parameters.%s", k),
				QuoteValue:  normalizeValue(qVal),
				DesignValue: normalizeValue(dVal),
			})
			continue
		}

		if !valuesEqual(qVal, dVal) {
			diffs = append(diffs, StructuredDifference{
				Path:        fmt.Sprintf("parameters.%s", k),
				QuoteValue:  normalizeValue(qVal),
				DesignValue: normalizeValue(dVal),
			})
		}
	}

	return diffs
}

func compareMaterialChoices(qMats, dMats map[string]string) []StructuredDifference {
	return compareKeyedChoices("materialChoices", qMats, dMats)
}

// compareKeyedChoices reports every key whose choice differs (or exists on
// one side only) as "<prefix>.<key>".
func compareKeyedChoices(prefix string, qMats, dMats map[string]string) []StructuredDifference {
	var diffs []StructuredDifference
	if qMats == nil && dMats == nil {
		return nil
	}

	slotsMap := make(map[string]bool)
	for s := range qMats {
		slotsMap[s] = true
	}
	for s := range dMats {
		slotsMap[s] = true
	}

	slots := make([]string, 0, len(slotsMap))
	for s := range slotsMap {
		slots = append(slots, s)
	}
	sort.Strings(slots)

	for _, s := range slots {
		qChoice, qOk := qMats[s]
		dChoice, dOk := dMats[s]

		if !qOk || !dOk || qChoice != dChoice {
			var qVal any
			if qOk {
				qVal = qChoice
			}
			var dVal any
			if dOk {
				dVal = dChoice
			}
			diffs = append(diffs, StructuredDifference{
				Path:        fmt.Sprintf("%s.%s", prefix, s),
				QuoteValue:  qVal,
				DesignValue: dVal,
			})
		}
	}

	return diffs
}

func valuesEqual(a, b any) bool {
	if a == nil && b == nil {
		return true
	}
	if a == nil || b == nil {
		return false
	}

	// Numerical normalization: compare numbers as float64 with epsilon
	aNum, aIsNum := toFloat64(a)
	bNum, bIsNum := toFloat64(b)
	if aIsNum && bIsNum {
		return math.Abs(aNum-bNum) < 1e-6
	}

	// String comparison
	aStr, aIsStr := a.(string)
	bStr, bIsStr := b.(string)
	if aIsStr && bIsStr {
		return aStr == bStr
	}

	// Bool comparison
	aBool, aIsBool := a.(bool)
	bBool, bIsBool := b.(bool)
	if aIsBool && bIsBool {
		return aBool == bBool
	}

	// Default string representations
	return fmt.Sprintf("%v", a) == fmt.Sprintf("%v", b)
}

func toFloat64(v any) (float64, bool) {
	switch n := v.(type) {
	case float64:
		return n, true
	case float32:
		return float64(n), true
	case int:
		return float64(n), true
	case int64:
		return float64(n), true
	case int32:
		return float64(n), true
	case int16:
		return float64(n), true
	case int8:
		return float64(n), true
	case uint:
		return float64(n), true
	case uint64:
		return float64(n), true
	case uint32:
		return float64(n), true
	case uint16:
		return float64(n), true
	case uint8:
		return float64(n), true
	default:
		return 0, false
	}
}

func normalizeValue(v any) any {
	if v == nil {
		return nil
	}
	if num, ok := toFloat64(v); ok {
		// If whole integer, return as int for cleaner JSON
		if num == math.Trunc(num) && !math.IsNaN(num) && !math.IsInf(num, 0) {
			return int64(num)
		}
		return num
	}
	return v
}
