package domain

import (
	"bytes"
	"encoding/json"
	"os"
	"strings"
	"testing"
)

const withheldRecipesContract = "../../../contracts/withheldRecipes.contract.json"

type withheldRecipesCatalog struct {
	OptionGroups []OptionGroup `json:"optionGroups"`
	Components   []Component   `json:"components"`
	Structures   []Structure   `json:"structures"`
	Agregados    []Agregado    `json:"agregados"`
	Modules      []Module      `json:"modules"`
	Hardware     []Hardware    `json:"hardware"`
}

// TestWithheldRecipesMatchTheContract pins, field by field, what a store reads
// (#454). The web's half checks that it asks for the same groups. Regenerate
// with UPDATE_WITHHELD_RECIPES_CONTRACT=1.
func TestWithheldRecipesMatchTheContract(t *testing.T) {
	raw, err := os.ReadFile(withheldRecipesContract)
	if err != nil {
		t.Fatal(err)
	}
	var file struct {
		Description string          `json:"description"`
		Catalog     json.RawMessage `json:"catalog"`
		Withheld    json.RawMessage `json:"withheld"`
	}
	if err := json.Unmarshal(raw, &file); err != nil {
		t.Fatal(err)
	}
	var in withheldRecipesCatalog
	if err := json.Unmarshal(file.Catalog, &in); err != nil {
		t.Fatal(err)
	}
	cat := Catalog{OptionGroups: in.OptionGroups, Components: in.Components, Structures: in.Structures, Agregados: in.Agregados, Modules: in.Modules, Hardware: in.Hardware}
	WithholdCatalogRecipes(&cat)
	got, err := json.Marshal(withheldRecipesCatalog{cat.OptionGroups, cat.Components, cat.Structures, cat.Agregados, cat.Modules, cat.Hardware})
	if err != nil {
		t.Fatal(err)
	}
	for _, secret := range []string{"SECRETO", "machining", "quantity", "componentId", "binding", "joint", "kit_hardware_id\":\"kit-a", "variant_sets"} {
		if strings.Contains(string(got), secret) {
			t.Errorf("the withheld catalog carries %q", secret)
		}
	}
	if os.Getenv("UPDATE_WITHHELD_RECIPES_CONTRACT") != "" {
		file.Withheld = got
		out := &bytes.Buffer{}
		enc := json.NewEncoder(out)
		enc.SetEscapeHTML(false)
		enc.SetIndent("", "  ")
		if err := enc.Encode(file); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(withheldRecipesContract, out.Bytes(), 0o644); err != nil {
			t.Fatal(err)
		}
		return
	}
	want := &bytes.Buffer{}
	if err := json.Compact(want, file.Withheld); err != nil {
		t.Fatal(err)
	}
	if want.String() != string(got) {
		t.Errorf("withheld catalog changed\n got %s\nwant %s", got, want)
	}
	// The recipe itself is untouched: the server keeps calculating with it.
	if len(in.Modules[1].Components) != 1 || in.Components[0].LengthFormula == "" || in.Modules[0].ParameterDefinitions[0].Binding == nil {
		t.Error("withholding changed the catalog it read")
	}
}
