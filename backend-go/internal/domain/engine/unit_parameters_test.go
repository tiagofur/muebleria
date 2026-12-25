package engine

import (
	"errors"
	"math"
	"reflect"
	"strings"
	"testing"

	"github.com/tiagofur/muebles-backend/internal/domain"
)

// #1884 — a furniture is charged for exactly the pieces and hardware its
// parameters make the workshop cut and buy.

func countParameter(name, kind, target string, defaultValue any) domain.FurnitureParameterDefinition {
	definition := domain.FurnitureParameterDefinition{
		Name: name, Label: name, DefaultValue: defaultValue, Required: true, Category: domain.FurnitureParameterCategoryConfiguration,
		Type:    domain.FurnitureParameterTypeBoolean,
		Binding: &domain.FurnitureParameterBinding{Version: 1, Kind: kind},
	}
	if _, count := defaultValue.(float64); count {
		low, high := 0.0, 5.0
		definition.Type, definition.Unit, definition.Integer = domain.FurnitureParameterTypeNumber, domain.FurnitureParameterUnitCount, true
		definition.Min, definition.Max = &low, &high
	}
	if strings.HasPrefix(kind, "agregado") {
		definition.Binding.AgregadoID = target
	} else {
		definition.Binding.ComponentID = target
	}
	return definition
}

// parametricCabinet is the releasable cabinet plus a set mounted as agregado.
func parametricCabinet(t *testing.T, definitions ...domain.FurnitureParameterDefinition) (domain.DesignRevisionItem, domain.Catalog) {
	t.Helper()
	item, catalog := editedCabinet(t)
	delete(item.Parameters, "shelfCount")
	catalog.Components = append(append([]domain.Component(nil), catalog.Components...), domain.Component{
		ID: "comp-tray", Code: "TRAY", Name: "Charola", Placement: domain.PlacementInterno, GeometryKind: "rectangular_board",
		LengthMm: 500, WidthMm: 400, ThicknessMm: 18, OptionRoles: []string{"INTERIOR"}, Active: true,
	})
	catalog.Agregados = append(append([]domain.Agregado(nil), catalog.Agregados...), domain.Agregado{
		ID: "agr-tray", Code: "AGR-TRAY", Name: "Charola", Active: true,
		Components: []domain.ComponentInstance{{ComponentID: "comp-tray", Quantity: 1}},
	})
	catalog.Modules[0].Agregados = []domain.ModuleAgregadoInstance{{AgregadoID: "agr-tray", Quantity: 1}}
	catalog.Modules[0].ParameterDefinitions = definitions
	return item, catalog
}

func pricingLine(item domain.DesignRevisionItem) domain.ProjectItem {
	return domain.ProjectItem{
		ID: item.FurnitureInstanceID, ModuleID: item.FurnitureDefinitionID, Quantity: 1, OptionChoices: item.MaterialChoices,
		CustomDims: domain.CommercialDimsFromParameters(item.Parameters), DimsAuthoritative: true,
		Parameters: domain.TypedFurnitureParameters(item.Parameters), InnerEdits: item.InnerEdits,
	}
}

func lineSale(t *testing.T, line domain.ProjectItem, catalog domain.Catalog) float64 {
	t.Helper()
	breakdown, err := CalcProjectBreakdown(domain.Project{MarginFactor: 1, Items: []domain.ProjectItem{line}}, catalog)
	if err != nil {
		t.Fatalf("price: %v", err)
	}
	return breakdown.SalePrice
}

func TestUnitParameters_PriceIsTheReleasedComposition(t *testing.T) {
	for name, tc := range map[string]struct {
		definition domain.FurnitureParameterDefinition
		values     []any
	}{
		"componentQuantity":  {countParameter("p", domain.FurnitureParameterBindingComponentQuantity, "comp-shelf", 1.0), []any{0.0, 1.0, 3.0}},
		"componentCondition": {countParameter("p", domain.FurnitureParameterBindingComponentCondition, "comp-door", true), []any{true, false}},
		"agregadoQuantity":   {countParameter("p", domain.FurnitureParameterBindingAgregadoQuantity, "agr-tray", 1.0), []any{0.0, 1.0, 3.0}},
		"agregadoCondition":  {countParameter("p", domain.FurnitureParameterBindingAgregadoCondition, "agr-tray", true), []any{true, false}},
	} {
		t.Run(name, func(t *testing.T) {
			seen := map[int]bool{}
			for _, value := range tc.values {
				item, catalog := parametricCabinet(t, tc.definition)
				item.Parameters["p"] = value
				// The strict choices gate is about surplus roles, not pieces.
				released, err := resolveReleaseUnitOpt(item, catalog, nil, false, nil, nil)
				if err != nil {
					t.Fatalf("release %v: %v", value, err)
				}
				priced, err := resolveProjectItemBom(domain.Project{}, pricingLine(item), catalog.Modules[0], catalog, nil)
				if err != nil {
					t.Fatalf("price %v: %v", value, err)
				}
				if !reflect.DeepEqual(priced, released.BOM) {
					t.Fatalf("%v is charged unlike it is cut:\npriced   %+v\nreleased %+v", value, priced, released.BOM)
				}
				seen[len(priced.BoardParts)] = true
			}
			if len(seen) != len(tc.values) {
				t.Fatalf("each value must change the pieces: %v", seen)
			}
		})
	}
}

func TestUnitParameters_DefaultsKeepTheExactPrice(t *testing.T) {
	definition := countParameter("shelfCount", domain.FurnitureParameterBindingComponentQuantity, "comp-shelf", 1.0)
	item, plainCatalog := parametricCabinet(t)
	plain := lineSale(t, pricingLine(item), plainCatalog)
	item, catalog := parametricCabinet(t, definition)
	if sale := lineSale(t, pricingLine(item), catalog); sale != plain {
		t.Fatalf("no value given: %v → %v", plain, sale)
	}
	item.Parameters["shelfCount"] = 1.0
	if sale := lineSale(t, pricingLine(item), catalog); sale != plain {
		t.Fatalf("explicit default: %v → %v", plain, sale)
	}
	// A line quoted without a design cannot fill in a required value.
	definition.DefaultValue = nil
	item, catalog = parametricCabinet(t, definition)
	if sale := lineSale(t, pricingLine(item), catalog); sale != plain {
		t.Fatalf("line without a design: %v → %v", plain, sale)
	}
}

// The parameter owns the count and the edits place it: a shelf added in
// SketchUp arrives in both and is charged once, as the release cuts it.
func TestUnitParameters_InnerEditsAreChargedOnce(t *testing.T) {
	definition := countParameter("shelfCount", domain.FurnitureParameterBindingComponentQuantity, "comp-shelf", 1.0)
	added := shelfEdits(domain.DesignInnerOccurrence{ComponentInstanceID: defaultShelf},
		domain.DesignInnerOccurrence{ComponentInstanceID: "ci-1", PositionMm: at(nil, nil, mm(400))})
	for _, count := range []float64{0, 1, 2, 3} {
		item, catalog := parametricCabinet(t, definition)
		item.Parameters["shelfCount"] = count
		byParameter := lineSale(t, pricingLine(item), catalog)
		item.InnerEdits = added
		released, err := resolveReleaseUnitOpt(item, catalog, nil, false, nil, nil)
		if err != nil {
			t.Fatal(err)
		}
		if cut := shelvesCut(released); len(cut) != int(count) {
			t.Fatalf("count %v cuts %v", count, cut)
		}
		if edited := lineSale(t, pricingLine(item), catalog); math.Abs(edited-byParameter) > 1e-9 {
			t.Fatalf("count %v: by parameter %v, with its pieces %v", count, byParameter, edited)
		}
	}
}

func TestUnitParameters_UnpriceableIsRefusedByName(t *testing.T) {
	definition := countParameter("shelfCount", domain.FurnitureParameterBindingComponentQuantity, "comp-shelf", 1.0)
	definition.Label = "Entrepaños"
	ambiguous := definition
	ambiguous.Binding = &domain.FurnitureParameterBinding{Version: 1, Kind: domain.FurnitureParameterBindingComponentQuantity, ComponentID: "gone"}
	for name, tc := range map[string]struct {
		definition domain.FurnitureParameterDefinition
		parameter  string
		value      any
		want       string
	}{
		"unknown":        {definition, "cajones", 2.0, "«cajones» no existe"},
		"out of range":   {definition, "shelfCount", 9.0, "«Entrepaños» está fuera del rango"},
		"not whole":      {definition, "shelfCount", 1.5, "«Entrepaños» tiene un valor no válido"},
		"wrong type":     {definition, "shelfCount", "2", "«Entrepaños» tiene un valor no válido"},
		"missing target": {ambiguous, "shelfCount", 2.0, "«Entrepaños» no apunta a una única pieza"},
	} {
		t.Run(name, func(t *testing.T) {
			item, catalog := parametricCabinet(t, tc.definition)
			item.Parameters[tc.parameter] = tc.value
			_, err := CalcProjectBreakdown(domain.Project{MarginFactor: 1, Items: []domain.ProjectItem{pricingLine(item)}}, catalog)
			var refused *UnitParametersError
			if !errors.As(err, &refused) || !strings.Contains(err.Error(), tc.want) || !strings.Contains(err.Error(), FurnitureLabel(catalog.Modules[0])) {
				t.Fatalf("want %q naming the furniture, got %v", tc.want, err)
			}
		})
	}
}

func TestProjectItemAsDemandUnit_KeepsTypedParameters(t *testing.T) {
	unit := ProjectItemAsDemandUnit(domain.ProjectItem{ID: "u", ModuleID: "m", Parameters: map[string]any{"fixedShelfJoints": 3.0},
		CustomDims: &domain.ItemCustomDims{WidthMm: 600, HeightMm: 720, DepthMm: 560}})
	want := map[string]any{"fixedShelfJoints": 3.0, "widthMm": 600.0, "heightMm": 720.0, "depthMm": 560.0}
	if !reflect.DeepEqual(unit.Parameters, want) {
		t.Fatalf("parameters=%v", unit.Parameters)
	}
}
