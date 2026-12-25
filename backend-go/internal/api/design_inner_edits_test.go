package api

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/tiagofur/muebles-backend/internal/domain"
)

func putInnerEdits(t *testing.T, fragment string) (*httptest.ResponseRecorder, *stubStore) {
	t.Helper()
	store := &stubStore{}
	body := `{"expected_working_version":"2026-09-21T00:00:00.000000Z","items":[{
		"furniture_instance_id":"51000000-0000-0000-0000-0000000000f1",
		"parameters":{},"material_choices":{}` + fragment + `}]}`
	rr := httptest.NewRecorder()
	(&Server{Store: store}).HandleDesignWorkingCopy(rr,
		designRequest(http.MethodPut, "/api/designs/"+designTestDesignID+"/working-copy", body, string(domain.RoleAdmin)))
	return rr, store
}

func TestWorkingCopyInnerEditsReachTheCommand(t *testing.T) {
	rr, store := putInnerEdits(t, `,"inner_edits":{
		"components":{"mod-shelf":[{"component_instance_id":"s1","position_mm":[null,null,520]},{"component_instance_id":"s2"}],"mod-rail":[]},
		"hardware":{"hp-1":{"catalog_hardware_id":"hw-2","offset_mm":[1,2]}}}`)
	if rr.Code != http.StatusOK {
		t.Fatalf("status = %d: %s", rr.Code, rr.Body.String())
	}
	edits := store.updateDesignWorkingCopyCmd.Items[0].InnerEdits
	shelves := edits.Components["mod-shelf"]
	if len(shelves) != 2 || shelves[0].PositionMm[0] != nil || *shelves[0].PositionMm[2] != 520 || shelves[1].PositionMm != nil {
		t.Fatalf("components = %+v", shelves)
	}
	if rail, present := edits.Components["mod-rail"]; !present || len(rail) != 0 {
		t.Fatalf("an empty set (all removed) must reach the command: %+v", edits.Components)
	}
	if change := edits.Hardware["hp-1"]; change.CatalogHardwareID != "hw-2" || *change.OffsetMm != [2]float64{1, 2} {
		t.Fatalf("hardware = %+v", change)
	}

	// The read side carries exactly what was written.
	raw, err := json.Marshal(toDesignWorkingCopyItemDTO(domain.DesignWorkingItem{InnerEdits: edits}).InnerEdits)
	if err != nil {
		t.Fatal(err)
	}
	want := `{"components":{"mod-rail":[],"mod-shelf":[{"component_instance_id":"s1","position_mm":[null,null,520]},{"component_instance_id":"s2"}]},"hardware":{"hp-1":{"catalog_hardware_id":"hw-2","offset_mm":[1,2]}}}`
	if string(raw) != want {
		t.Fatalf("read back = %s\nwant        %s", raw, want)
	}
	if toDesignRevisionItemDTO(domain.DesignRevisionItem{InnerEdits: edits}).InnerEdits == nil {
		t.Fatal("the revision item must expose the frozen edits")
	}
}

func TestWorkingCopyInnerEditsAbsentKeepsAndEmptyClears(t *testing.T) {
	_, store := putInnerEdits(t, "")
	if store.updateDesignWorkingCopyCmd.Items[0].InnerEdits != nil {
		t.Fatal("an omitted field must stay nil (keeps the stored edits)")
	}
	_, store = putInnerEdits(t, `,"inner_edits":{}`)
	if edits := store.updateDesignWorkingCopyCmd.Items[0].InnerEdits; edits == nil || !edits.IsEmpty() {
		t.Fatalf("{} must be an explicit clear, got %+v", edits)
	}
}

func TestWorkingCopyInnerEditsRejectsMalformed(t *testing.T) {
	for name, edits := range map[string]string{
		"two coordinates": `{"components":{"m":[{"component_instance_id":"s","position_mm":[1,2]}]}}`,
		"one offset":      `{"hardware":{"h":{"offset_mm":[1]}}}`,
		"duplicate id":    `{"components":{"m":[{"component_instance_id":"s"},{"component_instance_id":"s"}]}}`,
		"no change":       `{"hardware":{"h":{}}}`,
	} {
		rr, store := putInnerEdits(t, `,"inner_edits":`+edits)
		if rr.Code != http.StatusBadRequest || store.updateDesignWorkingCopyCmd != nil {
			t.Errorf("%s: status = %d, command = %+v", name, rr.Code, store.updateDesignWorkingCopyCmd)
		}
	}
}
