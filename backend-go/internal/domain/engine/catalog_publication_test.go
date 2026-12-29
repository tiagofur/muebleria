package engine

import (
	"encoding/json"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/tiagofur/muebles-backend/internal/domain"
)

// Every private value of this catalog carries the word SECRETO or the number
// 987654, so one search over the whole output finds any leak.
func publicationCatalog() domain.Catalog {
	kit := "kit"
	secret := "SECRETO"
	minimum, maximum := 300.0, 1200.0
	placement := func(role string) *domain.ComponentInstanceOverrides {
		return &domain.ComponentInstanceOverrides{LengthFormula: "SECRETO*2", HardwarePlacements: []domain.HardwarePlacement{{OptionRole: role}}}
	}
	return domain.Catalog{
		Categories: []domain.ModuleCategory{{ID: "cat-root", Name: "Cocina", SortOrder: 1}, {ID: "cat", Name: "Bajos", ParentID: "cat-root", SortOrder: 2}, {ID: "cat-other", Name: "Baño"}},
		Materials: []domain.MaterialBoard{
			{ID: "board-a", Code: "MDF", Name: "Blanco", Manufacturer: secret, BoardPrice: 987654, CostPerM2: 987654, WastePercent: 987654, ThicknessMm: 18, Notes: secret, Active: true},
			{ID: "board-b", Code: "ROB", Name: "Roble", Manufacturer: secret, ThicknessMm: 18, GrainDefault: true, Active: true},
			{ID: "board-off", Code: "OFF", Name: "Sin stock", ThicknessMm: 18},
		},
		Edges: []domain.EdgeBand{{ID: "edge", Code: "C-1", Name: "Cinta blanca", CostPerMl: 987654, Notes: secret, ThicknessMm: 1, Active: true}},
		Hardware: []domain.Hardware{
			{ID: "hinge", Code: "BIS", Name: "Bisagra", CostPerUnit: 987654, Brand: secret, Notes: secret, Active: true, Machining: &domain.HardwareMachiningProfile{Parts: []domain.HardwareMachiningPart{{Role: secret}}}},
			{ID: "slide", Code: "COR", Name: "Corredera", CostPerUnit: 987654, Active: true},
			{ID: "insert", Code: "CUB", Name: "Cubertero", Active: true},
			{ID: "leg", Code: "PAT", Name: "Pata", Active: true},
			{ID: kit, Code: "KIT", Name: "Juego SECRETO", Active: true},
		},
		OptionGroups: []domain.OptionGroup{
			{ID: "g1", Code: "CUERPO", Name: "Cuerpo", Kind: "board", Required: true, OptionIDs: []string{"board-b", "board-a", "board-off"}},
			{ID: "g2", Code: "BISAGRA", Name: "Bisagras", Kind: "hardware", Required: true, OptionIDs: []string{"hinge"}},
			{ID: "g3", Code: "CORREDERA", Name: "Correderas", Kind: "hardware", OptionIDs: []string{"slide"}},
			{ID: "g4", Code: "CAJON", Name: "Cajón", Kind: "agregado", Required: true, OptionIDs: []string{"drawer"}},
			{ID: "g5", Code: "INTERIOR", Name: "Interior", Kind: "hardware", OptionIDs: []string{"insert"}, KitHardwareID: &kit},
			{ID: "g6", Code: "EDGE", Name: "Cintilla", Kind: "edge", OptionIDs: []string{"edge"}},
			{ID: "g7", Code: "PATAS", Name: "Patas", Kind: "hardware", OptionIDs: []string{"leg"}},
			{ID: "g8", Code: "SIN_USO", Name: "Sin uso SECRETO", Kind: "hardware", OptionIDs: []string{"insert"}},
		},
		Components: []domain.Component{
			{ID: "side", Code: "LAT-SECRETO", Name: "Lateral", OptionRoles: []string{"CUERPO"}, WidthFormula: "SECRETO", Notes: secret, Active: true},
			{ID: "door", Code: "PTA-SECRETO", Name: "Puerta", OptionRoles: []string{"FRENTE"}, Active: true},
		},
		Structures: []domain.Structure{{ID: "body", Code: "CUE-SECRETO", Name: "Cuerpo", Components: []domain.ComponentInstance{{ComponentID: "side", Quantity: 2}}, Active: true}},
		Agregados: []domain.Agregado{{ID: "drawer", Code: "CAJ", Name: "Cajón metálico", Description: secret, Notes: secret, CommercialKitHardwareID: &kit, Active: true,
			Components: []domain.ComponentInstance{{ComponentID: "door", Quantity: 1, Overrides: placement("CORREDERA")}}}},
		Modules: []domain.Module{{
			ID: "module", Code: "BJ-60", Name: "Bajo 60", CategoryID: "cat", StructureID: "body", BaseLaborCost: 987654, Notes: secret, BaseMode: "legs",
			WidthMm: 600, HeightMm: 720, DepthMm: 560, Version: 7,
			Presets:    []domain.DimensionPreset{{ID: "p", Name: "60", WidthMm: 600, HeightMm: 720, DepthMm: 560}},
			Components: []domain.ComponentInstance{{ComponentID: "door", Quantity: 1, Overrides: placement("BISAGRA")}},
			Agregados:  []domain.ModuleAgregadoInstance{{AgregadoID: "drawer", OptionRole: "CAJON", Name: secret, Quantity: 1}},
			ParameterDefinitions: []domain.FurnitureParameterDefinition{
				{Name: "width", Label: "Ancho", Type: "number", Category: "dimension", Unit: "mm", DefaultValue: 600.0, Min: &minimum, Max: &maximum,
					Binding: &domain.FurnitureParameterBinding{ComponentID: secret}},
				{Name: "nota_SECRETO", Label: secret, Type: "string", Category: "metadata"},
			},
		}},
	}
}

func buildPublication(t *testing.T, catalog domain.Catalog, ids ...string) (domain.CatalogPublicationContent, []domain.CatalogPublicationIssue, string) {
	t.Helper()
	content, issues, err := BuildCatalogPublication(catalog, ids)
	if err != nil {
		t.Fatal(err)
	}
	fingerprint, err := content.SourceFingerprint()
	if err != nil {
		t.Fatal(err)
	}
	return content, issues, fingerprint
}

func TestCatalogPublicationCarriesTheChoicesAndNoPrivateData(t *testing.T) {
	content, issues, _ := buildPublication(t, publicationCatalog(), "module")
	if len(issues) != 0 || len(content.Items) != 1 {
		t.Fatalf("issues = %+v items = %d", issues, len(content.Items))
	}
	for _, private := range []string{"SECRETO", "987654"} {
		if raw, _ := json.Marshal(content); strings.Contains(string(raw), private) {
			t.Fatalf("the publication carries %s: %s", private, raw)
		}
	}
	choices := map[string]domain.CatalogPublicationChoice{}
	for _, choice := range content.Items[0].Product.Choices {
		choices[choice.Role] = choice
	}
	for role, want := range map[string]struct {
		kind     string
		required bool
		options  []string
	}{
		"CUERPO":    {"board", true, []string{"board-b", "board-a"}},
		"FRENTE":    {"board", true, []string{"board-a", "board-b"}},
		"BISAGRA":   {"hardware", true, []string{"hinge"}},
		"CORREDERA": {"hardware", false, []string{"slide"}},
		"CAJON":     {"agregado", true, []string{"drawer"}},
		"INTERIOR":  {"hardware", false, []string{"insert"}},
		"PATAS":     {"hardware", false, []string{"leg"}},
		"EDGE":      {"edge", false, []string{"edge"}},
	} {
		got, ok := choices[role]
		if !ok || got.Kind != want.kind || got.Required != want.required || !slices.Equal(got.OptionIDs, want.options) {
			t.Errorf("%s = %+v", role, got)
		}
		delete(choices, role)
	}
	if len(choices) != 0 {
		t.Errorf("unexpected choices: %+v", choices)
	}
	if len(content.Manifest.Categories) != 2 || content.Manifest.Categories[0].ID != "cat-root" || len(content.Manifest.Options) != 8 {
		t.Errorf("manifest = %+v", content.Manifest)
	}
	if parameters := content.Items[0].Product.Parameters; len(parameters) != 1 || parameters[0].Name != "width" {
		t.Errorf("parameters = %+v", parameters)
	}
}

func TestCatalogPublicationFingerprintIgnoresCostsAndOrder(t *testing.T) {
	catalog := publicationCatalog()
	second := catalog.Modules[0]
	second.ID, second.Code = "module-2", "BJ-80"
	catalog.Modules = append(catalog.Modules, second)
	_, _, want := buildPublication(t, catalog, "module", "module-2")

	catalog.Modules[0].BaseLaborCost, catalog.Modules[0].Notes, catalog.Modules[0].Version = 1, "otra", 8
	catalog.Modules[0].UpdatedAt = time.Now()
	catalog.Materials[0].BoardPrice = 1
	catalog.Structures[0].UpdatedAt = time.Now()
	if _, _, got := buildPublication(t, catalog, "module-2", "module"); got != want {
		t.Fatalf("costs, notes or order moved the fingerprint")
	}

	before, _, _ := buildPublication(t, catalog, "module", "module-2")
	catalog.Components[0].WidthFormula = "depth - 20"
	after, _, got := buildPublication(t, catalog, "module", "module-2")
	if got == want {
		t.Fatal("another recipe kept the fingerprint")
	}
	beforeContent, _ := before.ContentFingerprint()
	afterContent, _ := after.ContentFingerprint()
	if beforeContent != afterContent {
		t.Fatal("what the store receives reveals that the recipe changed")
	}
	changes := domain.CompareCatalogPublications(before, after)
	if len(changes) != 2 || changes[0].Breaking || !slices.Equal(changes[0].Areas, []domain.CatalogPublicationArea{domain.CatalogAreaManufacturing}) {
		t.Fatalf("changes = %+v", changes)
	}
}

func TestCatalogPublicationIssues(t *testing.T) {
	codes := func(catalog domain.Catalog, ids ...string) []string {
		_, issues, _ := buildPublication(t, catalog, ids...)
		out := []string{}
		for _, issue := range issues {
			out = append(out, string(issue.Code)+":"+issue.Role)
		}
		return out
	}
	catalog := publicationCatalog()
	if got := codes(catalog, "module", "gone"); !slices.Equal(got, []string{"product_missing:"}) {
		t.Errorf("a deleted product = %v", got)
	}
	catalog.Modules[0].WidthMm = 0
	catalog.Modules[0].StructureID = "gone"
	catalog.Hardware[0].Active = false
	if got := codes(catalog, "module"); !slices.Equal(got, []string{"measures_missing:", "definition_incomplete:", "choice_without_options:BISAGRA"}) {
		t.Errorf("an unsellable product = %v", got)
	}
	catalog = publicationCatalog()
	catalog.OptionGroups = catalog.OptionGroups[:1]
	catalog.Modules[0].Agregados = nil
	if got := codes(catalog, "module"); !slices.Equal(got, []string{"choice_without_options:BISAGRA"}) {
		t.Errorf("a role without a group = %v", got)
	}
}
