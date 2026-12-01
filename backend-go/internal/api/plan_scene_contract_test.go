package api

import (
	"bytes"
	"encoding/json"
	"os"
	"reflect"
	"sort"
	"strings"
	"testing"

	openapi "github.com/tiagofur/muebles-backend/internal/api/openapi/generated"
)

// #1664 PS-1 (ADR-0011) — the PlanScene contract: golden scenes (linear, L,
// U, L + island) decode strictly into the GENERATED types and pass the
// integrity rules; every invalid case is rejected with exactly its code.
// The TS twin is packages/storage/src/planSceneContract.test.ts.

const planSceneFixturePath = "../../../contracts/fixtures/planScene.contract.json"

type planSceneFixture struct {
	Valid []struct {
		Name  string          `json:"name"`
		Scene json.RawMessage `json:"scene"`
	} `json:"valid"`
	Invalid []struct {
		Name   string          `json:"name"`
		Expect []string        `json:"expect"`
		Scene  json.RawMessage `json:"scene"`
	} `json:"invalid"`
}

func loadPlanSceneFixture(t *testing.T) planSceneFixture {
	t.Helper()
	raw, err := os.ReadFile(planSceneFixturePath)
	if err != nil {
		t.Fatal(err)
	}
	var fixture planSceneFixture
	if err := json.Unmarshal(raw, &fixture); err != nil {
		t.Fatal(err)
	}
	if len(fixture.Valid) != 4 || len(fixture.Invalid) == 0 {
		t.Fatalf("fixture must carry the 4 golden scenes and invalid cases, got %d/%d", len(fixture.Valid), len(fixture.Invalid))
	}
	return fixture
}

// decodePlanScene decodes strictly: an unknown field is a contract drift.
func decodePlanScene(t *testing.T, raw json.RawMessage) openapi.PlanScene {
	t.Helper()
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	var scene openapi.PlanScene
	if err := decoder.Decode(&scene); err != nil {
		t.Fatalf("strict decode into the generated PlanScene: %v", err)
	}
	return scene
}

func TestPlanSceneContractGoldenScenesAreValid(t *testing.T) {
	for _, tc := range loadPlanSceneFixture(t).Valid {
		t.Run(tc.Name, func(t *testing.T) {
			scene := decodePlanScene(t, tc.Scene)
			if issues := PlanSceneIssues(scene); len(issues) != 0 {
				t.Fatalf("golden scene must be valid, got %v", issues)
			}
			// Round trip through the generated type keeps every field.
			again, err := json.Marshal(scene)
			if err != nil {
				t.Fatal(err)
			}
			var before, after any
			_ = json.Unmarshal(tc.Scene, &before)
			_ = json.Unmarshal(again, &after)
			if !reflect.DeepEqual(stripNulls(before), stripNulls(after)) {
				t.Fatalf("generated type drops fields:\nfixture=%s\nround=%s", tc.Scene, again)
			}
		})
	}
}

func TestPlanSceneContractInvalidCasesAreRejected(t *testing.T) {
	for _, tc := range loadPlanSceneFixture(t).Invalid {
		t.Run(tc.Name, func(t *testing.T) {
			got := PlanSceneIssues(decodePlanScene(t, tc.Scene))
			want := append([]string(nil), tc.Expect...)
			sort.Strings(want)
			if !reflect.DeepEqual(got, want) {
				t.Fatalf("issues = %v, want %v", got, want)
			}
		})
	}
}

// stripNulls drops null-valued keys: an absent optional and an explicit null
// are the same contract value.
func stripNulls(value any) any {
	switch v := value.(type) {
	case map[string]any:
		out := map[string]any{}
		for key, item := range v {
			if item != nil {
				out[key] = stripNulls(item)
			}
		}
		return out
	case []any:
		out := make([]any, len(v))
		for i, item := range v {
			out[i] = stripNulls(item)
		}
		return out
	default:
		return value
	}
}

// ADR-0011 §2 — RoomGeometry is presentation/site, never manufacturing: no
// schema of the money or fabrication surfaces (quote, BOM, design items,
// production release, manufacturing snapshot) can reach it, and the plan
// schemas reach nothing of theirs. Adding or changing a room geometry
// therefore cannot alter a BOM, a price or a manufacturing fingerprint
// through the contract. (The runtime twin of this proof lands with the
// persistence of PS-2/PS-6, next to DT-8.)
func TestPlanSceneContractNeverReachesManufacturing(t *testing.T) {
	raw, err := os.ReadFile("../../../contracts/openapi/granete-api.v1.yaml")
	if err != nil {
		t.Fatal(err)
	}
	var spec struct {
		Components struct {
			Schemas map[string]any `json:"schemas"`
		} `json:"components"`
	}
	if err := json.Unmarshal(raw, &spec); err != nil {
		t.Fatal(err)
	}
	schemas := spec.Components.Schemas
	reach := func(root string) map[string]bool {
		seen := map[string]bool{}
		var walk func(any)
		walk = func(node any) {
			switch v := node.(type) {
			case map[string]any:
				if ref, ok := v["$ref"].(string); ok && strings.HasPrefix(ref, "#/components/schemas/") {
					name := strings.TrimPrefix(ref, "#/components/schemas/")
					if !seen[name] {
						seen[name] = true
						walk(schemas[name])
					}
				}
				for _, item := range v {
					walk(item)
				}
			case []any:
				for _, item := range v {
					walk(item)
				}
			}
		}
		seen[root] = true
		walk(schemas[root])
		return seen
	}
	planOnly := map[string]bool{}
	for name := range reach("PlanScene") {
		planOnly[name] = true
	}
	if !planOnly["RoomGeometry"] || !planOnly["RoomWall"] {
		t.Fatal("PlanScene must reach RoomGeometry")
	}
	manufacturing := 0
	for name := range schemas {
		if planOnly[name] || !isManufacturingSchema(name) {
			continue
		}
		manufacturing++
		for reached := range reach(name) {
			if strings.HasPrefix(reached, "Room") || strings.HasPrefix(reached, "Plan") {
				t.Fatalf("manufacturing schema %s reaches %s: room geometry must never feed BOM, pricing or fabrication", name, reached)
			}
		}
	}
	if manufacturing < 10 {
		t.Fatalf("the proof must cover the manufacturing surfaces, found only %d schemas", manufacturing)
	}
	for name := range planOnly {
		if isManufacturingSchema(name) {
			t.Fatalf("PlanScene reaches the manufacturing schema %s", name)
		}
	}

	// DT-8 stays intact: the publish manifest still rejects anything that is
	// not a managed furniture item — walls never ride it.
	manifestRaw, err := os.ReadFile("../../../contracts/sketchupPublishManifest.schema.json")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(manifestRaw), `"additionalProperties": false`) {
		t.Fatal("the publish manifest must stay closed (DT-8): room geometry travels by its own channel")
	}
	if strings.Contains(string(manifestRaw), "roomGeometry") || strings.Contains(string(manifestRaw), "RoomGeometry") {
		t.Fatal("the publish manifest must never carry room geometry (ADR-0011 §2)")
	}
}

func isManufacturingSchema(name string) bool {
	for _, prefix := range []string{"Quote", "Bom", "BOM", "ProductionRelease", "Manufacturing", "DesignRevisionItem", "DesignWorkingCopyItem", "Pricing", "Release"} {
		if strings.HasPrefix(name, prefix) {
			return true
		}
	}
	return false
}
