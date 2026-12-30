package engine

import (
	"strings"
	"testing"

	"github.com/tiagofur/muebles-backend/internal/domain"
)

// #1452: a placement aimed at one copy of a repeated recipe row lands only
// on that copy — layout (drawing/drilling host) and demand — while an
// un-aimed placement keeps riding every copy (byte-identical history).

// cabinetWithTwoSidesRow turns the cabinet's left side into ONE row of two
// copies (the owner's «costados ×2») carrying the given placements.
func cabinetWithTwoSidesRow(placements []domain.HardwarePlacement) (domain.Module, domain.Catalog) {
	module, catalog := oneDoorCabinetCatalog()
	for i := range catalog.Structures {
		if catalog.Structures[i].ID != "st-1" {
			continue
		}
		comps := catalog.Structures[i].Components
		for j := range comps {
			if comps[j].ComponentID == "comp-side" {
				comps[j].Quantity = 2
				comps[j].Overrides = &domain.ComponentInstanceOverrides{HardwarePlacements: placements}
			}
		}
	}
	return module, catalog
}

func hostsOf(layout FurnitureLayout, hardwareID string) []string {
	hosts := []string{}
	for _, hw := range layout.Hardware {
		if hw.HardwareID == hardwareID {
			hosts = append(hosts, hw.HostComponentInstanceID+":"+hw.AnchorFace)
		}
	}
	return hosts
}

func TestAimedPlacementLandsOnlyOnItsCopy(t *testing.T) {
	module, catalog := cabinetWithTwoSidesRow([]domain.HardwarePlacement{
		{HardwareID: "hw-handle", AnchorFace: "front", RelativePosition: domain.HardwareRelPosition{XMm: 40, YMm: 300}, CopyIndex: intPtr(0)},
	})

	layout, _, err := resolveFurnitureLayoutOpts(module, catalog, nil, map[string]string{}, resolveOptions{})
	if err != nil {
		t.Fatalf("layout resolve: %v", err)
	}
	hosts := hostsOf(layout, "hw-handle")
	sideHosts := []string{}
	for _, h := range hosts {
		if strings.Contains(h, "comp-side-copy-") {
			sideHosts = append(sideHosts, h)
		}
	}
	if len(sideHosts) != 1 || !strings.HasSuffix(sideHosts[0], "comp-side-copy-0:front") {
		t.Fatalf("aimed at copy 1: only st-comp-side-copy-0 carries it, got %v", sideHosts)
	}
}

func TestMirroredSiblingIsItsOwnRecordOnTheOtherCopy(t *testing.T) {
	module, catalog := cabinetWithTwoSidesRow([]domain.HardwarePlacement{
		{HardwareID: "hw-handle", AnchorFace: "front", RelativePosition: domain.HardwareRelPosition{XMm: 40, YMm: 300}, CopyIndex: intPtr(0)},
		{HardwareID: "hw-handle", AnchorFace: "back", RelativePosition: domain.HardwareRelPosition{XMm: 40, YMm: 300}, CopyIndex: intPtr(1)},
	})

	layout, _, err := resolveFurnitureLayoutOpts(module, catalog, nil, map[string]string{}, resolveOptions{})
	if err != nil {
		t.Fatalf("layout resolve: %v", err)
	}
	got := strings.Join(filterSide(hostsOf(layout, "hw-handle")), ",")
	if !strings.Contains(got, "comp-side-copy-0:front") || !strings.Contains(got, "comp-side-copy-1:back") || strings.Count(got, "comp-side-copy-") != 2 {
		t.Fatalf("each copy carries only its own record, got %s", got)
	}
}

func TestUnaimedPlacementStillRidesEveryCopy(t *testing.T) {
	module, catalog := cabinetWithTwoSidesRow([]domain.HardwarePlacement{
		{HardwareID: "hw-handle", AnchorFace: "front", RelativePosition: domain.HardwareRelPosition{XMm: 40, YMm: 300}},
	})

	layout, _, err := resolveFurnitureLayoutOpts(module, catalog, nil, map[string]string{}, resolveOptions{})
	if err != nil {
		t.Fatalf("layout resolve: %v", err)
	}
	if got := filterSide(hostsOf(layout, "hw-handle")); len(got) != 2 {
		t.Fatalf("«Todas las copias» keeps the historical behavior (both copies), got %v", got)
	}
}

func TestAimedPlacementOutsideTheRowFailsClosed(t *testing.T) {
	module, catalog := cabinetWithTwoSidesRow([]domain.HardwarePlacement{
		{HardwareID: "hw-handle", AnchorFace: "front", RelativePosition: domain.HardwareRelPosition{XMm: 40, YMm: 300}, CopyIndex: intPtr(2)},
	})

	_, _, err := resolveFurnitureLayoutOpts(module, catalog, nil, map[string]string{}, resolveOptions{})
	if err == nil || !strings.Contains(err.Error(), "copia 3") {
		t.Fatalf("a copy the row does not have must fail closed naming it, got %v", err)
	}
}

func TestAimedPlacementBuysOneUnit(t *testing.T) {
	module, catalog := cabinetWithTwoSidesRow(nil)
	module.Components = []domain.ComponentInstance{{
		ComponentID: "comp-side", Quantity: 2,
		Overrides: &domain.ComponentInstanceOverrides{HardwarePlacements: []domain.HardwarePlacement{
			{HardwareID: "hw-handle", AnchorFace: "front", RelativePosition: domain.HardwareRelPosition{XMm: 40, YMm: 300}, CopyIndex: intPtr(1)},
		}},
	}}

	counts, _, err := collectPlacementHardwareDemand(module, catalog, map[string]string{}, false)
	if err != nil {
		t.Fatalf("demand: %v", err)
	}
	if counts["hw-handle"] != 1 {
		t.Fatalf("aimed at one of two copies buys 1, got %d", counts["hw-handle"])
	}

	module.Components[0].Overrides.HardwarePlacements[0].CopyIndex = intPtr(5)
	if _, _, err := collectPlacementHardwareDemand(module, catalog, map[string]string{}, false); err == nil {
		t.Fatal("demand for a copy the row does not have must fail closed")
	}
}

func filterSide(hosts []string) []string {
	out := []string{}
	for _, h := range hosts {
		if strings.Contains(h, "comp-side-copy-") {
			out = append(out, h)
		}
	}
	return out
}
