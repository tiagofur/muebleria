package engine_test

import (
	"encoding/json"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"testing"

	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/domain/engine"
)

// #1583: inserto por bahía. Mismo fixture compartido que el espejo TS
// (contracts/fixtures/accessoryKitParity.contract.json, bloque
// perBayException): dos bahías E, galería en el mueble y BOXCOVER como
// excepción de la bahía 2 → dos ensambles y dos líneas distintas.

type perBayFixture struct {
	PerBayException struct {
		Quantity         int               `json:"quantity"`
		BayHeightFormula string            `json:"bayHeightFormula"`
		FurnitureChoice  string            `json:"furnitureChoice"`
		BayExceptions    map[string]string `json:"bayExceptions"`
		ExpectedPerUnit  []struct {
			UnitIndex            int      `json:"unitIndex"`
			GoAssemblyInstanceID string   `json:"goAssemblyInstanceId"`
			MemberHardwareIDs    []string `json:"memberHardwareIds"`
			KitLineID            string   `json:"kitLineId"`
			KitLineHardwareID    string   `json:"kitLineHardwareId"`
		} `json:"expectedPerUnit"`
		InvalidException               map[string]string `json:"invalidException"`
		InvalidExceptionRejectionNames string            `json:"invalidExceptionRejectionNames"`
	} `json:"perBayException"`
}

func loadPerBayFixture(t *testing.T) perBayFixture {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join("..", "..", "..", "..", "contracts", "fixtures", "accessoryKitParity.contract.json"))
	if err != nil {
		t.Fatalf("read fixture: %v", err)
	}
	var f perBayFixture
	if err := json.Unmarshal(raw, &f); err != nil {
		t.Fatalf("parse fixture: %v", err)
	}
	return f
}

func perBayScenario(t *testing.T) (accessoryKitFixture, perBayFixture, domain.Catalog, domain.Module) {
	f := loadAccessoryKitFixture(t)
	pb := loadPerBayFixture(t)
	catalog, mod := buildAccessoryKitScenario(f, true, true)
	mod.Agregados[0].Quantity = pb.PerBayException.Quantity
	mod.Agregados[0].Dimensions = &domain.AgregadoDimensions{HeightFormula: pb.PerBayException.BayHeightFormula}
	return f, pb, catalog, mod
}

func TestAccessoryPerBayExceptionTwoAssembliesTwoLines_1583(t *testing.T) {
	f, pb, catalog, mod := perBayScenario(t)
	extra := map[string]string{f.AccessoryGroup.Code: pb.PerBayException.FurnitureChoice}
	for key, id := range pb.PerBayException.BayExceptions {
		extra[key] = id
	}
	choices := accessoryTestChoices(f, extra)

	layout, err := engine.ResolveFurnitureLayout(mod, catalog, nil, choices)
	if err != nil {
		t.Fatalf("layout: %v", err)
	}
	if len(layout.AssemblyRejections) != 0 {
		t.Fatalf("a valid exception rejects nothing, got %+v", layout.AssemblyRejections)
	}
	byID := map[string][]string{}
	for _, asm := range accessoryAssembliesOf(layout) {
		ids := []string{}
		for _, rm := range asm.RigidMembers {
			ids = append(ids, rm.HardwareID)
		}
		sort.Strings(ids)
		byID[asm.AssemblyInstanceID] = ids
	}
	bom, err := engine.ResolveBomWithContext(mod, choices, catalog, nil, "", nil, nil)
	if err != nil {
		t.Fatalf("bom: %v", err)
	}
	lines := map[string]string{}
	for _, line := range accessoryKitLinesOf(bom) {
		lines[line.ID] = line.HardwareID
	}
	for _, want := range pb.PerBayException.ExpectedPerUnit {
		members := append([]string(nil), want.MemberHardwareIDs...)
		sort.Strings(members)
		if got := strings.Join(byID[want.GoAssemblyInstanceID], ","); got != strings.Join(members, ",") {
			t.Errorf("unit %d assembly %s members = %q, want %v (all: %v)", want.UnitIndex, want.GoAssemblyInstanceID, got, members, byID)
		}
		if lines[want.KitLineID] != want.KitLineHardwareID {
			t.Errorf("unit %d quote line %s = %q, want %q (all: %v)", want.UnitIndex, want.KitLineID, lines[want.KitLineID], want.KitLineHardwareID, lines)
		}
	}
	if len(lines) != len(pb.PerBayException.ExpectedPerUnit) {
		t.Errorf("one quote line per bay, got %v", lines)
	}
}

func TestAccessoryWithoutBayExceptionIsByteIdentical_1583(t *testing.T) {
	f, pb, catalog, mod := perBayScenario(t)
	choices := accessoryTestChoices(f, map[string]string{f.AccessoryGroup.Code: pb.PerBayException.FurnitureChoice})

	bom, err := engine.ResolveBomWithContext(mod, choices, catalog, nil, "", nil, nil)
	if err != nil {
		t.Fatalf("bom: %v", err)
	}
	for _, line := range accessoryKitLinesOf(bom) {
		if line.HardwareID != pb.PerBayException.FurnitureChoice {
			t.Fatalf("without an exception every bay follows the furniture choice, got %+v", line)
		}
	}
}

func TestAccessoryBayExceptionOutsideTheGroupRejectsNamingIt_1583(t *testing.T) {
	f, pb, catalog, mod := perBayScenario(t)
	extra := map[string]string{f.AccessoryGroup.Code: pb.PerBayException.FurnitureChoice}
	for key, id := range pb.PerBayException.InvalidException {
		extra[key] = id
	}
	choices := accessoryTestChoices(f, extra)

	layout, err := engine.ResolveFurnitureLayout(mod, catalog, nil, choices)
	if err != nil {
		t.Fatalf("layout: %v", err)
	}
	found := false
	for _, rej := range layout.AssemblyRejections {
		if rej.Reason == "resolve_failed" && strings.Contains(rej.Detail, pb.PerBayException.InvalidExceptionRejectionNames) {
			found = true
		}
	}
	if !found {
		t.Fatalf("an exception that is not a group member must reject naming the group, got %+v", layout.AssemblyRejections)
	}
	bom, err := engine.ResolveBomWithContext(mod, choices, catalog, nil, "", nil, nil)
	if err != nil {
		t.Fatalf("bom: %v", err)
	}
	for _, line := range accessoryKitLinesOf(bom) {
		if strings.Contains(line.ID, "-u1-") {
			t.Fatalf("the invalid bay quotes nothing (never a silent fallback), got %+v", line)
		}
	}
}

// The release gate and the freeze consult the SAME bay key: a valid
// exception is consumed and frozen; a key naming no bay of the module is not.
func TestAccessoryBayExceptionConsumedAndFrozen_1583(t *testing.T) {
	f, pb, catalog, mod := perBayScenario(t)
	extra := map[string]string{f.AccessoryGroup.Code: pb.PerBayException.FurnitureChoice}
	for key, id := range pb.PerBayException.BayExceptions {
		extra[key] = id
	}
	extra[f.AccessoryGroup.Code+"@asm-otro-mueble-u0"] = pb.PerBayException.FurnitureChoice
	choices := accessoryTestChoices(f, extra)

	bom, err := engine.ResolveBomWithContext(mod, choices, catalog, nil, "", nil, nil)
	if err != nil {
		t.Fatalf("bom: %v", err)
	}
	consumed := engine.ConsumedOptionRoles(mod, choices, catalog, bom)
	for key, id := range pb.PerBayException.BayExceptions {
		if consumed[key] != id {
			t.Errorf("bay exception %s must be consumed as %s, got %q", key, id, consumed[key])
		}
	}
	if _, ok := consumed[f.AccessoryGroup.Code+"@asm-otro-mueble-u0"]; ok {
		t.Error("a key naming no bay of this module is never consumed")
	}

	frozen := engine.FrozenAccessoryChoices(mod, catalog, choices)
	for key, id := range pb.PerBayException.BayExceptions {
		if frozen[key] != id {
			t.Errorf("freeze must record the bay's own insert %s=%s, got %v", key, id, frozen)
		}
	}
	released := engine.ApplyFrozenAccessoryChoices(mod, catalog, accessoryTestChoices(f, nil), frozen)
	for key, id := range pb.PerBayException.BayExceptions {
		if released[key] != id {
			t.Errorf("release re-applies the frozen bay insert %s=%s, got %v", key, id, released)
		}
	}
}

// The bay publishes the insert groups its kit offers — the only groups the
// host may offer as a per-bay exception (never a group of another height).
func TestBayAssemblyPublishesItsAccessoryGroupCodes_1583(t *testing.T) {
	f, _, catalog, mod := perBayScenario(t)
	layout, err := engine.ResolveFurnitureLayout(mod, catalog, nil, accessoryTestChoices(f, nil))
	if err != nil {
		t.Fatalf("layout: %v", err)
	}
	bays := 0
	for _, asm := range layout.Assemblies {
		if strings.Contains(asm.AssemblyInstanceID, "-acc-") {
			if len(asm.AccessoryGroupCodes) != 0 {
				t.Errorf("an insert sub-assembly publishes no groups, got %v", asm.AccessoryGroupCodes)
			}
			continue
		}
		bays++
		if strings.Join(asm.AccessoryGroupCodes, ",") != f.AccessoryGroup.Code {
			t.Errorf("bay %s groups = %v, want [%s]", asm.AssemblyInstanceID, asm.AccessoryGroupCodes, f.AccessoryGroup.Code)
		}
	}
	if bays != 2 {
		t.Fatalf("expected the two E bays, got %d", bays)
	}
}
