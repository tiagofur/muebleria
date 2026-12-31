package api

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"

	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/domain/engine"
)

const withheldAuthoringContract = "../../../contracts/withheldAuthoringResolve.contract.json"

// withheldAuthoringServer is a store whose furniture carries joints, a hinge
// it draws and a dowel that is only bought.
func withheldAuthoringServer(t *testing.T) (*Server, *stubStore, string) {
	t.Helper()
	server, token := authoringStubServer(t)
	store := server.Store.(*stubStore)
	store.recipesWithheld = true
	module := store.catalogOverride.Modules[0]
	components := append([]domain.ComponentInstance(nil), module.Components...)
	for i, instance := range components {
		if instance.ComponentID == "comp-door" {
			overrides := *instance.Overrides
			overrides.HardwarePlacements = append(append([]domain.HardwarePlacement(nil), overrides.HardwarePlacements...),
				domain.HardwarePlacement{HardwareID: "hw-dowel", AnchorFace: "front", RelativePosition: domain.HardwareRelPosition{XMm: 298, YMm: 101}})
			components[i].Overrides = &overrides
		}
	}
	module.Components = components
	spacing := 180.0
	module.ParameterDefinitions = append(append([]domain.FurnitureParameterDefinition(nil), module.ParameterDefinitions...), domain.FurnitureParameterDefinition{
		Name: "floorJoints", Label: "Uniones del piso", SortOrder: 90, Type: domain.FurnitureParameterTypeNumber, DefaultValue: float64(3), Required: true,
		Unit: domain.FurnitureParameterUnitCount, Category: domain.FurnitureParameterCategoryConfiguration,
		Min: authoringFloatPtr(2), Max: authoringFloatPtr(6), Step: authoringFloatPtr(1), Integer: true,
		Binding: &domain.FurnitureParameterBinding{Version: 1, Kind: domain.FurnitureParameterBindingStructureRelationship, ComponentID: "comp-base",
			Relationship: &domain.FurnitureParameterRelationshipBinding{Kind: "floor-side", SourceRole: "floor-edge",
				Targets: []domain.FurnitureParameterRelationshipTarget{{ComponentID: "comp-side", Role: "side", Face: "front"}, {ComponentID: "comp-side-r", Role: "side", Face: "back"}},
				Station: &domain.FurnitureRelationshipStationMargins{StartMarginMm: 37, EndMarginMm: 41, MaxSpacingMm: &spacing}}},
	})
	store.catalogOverride.Modules[0] = module
	store.moduleReturnedByID = &module
	return server, store, token
}

func getWithheld(server *Server, token, path string, handler http.HandlerFunc) *httptest.ResponseRecorder {
	req := httptest.NewRequest(http.MethodGet, path, nil)
	req.SetPathValue("definitionId", authoringFixtureModuleID)
	req.Header.Set("Authorization", "Bearer "+token)
	rr := httptest.NewRecorder()
	AuthMiddleware(mustAuthority(furnitureTestSecret), server.Store)(handler).ServeHTTP(rr, req)
	return rr
}

type withheldAuthoringFixture struct {
	Comment     string          `json:"comment"`
	Definitions json.RawMessage `json:"definitions"`
	Request     json.RawMessage `json:"request"`
	Response    json.RawMessage `json:"response"`
}

// The plugin already installed in the stores and the web read these answers:
// their own parsers check the same file.
func TestSketchUpDrawsWithoutTheRecipe(t *testing.T) {
	server, store, token := withheldAuthoringServer(t)
	request := authoringFixtureRequest(authoringCatalogRevision(t, server), authoringResolveFurniture{FurnitureDefinitionID: authoringFixtureModuleID})
	resolve := func() (*httptest.ResponseRecorder, authoringResolveResponse) {
		rr := postAuthoringResolve(server, token, "", request)
		var body authoringResolveResponse
		if err := json.Unmarshal(rr.Body.Bytes(), &body); err != nil || rr.Code != http.StatusOK || body.Resolved == nil {
			t.Fatalf("status = %d: %s", rr.Code, rr.Body)
		}
		return rr, body
	}

	store.recipesWithheld = false
	_, full := resolve()
	if len(full.Resolved.Machining.Operations) == 0 || len(full.Resolved.Machining.DerivedHardwarePlacements) == 0 ||
		len(full.Resolved.Machining.JoineryStatuses) == 0 || len(full.NormalizedSnapshot.Relationships) == 0 ||
		len(full.NormalizedSnapshot.HardwarePlacements) != 3 || full.Resolved.Preflight.Status != "blocked" {
		t.Fatalf("the fixture must have a recipe to withhold: %+v", full.Resolved.Machining)
	}
	fullDefinitions := getWithheld(server, token, "/api/furniture/definitions", server.HandleFurnitureDefinitions)

	store.recipesWithheld = true
	rr, got := resolve()
	machining := got.Resolved.Machining
	if len(machining.Operations)+len(machining.DerivedHardwarePlacements)+len(machining.JoineryStatuses)+len(machining.HardwareProfileDemand) != 0 {
		t.Errorf("machining = %+v", machining)
	}
	if machining.ManufacturingFingerprint != full.Resolved.Machining.ManufacturingFingerprint || got.Resolved.Preflight.Status != "blocked" {
		t.Errorf("the server must resolve the same furniture: %+v", got.Resolved)
	}
	if len(got.NormalizedSnapshot.Relationships) != 0 || len(got.NormalizedSnapshot.HardwarePlacements) != 2 {
		t.Errorf("snapshot = %+v", got.NormalizedSnapshot)
	}
	want, _ := json.Marshal(full.Resolved.Layout)
	if drawn, _ := json.Marshal(got.Resolved.Layout); string(drawn) != string(want) {
		t.Errorf("the drawing changed:\n%s\n%s", drawn, want)
	}
	for _, issue := range got.Issues {
		if issue.Message != engine.WithheldRecipeIssueMessage || issue.Details != nil {
			t.Errorf("issue = %+v", issue)
		}
	}

	definitions := getWithheld(server, token, "/api/furniture/definitions", server.HandleFurnitureDefinitions)
	if definitions.Code != http.StatusOK || definitions.Header().Get("ETag") == fullDefinitions.Header().Get("ETag") {
		t.Errorf("definitions = %d %q", definitions.Code, definitions.Header().Get("ETag"))
	}
	if !strings.Contains(fullDefinitions.Body.String(), "startMarginMm") || !strings.Contains(fullDefinitions.Body.String(), "shelf-support") {
		t.Fatal("the definitions must have a joint to withhold")
	}
	layout := getWithheld(server, token, "/api/furniture/definitions/x/layout", server.HandleFurnitureDefinitionLayout)
	if layout.Code != http.StatusOK {
		t.Errorf("layout = %d %s", layout.Code, layout.Body)
	}
	for name, body := range map[string]string{"definitions": definitions.Body.String(), "layout": layout.Body.String(), "resolve": rr.Body.String()} {
		for _, secret := range []string{"startMarginMm", "maxSpacingMm", "shelf-support", "relationshipId", "\"holes\"", "Formula"} {
			if strings.Contains(body, secret) {
				t.Errorf("%s carries %q", name, secret)
			}
		}
	}

	sent, _ := json.Marshal(request)
	fixture, err := json.MarshalIndent(withheldAuthoringFixture{
		Comment:     "#454 — what SketchUp reads in a store without recipes. Written by the server: UPDATE_WITHHELD_RECIPES_CONTRACT=1 go test ./internal/api -run TestSketchUpDrawsWithoutTheRecipe",
		Definitions: definitions.Body.Bytes(), Request: sent, Response: rr.Body.Bytes(),
	}, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	fixture = append(fixture, '\n')
	if os.Getenv("UPDATE_WITHHELD_RECIPES_CONTRACT") != "" {
		if err := os.WriteFile(withheldAuthoringContract, fixture, 0o644); err != nil {
			t.Fatal(err)
		}
	}
	if recorded, err := os.ReadFile(withheldAuthoringContract); err != nil || string(recorded) != string(fixture) {
		t.Errorf("%s is out of date (%v)", withheldAuthoringContract, err)
	}
}

// What the client sends comes back as it sent it, without the pattern that the
// factory adds to it.
func TestSketchUpReadsBackOnlyItsOwnRelationships(t *testing.T) {
	spacing := 150.0
	sent := engine.AuthoringRelationship{RelationshipID: "mine", Kind: "floor-side", Parameters: map[string]any{"note": "x"}}
	requested := engine.CloneRelationshipIntents([]engine.AuthoringRelationship{sent, {RelationshipID: "pruned"}})
	sent.Parameters["maxSpacingMm"] = spacing
	sent.Recipes = []engine.ContactOperationRecipe{{RecipeID: "SECRETO"}}
	result := &engine.AuthoringResolveResult{Normalized: engine.NormalizedAuthoringIntent{
		Relationships: []engine.AuthoringRelationship{sent, {RelationshipID: "parameter-floorJoints-1"}}}}
	engine.WithholdAuthoringRecipe(result, requested)
	raw, _ := json.Marshal(result.Normalized.Relationships)
	if len(result.Normalized.Relationships) != 1 || strings.Contains(string(raw), "maxSpacingMm") || strings.Contains(string(raw), "SECRETO") {
		t.Errorf("relationships = %s", raw)
	}
}

func TestSketchUpGetsNothingWithoutKnowing(t *testing.T) {
	server, store, token := withheldAuthoringServer(t)
	request := authoringFixtureRequest(authoringCatalogRevision(t, server), authoringResolveFurniture{FurnitureDefinitionID: authoringFixtureModuleID})
	store.recipesWithheldErr = errors.New("down")
	for name, rr := range map[string]*httptest.ResponseRecorder{
		"definitions": getWithheld(server, token, "/api/furniture/definitions", server.HandleFurnitureDefinitions),
		"layout":      getWithheld(server, token, "/api/furniture/definitions/x/layout", server.HandleFurnitureDefinitionLayout),
		"resolve":     postAuthoringResolve(server, token, "", request),
	} {
		if rr.Code != http.StatusInternalServerError {
			t.Errorf("%s = %d", name, rr.Code)
		}
	}
}

func TestStoreWithoutRecipesHasNoAuthoringPreview(t *testing.T) {
	server, _, token := withheldAuthoringServer(t)
	req := httptest.NewRequest(http.MethodPost, "/api/furniture/authoring/preview", strings.NewReader(`{}`))
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Content-Type", "application/json")
	rr := httptest.NewRecorder()
	AuthMiddleware(mustAuthority(furnitureTestSecret), server.Store)(http.HandlerFunc(server.HandleFurnitureAuthoringPreview)).ServeHTTP(rr, req)
	if rr.Code != http.StatusForbidden || !strings.Contains(rr.Body.String(), "fábrica") {
		t.Errorf("%d %s", rr.Code, rr.Body)
	}
}

func TestBrokenRecipeIsNotQuotedToAStore(t *testing.T) {
	server, store, token := withheldAuthoringServer(t)
	for i := range store.listComponents {
		store.listComponents[i].LengthFormula = "PW -"
	}
	rr := getWithheld(server, token, "/api/furniture/definitions/x/layout", server.HandleFurnitureDefinitionLayout)
	if rr.Code != http.StatusUnprocessableEntity || !strings.Contains(rr.Body.String(), "tu fábrica") || strings.Contains(rr.Body.String(), "PW") {
		t.Errorf("%d %s", rr.Code, rr.Body)
	}
}
