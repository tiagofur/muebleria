package domain

import "sort"

// Contrato (#1863): agregar/quitar una pieza o cambiar un herraje es diferencia
// con lo vendido; sólo mover es un cambio de fabricación. Decisión del dueño.

// compareInnerEdits compares what was edited inside one unit when it was
// quoted with what the design carries now. An effect that could not be
// resolved is reported as such and classified as commercial (fail closed).
func compareInnerEdits(quote CommercialItemSnapshot, design DesignRevisionItem, designEffect *DesignInnerEditsEffect) []StructuredDifference {
	if quote.InnerEdits.Equal(design.InnerEdits) {
		return nil
	}
	sold, designed := quote.InnerEffect, designEffect
	if quote.InnerEdits.IsEmpty() {
		sold = &DesignInnerEditsEffect{}
	}
	if design.InnerEdits.IsEmpty() {
		designed = &DesignInnerEditsEffect{}
	}
	// Always present: the arrangement changed even when nothing sold did.
	diffs := []StructuredDifference{{Path: diffPathInnerLayout, QuoteValue: innerLayoutLabel(quote.InnerEdits), DesignValue: innerLayoutLabel(design.InnerEdits)}}
	if sold == nil || designed == nil {
		return append(diffs, StructuredDifference{Path: diffPathInnerUnknown, QuoteValue: sold != nil, DesignValue: designed != nil})
	}
	for _, id := range unionKeys(sold.Parts, designed.Parts) {
		if sold.Parts[id] != designed.Parts[id] {
			diffs = append(diffs, StructuredDifference{Path: diffPathInnerParts + id, QuoteValue: sold.Parts[id], DesignValue: designed.Parts[id]})
		}
	}
	for _, id := range unionKeys(sold.Hardware, designed.Hardware) {
		if sold.Hardware[id] != designed.Hardware[id] {
			diffs = append(diffs, StructuredDifference{Path: diffPathInnerHardware + id, QuoteValue: optionalText(sold.Hardware[id]), DesignValue: optionalText(designed.Hardware[id])})
		}
	}
	sort.Slice(diffs, func(i, j int) bool { return diffs[i].Path < diffs[j].Path })
	return diffs
}

func innerLayoutLabel(edits *DesignInnerEdits) string {
	if edits.IsEmpty() {
		return "original"
	}
	return "editada"
}

func unionKeys[V any](a, b map[string]V) []string {
	keys := make([]string, 0, len(a)+len(b))
	for key := range a {
		keys = append(keys, key)
	}
	for key := range b {
		if _, both := a[key]; !both {
			keys = append(keys, key)
		}
	}
	sort.Strings(keys)
	return keys
}

// optionalText keeps "the definition's own hardware" as an absent value.
func optionalText(value string) any {
	if value == "" {
		return nil
	}
	return value
}
