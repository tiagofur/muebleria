package domain

import "testing"

// #1834 M8: a finish change on the design is a pending requote and changes
// the manufacturing fingerprint; items without finishes keep the v1 hash.

func TestReconcile_OptionFinishChangeRequiresRequote(t *testing.T) {
	quote := QuoteRevisionSnapshot{
		ProjectID:       "10000000-0000-0000-0000-000000000001",
		QuoteRevisionID: "20000000-0000-0000-0000-000000000001",
		Items: []CommercialItemSnapshot{{
			FurnitureInstanceID:   "FI-001",
			FurnitureDefinitionID: "MOD-BASE-600",
			MaterialChoices:       map[string]string{"handle": "hw-bar"},
			OptionFinishes:        map[string]string{"handle": "matte_black"},
		}},
	}
	design := DesignRevisionSnapshot{
		ProjectID:        quote.ProjectID,
		DesignRevisionID: "30000000-0000-0000-0000-000000000001",
		Items: []DesignRevisionItem{{
			FurnitureInstanceID:   "FI-001",
			FurnitureDefinitionID: "MOD-BASE-600",
			MaterialChoices:       map[string]string{"handle": "hw-bar"},
			OptionFinishes:        map[string]string{"handle": "brushed_steel"},
		}},
	}
	recon, err := Reconcile(quote, design)
	if err != nil {
		t.Fatal(err)
	}
	item := recon.Items[0]
	if item.Status != ReconciliationStatusModified || len(item.Differences) != 1 {
		t.Fatalf("a finish change must be a modification, got %s %+v", item.Status, item.Differences)
	}
	diff := item.Differences[0]
	if diff.Path != "optionFinishes.handle" || diff.QuoteValue != "matte_black" || diff.DesignValue != "brushed_steel" {
		t.Fatalf("unexpected finish difference: %+v", diff)
	}
	impact := ClassifyDifferencePath(diff.Path)
	if !impact.Commercial || !impact.Manufacturing || impact.Spatial {
		t.Fatalf("a finish is sold and fabricated, got %+v", impact)
	}
	classified, err := ClassifyReconciliation(recon)
	if err != nil {
		t.Fatal(err)
	}
	if !classified.Summary.RequiresRequote {
		t.Fatal("a finish change must mark the project as pending requote")
	}

	// Same finish on both sides: synced.
	design.Items[0].OptionFinishes = map[string]string{"handle": "matte_black"}
	recon, err = Reconcile(quote, design)
	if err != nil {
		t.Fatal(err)
	}
	if recon.Items[0].Status != ReconciliationStatusSynced {
		t.Fatalf("equal finishes must reconcile as synced, got %s", recon.Items[0].Status)
	}
}

func TestManufacturingFingerprint_OptionFinishes(t *testing.T) {
	base := releaseTestItem("fi-1", map[string]any{"width": 600.0}, map[string]string{"handle": "hw-bar"})
	plain, err := ManufacturingFingerprint([]DesignRevisionItem{base})
	if err != nil {
		t.Fatal(err)
	}
	// An item without finishes hashes exactly like before #1834 (the v1
	// body had no optionFinishes key), so pinned releases do not go stale.
	empty := base
	empty.OptionFinishes = map[string]string{}
	if got, _ := ManufacturingFingerprint([]DesignRevisionItem{empty}); got != plain {
		t.Fatalf("an empty finish map must not change the fingerprint: %s vs %s", got, plain)
	}
	black := base
	black.OptionFinishes = map[string]string{"handle": "matte_black"}
	steel := base
	steel.OptionFinishes = map[string]string{"handle": "brushed_steel"}
	fb, _ := ManufacturingFingerprint([]DesignRevisionItem{black})
	fs, _ := ManufacturingFingerprint([]DesignRevisionItem{steel})
	if fb == plain || fb == fs {
		t.Fatalf("a finish change must change the fingerprint: plain=%s black=%s steel=%s", plain, fb, fs)
	}
}
