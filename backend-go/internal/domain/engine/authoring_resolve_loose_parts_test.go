package engine

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/tiagofur/muebles-backend/internal/domain"
)

// A furniture made of loose board parts has no library component behind each
// board. The snapshot omits the reference: the clients reject a blank one, and
// that kept the furniture out of SketchUp.
func TestAuthoringResolveLooseBoardPartsOmitTheCatalogReference(t *testing.T) {
	module := domain.Module{
		ID: "loose", Code: "CAJ", Name: "Cajonera", WidthMm: 600, HeightMm: 720, DepthMm: 560,
		BoardParts: []domain.BoardPart{{ID: "side", Description: "Costado", Quantity: 1, LengthMm: 720, WidthMm: 560, OptionRole: "INTERIOR",
			Edges: []domain.EdgeAssignment{{Side: "L1"}, {Side: "L2"}, {Side: "W1"}, {Side: "W2"}}}},
	}
	result, err := ResolveAuthoringLayout(AuthoringResolveInput{Module: module, Catalog: domain.Catalog{}})
	if err != nil {
		t.Fatalf("resolve: %v", err)
	}
	if len(result.Normalized.Components) != 1 {
		t.Fatalf("components = %+v, want the loose board", result.Normalized.Components)
	}
	raw, err := json.Marshal(result.Normalized.Components)
	if err != nil {
		t.Fatalf("marshal: %v", err)
	}
	if strings.Contains(string(raw), "catalogComponentId") {
		t.Fatalf("a loose board must not carry a catalog reference: %s", raw)
	}
}
