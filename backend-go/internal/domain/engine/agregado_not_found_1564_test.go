package engine_test

import (
	"errors"
	"strings"
	"testing"

	"github.com/tiagofur/muebles-backend/internal/domain/engine"
)

// #1564 (judgment-day de #1555): una elección de agregado hacia un id que no
// existe en el catálogo es un rechazo visible en cotización, layout y
// release — nunca una bahía que desaparece y un siguiente resolve que cae al
// agregado por defecto en silencio.

func TestAgregadoChoiceNotFoundRejectsQuote_1564(t *testing.T) {
	f := loadAccessoryKitFixture(t)

	t.Run("non-composed module: typed rejection instead of a silent skip", func(t *testing.T) {
		catalog, mod := buildAccessoryKitScenario(f, false, true)
		mod.Agregados[0].OptionRole = "CAJON"
		_, err := engine.ResolveBomWithContext(mod, accessoryTestChoices(f, map[string]string{"CAJON": "agr-fantasma"}), catalog, nil, "", nil, nil)
		var notFound *engine.AgregadoNotFoundError
		if !errors.As(err, &notFound) {
			t.Fatalf("expected *AgregadoNotFoundError, got %v", err)
		}
		if notFound.AgregadoID != "agr-fantasma" || notFound.OptionRole != "CAJON" || notFound.InstanceID != "inst-bajo" || !notFound.FromChoice {
			t.Fatalf("rejection must name the id, the role and the bay: %+v", notFound)
		}
		if !strings.Contains(err.Error(), "agregado not found: agr-fantasma") {
			t.Fatalf("message keeps the historical prefix: %v", err)
		}
	})

	t.Run("composed module: same typed rejection", func(t *testing.T) {
		catalog, mod, _ := releaseItemScenario(t, f, false)
		mod.Agregados[0].OptionRole = "CAJON"
		_, err := engine.ResolveBomWithContext(mod, map[string]string{"CAJON": "agr-fantasma"}, catalog, nil, "", nil, nil)
		var notFound *engine.AgregadoNotFoundError
		if !errors.As(err, &notFound) {
			t.Fatalf("expected *AgregadoNotFoundError, got %v", err)
		}
	})

	t.Run("an existing agregado choice still quotes", func(t *testing.T) {
		catalog, mod := buildAccessoryKitScenario(f, false, true)
		mod.Agregados[0].OptionRole = "CAJON"
		bom, err := engine.ResolveBomWithContext(mod, accessoryTestChoices(f, map[string]string{"CAJON": "agr-mbox-acc"}), catalog, nil, "", nil, nil)
		if err != nil {
			t.Fatalf("a real agregado choice must resolve: %v", err)
		}
		if len(accessoryKitLinesOf(bom)) != 1 {
			t.Fatalf("the chosen drawer keeps its accessory demand, got %+v", accessoryKitLinesOf(bom))
		}
	})
}

func TestAgregadoChoiceNotFoundIsALayoutRejection_1564(t *testing.T) {
	f := loadAccessoryKitFixture(t)
	catalog, mod := buildAccessoryKitScenario(f, false, true)
	mod.Agregados[0].OptionRole = "CAJON"
	layout, err := engine.ResolveFurnitureLayout(mod, catalog, nil, map[string]string{"CAJON": "agr-fantasma"})
	if err != nil {
		t.Fatalf("the layout keeps the rest of the furniture: %v", err)
	}
	if len(layout.Assemblies) != 0 {
		t.Fatalf("no assembly for a phantom agregado, got %d", len(layout.Assemblies))
	}
	if len(layout.AssemblyRejections) != 1 {
		t.Fatalf("expected exactly one visible rejection, got %+v", layout.AssemblyRejections)
	}
	rej := layout.AssemblyRejections[0]
	if rej.Reason != "agregado_not_found" || rej.AgregadoID != "agr-fantasma" || rej.AssemblyInstanceID != "inst-bajo" {
		t.Fatalf("rejection must name the bay, the id and the reason: %+v", rej)
	}
}

func TestReleaseGateStrictAccessoryChoice_1564(t *testing.T) {
	f := loadAccessoryKitFixture(t)

	t.Run("a member accessory choice passes the strict gate", func(t *testing.T) {
		catalog, _, item := releaseItemScenario(t, f, false)
		item.MaterialChoices = map[string]string{f.AccessoryGroup.Code: f.ChosenAccessoryID}
		unit, err := engine.ResolveReleaseUnit(item, catalog)
		if err != nil {
			t.Fatalf("strict gate must accept a member choice: %v", err)
		}
		if lines := accessoryKitLinesOf(unit.BOM); len(lines) != 1 || lines[0].HardwareID != f.ChosenAccessoryID {
			t.Fatalf("the released unit mounts the chosen accessory, got %+v", lines)
		}
	})

	t.Run("a non-member accessory choice is rejected by group name", func(t *testing.T) {
		catalog, _, item := releaseItemScenario(t, f, false)
		item.MaterialChoices = map[string]string{f.AccessoryGroup.Code: "hw-ajeno"}
		if _, err := engine.ResolveReleaseUnit(item, catalog); err == nil || !strings.Contains(err.Error(), f.AccessoryGroup.Code) {
			t.Fatalf("strict gate must reject the non-member by group %s, got %v", f.AccessoryGroup.Code, err)
		}
	})

	t.Run("a phantom agregado choice never releases the default drawer", func(t *testing.T) {
		catalog, mod, item := releaseItemScenario(t, f, false)
		mod.Agregados[0].OptionRole = "CAJON"
		catalog.Modules[len(catalog.Modules)-1] = mod
		item.MaterialChoices = map[string]string{"CAJON": "agr-fantasma"}
		_, err := engine.ResolveReleaseUnit(item, catalog)
		if err == nil || !strings.Contains(err.Error(), "agr-fantasma") {
			t.Fatalf("release must reject the phantom drawer by id, got %v", err)
		}
	})
}
