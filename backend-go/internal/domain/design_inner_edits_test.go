package domain

import (
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"reflect"
	"testing"
)

func mm(value float64) *float64 { return &value }

func TestDesignInnerEditsValidate(t *testing.T) {
	moved := DesignInnerOccurrence{ComponentInstanceID: "shelf-1", PositionMm: &[3]*float64{nil, nil, mm(520)}}
	component := func(occurrences ...DesignInnerOccurrence) *DesignInnerEdits {
		return &DesignInnerEdits{Components: map[string][]DesignInnerOccurrence{"mod-shelf": occurrences}}
	}
	hardware := func(change DesignInnerHardwareChange) *DesignInnerEdits {
		return &DesignInnerEdits{Hardware: map[string]DesignInnerHardwareChange{"hp-1": change}}
	}
	tooMany := make([]DesignInnerOccurrence, maxDesignInnerEditEntries+1)
	for i := range tooMany {
		tooMany[i].ComponentInstanceID = fmt.Sprintf("shelf-%d", i)
	}
	valid := map[string]*DesignInnerEdits{
		"nil":               nil,
		"empty":             {},
		"moved":             component(moved),
		"definition slot":   component(DesignInnerOccurrence{ComponentInstanceID: "shelf-1"}),
		"every one removed": component(),
		"hardware offset":   hardware(DesignInnerHardwareChange{OffsetMm: &[2]float64{0, 37}}),
		"hardware swap":     hardware(DesignInnerHardwareChange{CatalogHardwareID: "hw-2"}),
	}
	for name, edits := range valid {
		if err := edits.Validate(); err != nil {
			t.Errorf("%s must be valid: %v", name, err)
		}
	}
	invalid := map[string]*DesignInnerEdits{
		"blank occurrence": component(DesignInnerOccurrence{ComponentInstanceID: " "}),
		"duplicate":        component(moved, moved),
		"not finite":       component(DesignInnerOccurrence{ComponentInstanceID: "s", PositionMm: &[3]*float64{mm(math.Inf(1)), nil, nil}}),
		"not a number":     component(DesignInnerOccurrence{ComponentInstanceID: "s", PositionMm: &[3]*float64{mm(math.NaN()), nil, nil}}),
		"out of range":     hardware(DesignInnerHardwareChange{OffsetMm: &[2]float64{0, maxDesignInnerEditMm + 1}}),
		"no change stated": hardware(DesignInnerHardwareChange{}),
		"too many":         component(tooMany...),
		"blank definition": {Components: map[string][]DesignInnerOccurrence{"": {}}},
	}
	for name, edits := range invalid {
		if err := edits.Validate(); !errors.Is(err, ErrInvalidDesignCommand) {
			t.Errorf("%s must be an invalid design command, got %v", name, err)
		}
	}
}

// An empty occurrence list means "all removed": it is an edit, and it must
// survive serialization.
func TestDesignInnerEditsEveryOccurrenceRemovedIsAnEdit(t *testing.T) {
	raw, err := json.Marshal(DesignInnerEdits{Components: map[string][]DesignInnerOccurrence{"mod-shelf": {}}})
	if err != nil {
		t.Fatal(err)
	}
	var back DesignInnerEdits
	if err := json.Unmarshal(raw, &back); err != nil {
		t.Fatal(err)
	}
	if occurrences, present := back.Components["mod-shelf"]; back.IsEmpty() || !present || occurrences == nil {
		t.Fatalf("removed occurrences were lost: %s -> %+v", raw, back)
	}
}

func TestManufacturingFingerprint_InnerEditsCountAndEmptyOnesDoNot(t *testing.T) {
	item := releaseTestItem("fi-1", map[string]any{"width": 600.0}, map[string]string{"body": "melamina-blanca"})
	fingerprint := func(edits *DesignInnerEdits) string {
		t.Helper()
		item.InnerEdits = edits
		value, err := ManufacturingFingerprint([]DesignRevisionItem{item})
		if err != nil {
			t.Fatal(err)
		}
		return value
	}
	plain := fingerprint(nil)
	if fingerprint(&DesignInnerEdits{}) != plain {
		t.Fatal("an empty set is the plain furniture")
	}
	moved := func(z float64) *DesignInnerEdits {
		return &DesignInnerEdits{Components: map[string][]DesignInnerOccurrence{"mod-shelf": {{ComponentInstanceID: "s1", PositionMm: &[3]*float64{nil, nil, mm(z)}}}}}
	}
	if at520 := fingerprint(moved(520)); at520 == plain || at520 == fingerprint(moved(521)) || at520 != fingerprint(moved(520)) {
		t.Fatal("every edited position is its own manufacturing state")
	}
}

func TestReconcile_InnerEditsFollowTheOwnerDecision(t *testing.T) {
	moved := &DesignInnerEdits{Components: map[string][]DesignInnerOccurrence{"mod-shelf": {{ComponentInstanceID: "s1", PositionMm: &[3]*float64{nil, nil, mm(520)}}}}}
	none := &DesignInnerEditsEffect{}
	cases := []struct {
		name         string
		sold         *DesignInnerEdits
		soldEffect   *DesignInnerEditsEffect
		design       *DesignInnerEdits
		designEffect *DesignInnerEditsEffect
		paths        []string
		requote      bool
	}{
		{"unedited", nil, nil, nil, nil, nil, false},
		{"same edits", moved, nil, moved.Clone(), nil, nil, false},
		{"only moved", nil, nil, moved, none, []string{"innerEdits.layout"}, false},
		{"part added", nil, nil, moved, &DesignInnerEditsEffect{Parts: map[string]int{"mod-shelf": 1}}, []string{"innerEdits.layout", "innerEdits.parts.mod-shelf"}, true},
		{"hardware swapped", nil, nil, moved, &DesignInnerEditsEffect{Hardware: map[string]string{"h1": "hw-2"}}, []string{"innerEdits.hardware.h1", "innerEdits.layout"}, true},
		{"sold edit undone", moved, &DesignInnerEditsEffect{Parts: map[string]int{"mod-shelf": 1}}, nil, nil, []string{"innerEdits.layout", "innerEdits.parts.mod-shelf"}, true},
		{"cannot be compared", nil, nil, moved, nil, []string{"innerEdits.layout", "innerEdits.unresolved"}, true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			item := releaseTestItem("fi-1", map[string]any{}, map[string]string{})
			quote := commercialItemFromDesign(item)
			quote.InnerEdits, quote.InnerEffect, item.InnerEdits = tc.sold, tc.soldEffect, tc.design
			effects := map[string]*DesignInnerEditsEffect{}
			if tc.designEffect != nil {
				effects["fi-1"] = tc.designEffect
			}
			result, err := Reconcile(QuoteRevisionSnapshot{ProjectID: "p", QuoteRevisionID: "q", Items: []CommercialItemSnapshot{quote}},
				DesignRevisionSnapshot{ProjectID: "p", DesignRevisionID: "d", Items: []DesignRevisionItem{item}, InnerEffects: effects})
			if err != nil {
				t.Fatal(err)
			}
			var paths []string
			for _, difference := range result.Items[0].Differences {
				paths = append(paths, difference.Path)
			}
			if !reflect.DeepEqual(paths, tc.paths) {
				t.Fatalf("paths=%v want=%v", paths, tc.paths)
			}
			classification, err := ClassifyReconciliation(result)
			if err != nil {
				t.Fatal(err)
			}
			if classification.Summary.RequiresRequote != tc.requote {
				t.Fatalf("requote=%v want=%v", classification.Summary.RequiresRequote, tc.requote)
			}
		})
	}
}
