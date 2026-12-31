package api

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/tiagofur/muebles-backend/internal/domain"
)

// #454 — the 3D view the server draws for a workshop that has no recipe.

func furniturePreviewCatalog() *domain.Catalog {
	board := func(id, name string, placement domain.ComponentPlacement, length, width string) domain.Component {
		return domain.Component{ID: id, Code: strings.ToUpper(id), Name: name, Placement: placement, GeometryKind: "rectangular_board",
			LengthMm: 1, WidthMm: 1, ThicknessMm: 18, LengthFormula: length, WidthFormula: width, OptionRoles: []string{"CUERPO"}, Active: true}
	}
	return &domain.Catalog{
		Materials:  []domain.MaterialBoard{{ID: "mat", Code: "MAT", Name: "Roble", ThicknessMm: 18, Active: true, GrainDefault: true}},
		Components: []domain.Component{board("good", "Entrepaño", domain.PlacementInterno, "PW-37", "PD-21"), board("bad", "Rota", domain.PlacementInterno, "PW-SECRETO", "PD")},
		Structures: []domain.Structure{{ID: "st", Code: "ST", Name: "Cuerpo", Active: true}},
		Modules: []domain.Module{
			{ID: "ok", Code: "OK", Name: "Bien", StructureID: "st", WidthMm: 600, HeightMm: 720, DepthMm: 560, Components: []domain.ComponentInstance{{ComponentID: "good", Quantity: 1}}},
			{ID: "broken", Code: "BR", Name: "Mal", StructureID: "st", WidthMm: 600, HeightMm: 720, DepthMm: 560, Components: []domain.ComponentInstance{{ComponentID: "bad", Quantity: 1}}},
		},
	}
}

func furniturePreviewStore() *stubStore {
	return &stubStore{getUserByEmail: &domain.User{ID: "seller", Email: "seller@test"}, catalogOverride: furniturePreviewCatalog()}
}

func postFurniturePreviews(store *stubStore, body string) *httptest.ResponseRecorder {
	req := withClaims(httptest.NewRequest(http.MethodPost, "/api/furniture/previews", strings.NewReader(body)), "seller", string(domain.RoleVendedor))
	rr := httptest.NewRecorder()
	(&Server{Store: store}).HandleFurniturePreviews(rr, req)
	return rr
}

func TestFurniturePreviewsAnswerInOrderWithoutTheRecipe(t *testing.T) {
	store := furniturePreviewStore()
	rr := postFurniturePreviews(store, `{"items":[
		{"furnitureDefinitionId":"broken","optionChoices":{"CUERPO":"mat"}},
		{"furnitureDefinitionId":"gone","optionChoices":{}},
		{"furnitureDefinitionId":"ok","optionChoices":{"CUERPO":"mat"},"customDims":{"widthMm":800,"heightMm":720,"depthMm":560},"baseMode":"legs","baseClearanceMm":120}
	]}`)
	if rr.Code != http.StatusOK {
		t.Fatalf("status = %d: %s", rr.Code, rr.Body)
	}
	raw := rr.Body.String()
	for _, secret := range []string{"SECRETO", "PW-37", "PD-21", "ormula", "edge", "kit", "quantity"} {
		if strings.Contains(raw, secret) {
			t.Errorf("the preview carries %q: %s", secret, raw)
		}
	}
	var out struct {
		Items []furniturePreviewItemResponse `json:"items"`
	}
	if err := json.Unmarshal([]byte(raw), &out); err != nil {
		t.Fatal(err)
	}
	if len(out.Items) != 3 {
		t.Fatalf("items = %d, want 3", len(out.Items))
	}
	for i := range 2 {
		if out.Items[i].Preview != nil || out.Items[i].Error == "" {
			t.Errorf("item %d = %+v, want only a reason", i, out.Items[i])
		}
	}
	p := out.Items[2].Preview
	if p == nil || len(p.Boards) != 1 {
		t.Fatalf("resolved item = %+v", out.Items[2])
	}
	if b := p.Boards[0]; b.LengthMm != 763 || b.WidthMm != 539 || b.MaterialID != "mat" || !b.Grain || b.Name != "Entrepaño" {
		t.Errorf("board = %+v", b)
	}
	if p.WidthMm != 800 || p.BaseMode != "legs" || p.BaseClearanceMm != 120 {
		t.Errorf("preview = %+v", p)
	}
}

func TestFurniturePreviewsRejectBadRequests(t *testing.T) {
	many := `{"items":[` + strings.TrimSuffix(strings.Repeat(`{"furnitureDefinitionId":"ok","optionChoices":{}},`, 201), ",") + `]}`
	for name, body := range map[string]string{
		"empty":         `{"items":[]}`,
		"too many":      many,
		"unknown field": `{"items":[{"furnitureDefinitionId":"ok","optionChoices":{},"organizationId":"other"}]}`,
		"zero size":     `{"items":[{"furnitureDefinitionId":"ok","optionChoices":{},"customDims":{"widthMm":0,"heightMm":1,"depthMm":1}}]}`,
		"trailing":      `{"items":[{"furnitureDefinitionId":"ok","optionChoices":{}}]} {}`,
	} {
		if rr := postFurniturePreviews(furniturePreviewStore(), body); rr.Code != http.StatusBadRequest {
			t.Errorf("%s: status = %d, want 400", name, rr.Code)
		}
	}
}

func TestFurniturePreviewsAreNotForTheExtension(t *testing.T) {
	if extensionClientMayAccess(http.MethodPost, "/api/furniture/previews") {
		t.Fatal("the SketchUp credential must stay denied by default")
	}
}

// A store that a factory creates has no license of its own: it draws anyway.
func TestFurniturePreviewsNeedNoLicense(t *testing.T) {
	store := furniturePreviewStore()
	expired := time.Now().Add(-time.Hour)
	store.orgLicenseExpiresAt = &expired
	if rr := postFurniturePreviews(store, `{"items":[{"furnitureDefinitionId":"ok","optionChoices":{"CUERPO":"mat"}}]}`); rr.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", rr.Code)
	}
}
