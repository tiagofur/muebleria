package storage

import (
	"reflect"
	"testing"

	"github.com/tiagofur/muebles-backend/internal/domain"
)

// #1580: the consumed-groups projection lists, besides the por-grupo
// hardware groups (#1252), the agregado roles the definitions place and the
// kit-linked insert groups those agregados' commercial kits offer — each
// with its kind, so the Design card can offer three blocks.

func kindsTestCatalog() domain.Catalog {
	kitMerivo := "hw-kit-merivo"
	kitTandem := "hw-kit-tandem"
	return domain.Catalog{
		Hardware: []domain.Hardware{
			{ID: "hw-bis-1", Active: true},
			{ID: "hw-gal-1", Active: true},
			{ID: "hw-gal-2", Active: true},
			{ID: "hw-gal-off", Active: false},
			{ID: "hw-cap-1", Active: true},
		},
		Agregados: []domain.Agregado{
			{ID: "agr-merivo", Active: true, CommercialKitHardwareID: &kitMerivo},
			{ID: "agr-tandem", Active: true, CommercialKitHardwareID: &kitTandem},
			{ID: "agr-off", Active: false, CommercialKitHardwareID: &kitMerivo},
		},
		OptionGroups: []domain.OptionGroup{
			{Code: "BISAGRA", Name: "Bisagras", Kind: "hardware", OptionIDs: []string{"hw-bis-1"}},
			{Code: "SISTEMA_CAJON", Name: "Sistema de cajón", Kind: "agregado",
				OptionIDs: []string{"agr-merivo", "agr-off", "agr-tandem"}},
			{Code: "GALERIA", Name: "Galería", Kind: "hardware", KitHardwareID: &kitMerivo,
				OptionIDs: []string{"hw-gal-1", "hw-gal-off", "hw-gal-2"}},
			{Code: "BOXCAP", Name: "Boxcap", Kind: "hardware", KitHardwareID: &kitTandem,
				OptionIDs: []string{"hw-cap-1"}},
		},
		Modules: []domain.Module{
			{ID: "mod-cajonero", StructureID: "st-caja",
				Agregados: []domain.ModuleAgregadoInstance{{AgregadoID: "agr-merivo", OptionRole: "sistema_cajon"}}},
			{ID: "mod-cajonero-2",
				Agregados: []domain.ModuleAgregadoInstance{{AgregadoID: "agr-merivo", OptionRole: "SISTEMA_CAJON"}}},
			{ID: "mod-sin-grupos"},
		},
		Structures: []domain.Structure{{ID: "st-caja"}},
	}
}

func TestConsumedGroupsListAgregadoAndAccessoryKinds(t *testing.T) {
	cat := kindsTestCatalog()
	choices := map[string]string{"SISTEMA_CAJON": "agr-merivo", "GALERIA": "hw-gal-2"}

	got := consumedHardwareGroupsForDefinitions(cat, []string{"mod-cajonero", "mod-cajonero-2"}, choices)

	want := []ConsumedHardwareOptionGroup{
		{Code: "SISTEMA_CAJON", Name: "Sistema de cajón", Kind: ConsumedGroupKindAgregado,
			OptionIDs: []string{"agr-merivo", "agr-tandem"}, ChosenHardwareID: "agr-merivo", ConsumedBy: 2},
		{Code: "BOXCAP", Name: "Boxcap", Kind: ConsumedGroupKindAccessory,
			OptionIDs: []string{"hw-cap-1"}, ConsumedBy: 2, AgregadoIDs: []string{"agr-tandem"}},
		{Code: "GALERIA", Name: "Galería", Kind: ConsumedGroupKindAccessory,
			OptionIDs: []string{"hw-gal-1", "hw-gal-2"}, ChosenHardwareID: "hw-gal-2", ConsumedBy: 2,
			AgregadoIDs: []string{"agr-merivo"}},
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("projection mismatch\n got: %+v\nwant: %+v", got, want)
	}
}

// Agregado roles placed by the module's STRUCTURE count too (#1482 reads
// both lists).
func TestConsumedGroupsReadStructureAgregadoRoles(t *testing.T) {
	cat := kindsTestCatalog()
	cat.Modules[0].Agregados = nil
	cat.Structures[0].Agregados = []domain.ModuleAgregadoInstance{{AgregadoID: "agr-merivo", OptionRole: "SISTEMA_CAJON"}}

	got := consumedHardwareGroupsForDefinitions(cat, []string{"mod-cajonero"}, nil)

	if len(got) == 0 || got[0].Code != "SISTEMA_CAJON" || got[0].Kind != ConsumedGroupKindAgregado {
		t.Fatalf("structure agregado role must surface as kind=agregado, got %+v", got)
	}
}

// Hardware groups keep their #1252 shape (byte-identical apart from kind);
// a kit-linked group is never listed as plain hardware.
func TestConsumedGroupsHardwareBlockUnchangedAndKitGroupsNotHardware(t *testing.T) {
	cat := kindsTestCatalog()
	cat.Modules[2].HardwareLines = []domain.HardwareLine{
		{Quantity: 2, OptionRole: "BISAGRA"},
		{Quantity: 1, OptionRole: "GALERIA"},
	}

	got := consumedHardwareGroupsForDefinitions(cat, []string{"mod-sin-grupos"}, map[string]string{"BISAGRA": "hw-bis-1"})

	want := []ConsumedHardwareOptionGroup{
		{Code: "BISAGRA", Name: "Bisagras", Kind: ConsumedGroupKindHardware,
			OptionIDs: []string{"hw-bis-1"}, ChosenHardwareID: "hw-bis-1", ConsumedBy: 1},
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("hardware block mismatch\n got: %+v\nwant: %+v", got, want)
	}
}

func TestConsumedGroupsEmptyWithoutGroups(t *testing.T) {
	got := consumedHardwareGroupsForDefinitions(kindsTestCatalog(), []string{"mod-sin-grupos", "missing"}, nil)
	if len(got) != 0 {
		t.Fatalf("a definition without groups contributes nothing, got %+v", got)
	}
}
