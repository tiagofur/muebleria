package domain

import (
	"encoding/json"
	"errors"
	"fmt"
	"math"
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

func TestRunManufacturingPreflight_InnerEditsBlockUntilTheyAreManufactured(t *testing.T) {
	item := releaseTestItem("fi-1", map[string]any{"width": 600.0}, map[string]string{"body": "melamina-blanca"})
	materials := map[string]bool{"melamina-blanca": true}
	if result := RunManufacturingPreflight("rev-1", []DesignRevisionItem{item}, approvalTestDefinitions(), materials); result.Status != ManufacturingPreflightReady {
		t.Fatalf("baseline must be ready: %+v", result.Issues)
	}
	item.InnerEdits = &DesignInnerEdits{Components: map[string][]DesignInnerOccurrence{"mod-shelf": {}}}
	result := RunManufacturingPreflight("rev-1", []DesignRevisionItem{item}, approvalTestDefinitions(), materials)
	if result.Status != ManufacturingPreflightBlocked || len(result.Issues) != 1 ||
		result.Issues[0].Code != PreflightIssueSnapshotResolution || result.Issues[0].FurnitureInstanceID != "fi-1" {
		t.Fatalf("inner edits must block the release naming the furniture: %+v", result)
	}
}
