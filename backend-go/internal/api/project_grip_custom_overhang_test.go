package api

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/tiagofur/muebles-backend/internal/domain"
)

// #1585 — the PUT /projects/{id}/grip/furniture shape check: a rebase that is
// not a whole number > 0 is a 422 GRIP_OVERHANG_INVALID before anything is
// written (the stub store fails the test if the handler reaches it).
func TestProjectFurnitureGrip_OwnOverhangShape_1585(t *testing.T) {
	const projectID = "33333333-3333-4333-8333-333333333333"
	const instanceID = "55555555-5555-4555-8555-555555555555"
	for _, value := range []string{"0", "-5", "22.5"} {
		body := `{"overrides":[{"furnitureInstanceId":"` + instanceID + `","overhangMm":` + value + `}]}`
		req := withClaims(httptest.NewRequest(http.MethodPut, "/api/projects/"+projectID+"/grip/furniture", strings.NewReader(body)), "user-1", string(domain.RoleAdmin))
		req.SetPathValue("projectId", projectID)
		req.Header.Set("If-Match", `"v3"`)
		rec := httptest.NewRecorder()
		(&Server{Store: &stubStore{}}).HandleProjectFurnitureGrip(rec, req)
		if rec.Code != http.StatusUnprocessableEntity || !strings.Contains(rec.Body.String(), "GRIP_OVERHANG_INVALID") {
			t.Fatalf("overhangMm %s: status %d body %s, want 422 GRIP_OVERHANG_INVALID", value, rec.Code, rec.Body.String())
		}
	}
}
