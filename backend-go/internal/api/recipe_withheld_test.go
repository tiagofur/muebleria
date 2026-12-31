package api

import (
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/tiagofur/muebles-backend/internal/domain"
)

// #454 — a store that sees the furniture of its factory without the recipe.

func withheldRecipeStore() *stubStore {
	catalog := furniturePreviewCatalog()
	catalog.Agregados = []domain.Agregado{{ID: "agr", Code: "AGR", Name: "Cajón", Active: true, Components: []domain.ComponentInstance{{ComponentID: "bad", Quantity: 1}}}}
	catalog.Hardware = []domain.Hardware{withheldHardware()}
	hardware := withheldHardware()
	return &stubStore{
		getUserByEmail:  &domain.User{ID: "u-1", Email: "store@test"},
		getOrgByID:      &domain.Organization{ID: "store", LibraryType: domain.LibraryTypeCustom},
		catalogOverride: catalog, listHardwares: catalog.Hardware, hardwareReturnedByID: &hardware,
		recipesWithheld: true,
	}
}

func withheldHardware() domain.Hardware {
	return domain.Hardware{ID: "hw", Code: "HW", Name: "Bisagra", Unit: "piece", Active: true, Version: 1,
		Machining: &domain.HardwareMachiningProfile{Parts: []domain.HardwareMachiningPart{{ID: "cup", Role: "SECRETO"}}}}
}

type withheldRoute struct {
	name, method, id string
	handler          func(*Server) http.HandlerFunc
}

func callWithheld(store *stubStore, route withheldRoute, body string) *httptest.ResponseRecorder {
	req := withClaims(httptest.NewRequest(route.method, "/x", strings.NewReader(body)), "u-1", string(domain.RoleAdmin))
	req.SetPathValue("id", route.id)
	req.Header.Set("If-Match", `"v1"`)
	rr := httptest.NewRecorder()
	route.handler(&Server{Store: store})(rr, req)
	return rr
}

var withheldReads = []withheldRoute{
	{"modules", http.MethodGet, "", func(s *Server) http.HandlerFunc { return s.HandleModules }},
	{"module", http.MethodGet, "ok", func(s *Server) http.HandlerFunc { return s.HandleModuleByID }},
	{"structures", http.MethodGet, "", func(s *Server) http.HandlerFunc { return s.HandleStructures }},
	{"structure", http.MethodGet, "st", func(s *Server) http.HandlerFunc { return s.HandleStructureByID }},
	{"components", http.MethodGet, "", func(s *Server) http.HandlerFunc { return s.HandleComponents }},
	{"component", http.MethodGet, "bad", func(s *Server) http.HandlerFunc { return s.HandleComponentByID }},
	{"agregados", http.MethodGet, "", func(s *Server) http.HandlerFunc { return s.HandleAgregados }},
	{"agregado", http.MethodGet, "agr", func(s *Server) http.HandlerFunc { return s.HandleAgregadoByID }},
	{"hardware list", http.MethodGet, "", func(s *Server) http.HandlerFunc { return s.HandleHardwares }},
	{"hardware", http.MethodGet, "hw", func(s *Server) http.HandlerFunc { return s.HandleHardwareByID }},
	{"hardware profiles", http.MethodGet, "", func(s *Server) http.HandlerFunc { return s.HandleHardwareProfiles }},
	{"hardware profile", http.MethodGet, "p", func(s *Server) http.HandlerFunc { return s.HandleHardwareProfileByID }},
	{"side assignments", http.MethodGet, "bad", func(s *Server) http.HandlerFunc { return s.HandleComponentSideAssignments }},
}

func TestStoreWithoutRecipesReadsNone(t *testing.T) {
	refused := map[string]int{"component": http.StatusNotFound, "hardware profile": http.StatusForbidden, "side assignments": http.StatusForbidden}
	for _, route := range withheldReads {
		t.Run(route.name, func(t *testing.T) {
			rr := callWithheld(withheldRecipeStore(), route, "")
			want := http.StatusOK
			if status, ok := refused[route.name]; ok {
				want = status
			}
			if rr.Code != want {
				t.Fatalf("status = %d, want %d: %s", rr.Code, want, rr.Body)
			}
			for _, secret := range []string{"SECRETO", "componentId", "formula", "quantity"} {
				if strings.Contains(rr.Body.String(), secret) {
					t.Errorf("the answer carries %q: %s", secret, rr.Body)
				}
			}
			// Not knowing is not a permission to deliver them.
			blind := withheldRecipeStore()
			blind.recipesWithheld, blind.recipesWithheldErr = false, errors.New("down")
			if rr := callWithheld(blind, route, ""); rr.Code != http.StatusInternalServerError {
				t.Errorf("without knowing: status = %d", rr.Code)
			}
		})
	}
}

func TestWorkshopWithItsRecipesReadsThem(t *testing.T) {
	store := withheldRecipeStore()
	store.recipesWithheld = false
	for _, name := range []string{"modules", "hardware list", "hardware"} {
		for _, route := range withheldReads {
			if route.name != name {
				continue
			}
			rr := callWithheld(store, route, "")
			if rr.Code != http.StatusOK || strings.Contains(rr.Body.String(), "recipe_withheld") ||
				!strings.Contains(rr.Body.String(), "componentId") && !strings.Contains(rr.Body.String(), "SECRETO") {
				t.Errorf("%s: %d %s", name, rr.Code, rr.Body)
			}
		}
	}
}

func TestStoreWithoutRecipesWritesNone(t *testing.T) {
	for _, route := range []withheldRoute{
		{"create module", http.MethodPost, "", func(s *Server) http.HandlerFunc { return s.HandleModules }},
		{"update module", http.MethodPut, "ok", func(s *Server) http.HandlerFunc { return s.HandleModuleByID }},
		{"update structure", http.MethodPut, "st", func(s *Server) http.HandlerFunc { return s.HandleStructureByID }},
		{"update component", http.MethodPut, "good", func(s *Server) http.HandlerFunc { return s.HandleComponentByID }},
		{"update agregado", http.MethodPut, "agr", func(s *Server) http.HandlerFunc { return s.HandleAgregadoByID }},
		{"simulate agregado", http.MethodPost, "agr", func(s *Server) http.HandlerFunc { return s.HandleAgregadoRecipeSimulation }},
		{"create hardware profile", http.MethodPost, "", func(s *Server) http.HandlerFunc { return s.HandleHardwareProfiles }},
	} {
		if rr := callWithheld(withheldRecipeStore(), route, `{}`); rr.Code != http.StatusForbidden || !strings.Contains(rr.Body.String(), "fábrica") {
			t.Errorf("%s: %d %s", route.name, rr.Code, rr.Body)
		}
	}
}

func TestStoreWithoutRecipesKeepsTheDrillingItNeverSaw(t *testing.T) {
	store := withheldRecipeStore()
	rr := callWithheld(store, withheldRoute{"", http.MethodPut, "hw", func(s *Server) http.HandlerFunc { return s.HandleHardwareByID }},
		`{"code":"HW","name":"Bisagra nueva","unit":"piece","active":true,"machining":null}`)
	if rr.Code != http.StatusOK || strings.Contains(rr.Body.String(), "SECRETO") {
		t.Fatalf("%d %s", rr.Code, rr.Body)
	}
	saved := store.updateHardwareReceived
	if saved == nil || saved.Name != "Bisagra nueva" || saved.Machining == nil || saved.Machining.Parts[0].Role != "SECRETO" {
		t.Errorf("saved = %+v", saved)
	}
}
