package pilotreadiness

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"
)

// #1832 (A4) over the real router and PostgreSQL: two saves that both edited
// the same aggregate revision — the first wins, the second gets a typed 412
// and writes nothing.
func TestPilotReadiness_ProjectSaveRejectsStaleRevision(t *testing.T) {
	admin := fx.a.admin.token
	path := "/api/projects/" + fx.a.project.id

	status, raw := fx.do(t, http.MethodGet, path, admin, nil)
	if status != http.StatusOK {
		t.Fatalf("GET project: %d %s", status, truncate(raw))
	}
	var project map[string]any
	if err := json.Unmarshal(raw, &project); err != nil {
		t.Fatal(err)
	}
	revision, ok := project["aggregate_revision"].(float64)
	if !ok || revision < 1 {
		t.Fatalf("GET must expose aggregate_revision >= 1, got %v", project["aggregate_revision"])
	}

	first := cloneJSON(t, project)
	first["name"] = "Primer editor"
	first["expected_aggregate_revision"] = revision
	status, raw = fx.do(t, http.MethodPut, path, admin, first)
	if status != http.StatusOK {
		t.Fatalf("first save: %d %s", status, truncate(raw))
	}
	var saved map[string]any
	if err := json.Unmarshal(raw, &saved); err != nil {
		t.Fatal(err)
	}
	if saved["aggregate_revision"] != revision+1 {
		t.Fatalf("the save must answer the new revision %v, got %v", revision+1, saved["aggregate_revision"])
	}

	second := cloneJSON(t, project)
	second["name"] = "Segundo editor"
	second["expected_aggregate_revision"] = revision
	status, raw = fx.do(t, http.MethodPut, path, admin, second)
	if status != http.StatusPreconditionFailed || !strings.Contains(string(raw), "VERSION_CONFLICT") {
		t.Fatalf("stale save: want 412 VERSION_CONFLICT, got %d %s", status, truncate(raw))
	}

	status, raw = fx.do(t, http.MethodGet, path, admin, nil)
	if status != http.StatusOK {
		t.Fatalf("readback: %d", status)
	}
	var after map[string]any
	if err := json.Unmarshal(raw, &after); err != nil {
		t.Fatal(err)
	}
	if after["name"] != "Primer editor" || after["aggregate_revision"] != revision+1 {
		t.Fatalf("the stale save must not write: name=%v revision=%v", after["name"], after["aggregate_revision"])
	}
}

func cloneJSON(t *testing.T, in map[string]any) map[string]any {
	t.Helper()
	raw, err := json.Marshal(in)
	if err != nil {
		t.Fatal(err)
	}
	var out map[string]any
	if err := json.Unmarshal(raw, &out); err != nil {
		t.Fatal(err)
	}
	return out
}
