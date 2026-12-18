package api

import (
	"bytes"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// #1831 M14 — every handler that decodes JSON with its own error mapping
// still bounds the body: an oversized payload is a 413, never read whole.
func TestOversizedJSONBodiesAre413(t *testing.T) {
	const (
		uuidA = "11111111-1111-4111-8111-111111111111"
		uuidB = "22222222-2222-4222-8222-222222222222"
		org   = "33333333-3333-4333-8333-333333333333"
	)
	huge := `{"note":"` + strings.Repeat("x", maxJSONBodyBytes+1024) + `"}`
	srv := &Server{Store: &stubStore{}}
	cases := []struct {
		name    string
		method  string
		handler http.HandlerFunc
		path    map[string]string
	}{
		{"reconciliation", http.MethodPost, srv.HandleProjectReconciliation, map[string]string{"projectId": uuidA}},
		{"furniture workspace", http.MethodPost, srv.HandleProjectFurnitureWorkspace, map[string]string{"projectId": uuidA}},
		{"overlay create", http.MethodPost, srv.HandleCreateLibraryOverlay, nil},
		{"overlay update", http.MethodPatch, srv.HandleUpdateLibraryOverlay, map[string]string{"id": uuidA}},
		{"overlay rebase", http.MethodPost, srv.HandleRebaseLibraryOverlay, map[string]string{"id": uuidA}},
		{"overlay conflict", http.MethodPost, srv.HandleResolveLibraryOverlayConflict, map[string]string{"id": uuidA, "conflictId": uuidB}},
		{"release preflight", http.MethodPost, srv.HandleDesignRevisionPreflight, map[string]string{"designId": uuidA, "revisionId": uuidB}},
		{"hardware-assets:validate", http.MethodPost, srv.HandleHardwareAssetRevisionValidate, map[string]string{"assetId": uuidA, "revisionId": uuidB}},
		{"project events", http.MethodPost, srv.HandleProjectEvents, map[string]string{"id": uuidA}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequest(tc.method, "/x", bytes.NewReader([]byte(huge)))
			req.Header.Set("Content-Type", "application/json")
			for k, v := range tc.path {
				req.SetPathValue(k, v)
			}
			req = withOrgClaims(req, "u1", org, "admin")
			rr := httptest.NewRecorder()
			tc.handler(rr, req)
			if rr.Code != http.StatusRequestEntityTooLarge {
				t.Fatalf("want 413, got %d: %.200s", rr.Code, rr.Body.String())
			}
		})
	}
}
