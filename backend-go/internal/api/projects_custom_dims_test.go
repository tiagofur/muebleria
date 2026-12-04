package api

// #1704: the web now sends each item's own measures (custom_dims). The API
// accepts a complete positive triple, decodes it into the item, and rejects a
// partial or zero measure with 400 before it can price a degenerate box.

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/tiagofur/muebles-backend/internal/domain"
)

func TestProjectPayloadCustomDims_1704(t *testing.T) {
	const moduleID = "52000000-0000-0000-0000-0000000000c1"
	const customerID = "30000000-0000-0000-0000-00000000000a"

	var decoded domain.Project
	body := `{"customer_id":"` + customerID + `","items":[{"module_id":"` + moduleID + `","quantity":1,"custom_dims":{"widthMm":600,"heightMm":2100,"depthMm":560}}]}`
	if err := json.Unmarshal([]byte(body), &decoded); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if got := decoded.Items[0].CustomDims; got == nil || *got != (domain.ItemCustomDims{WidthMm: 600, HeightMm: 2100, DepthMm: 560}) {
		t.Fatalf("custom_dims must decode into the item, got %+v", got)
	}
	rec := httptest.NewRecorder()
	if !validateProjectPayloadRequiredIDs(rec, &decoded, false) {
		t.Fatalf("a complete positive measure must be accepted, got %d %s", rec.Code, rec.Body.String())
	}

	for name, dims := range map[string]domain.ItemCustomDims{
		"alto en cero":         {WidthMm: 600, HeightMm: 0, DepthMm: 560},
		"profundidad negativa": {WidthMm: 600, HeightMm: 2100, DepthMm: -1},
		"vacío":                {},
	} {
		d := dims
		p := &domain.Project{CustomerID: customerID, Items: []domain.ProjectItem{{ModuleID: moduleID, CustomDims: &d}}}
		rec := httptest.NewRecorder()
		if validateProjectPayloadRequiredIDs(rec, p, false) || rec.Code != http.StatusBadRequest {
			t.Fatalf("%s: must be rejected with 400, got %d", name, rec.Code)
		}
		if !strings.Contains(rec.Body.String(), "medidas a medida") {
			t.Fatalf("%s: the reason must name the measure, got %s", name, rec.Body.String())
		}
	}
}
