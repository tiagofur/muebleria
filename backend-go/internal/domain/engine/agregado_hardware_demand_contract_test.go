package engine_test

import (
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/domain/engine"
)

// #1969 — the same fixture runs in TS (agregadoHardwareDemand.contract.test.ts).
func TestAgregadoHardwareDemandSharedContract(t *testing.T) {
	raw, err := os.ReadFile(filepath.Join("..", "..", "..", "..", "contracts", "agregadoHardwareDemand.contract.json"))
	if err != nil {
		t.Fatal(err)
	}
	var fixture struct {
		SchemaID  string         `json:"schemaId"`
		Catalog   domain.Catalog `json:"catalog"`
		Scenarios []struct {
			Name          string                          `json:"name"`
			Agregados     []domain.ModuleAgregadoInstance `json:"agregados"`
			OwnLines      []domain.HardwareLine           `json:"moduleHardwareLines"`
			Choices       map[string]string               `json:"choices"`
			Expected      map[string]float64              `json:"expected"`
			ExpectedError string                          `json:"expectedError"`
		} `json:"scenarios"`
	}
	if err := json.Unmarshal(raw, &fixture); err != nil {
		t.Fatal(err)
	}
	if fixture.SchemaID != "granete.agregadoHardwareDemand.v1" || len(fixture.Scenarios) == 0 {
		t.Fatalf("unexpected contract %q", fixture.SchemaID)
	}
	for _, scenario := range fixture.Scenarios {
		for _, structureID := range []string{"st-base", ""} {
			t.Run(scenario.Name+"/structure="+structureID, func(t *testing.T) {
				module := domain.Module{
					ID: "mod", Code: "MOD", Name: "Mueble", StructureID: structureID,
					WidthMm: 800, HeightMm: 720, DepthMm: 560, Agregados: scenario.Agregados,
					HardwareLines: scenario.OwnLines,
				}
				bom, err := engine.ResolveBom(module, scenario.Choices, fixture.Catalog)
				if scenario.ExpectedError != "" {
					if err == nil || !strings.Contains(err.Error(), scenario.ExpectedError) {
						t.Fatalf("got error %v, want %q", err, scenario.ExpectedError)
					}
					return
				}
				if err != nil {
					t.Fatal(err)
				}
				bought := map[string]float64{}
				for _, line := range bom.HardwareLines {
					bought[line.HardwareID] += line.Quantity
				}
				if !reflect.DeepEqual(bought, scenario.Expected) {
					t.Fatalf("bought %v, want %v", bought, scenario.Expected)
				}
				if structureID == "" {
					return
				}
				// Drawn = bought: the host draws one hinge per hinge bought.
				layout, err := engine.ResolveFurnitureLayout(module, fixture.Catalog, nil, scenario.Choices)
				if err != nil {
					t.Fatal(err)
				}
				drawn := 0.0
				for _, hardware := range layout.Hardware {
					if hardware.HardwareID == "hw-hinge" {
						drawn++
					}
				}
				if drawn != bought["hw-hinge"] {
					t.Fatalf("drawn %v hinges, bought %v", drawn, bought["hw-hinge"])
				}
			})
		}
	}
}
