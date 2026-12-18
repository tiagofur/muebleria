package api

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// #1833 M12: POST /api/seed never runs in a production deployment, whatever
// the caller's role.
func TestHandleSeed_RefusedInProduction(t *testing.T) {
	srv := &Server{Store: &stubStore{}, Production: true}
	req := withClaims(httptest.NewRequest(http.MethodPost, "/api/seed", nil), "admin-1", "admin")
	rr := httptest.NewRecorder()
	srv.HandleSeed(rr, req)
	if rr.Code != http.StatusForbidden {
		t.Fatalf("seed in production: %d %s", rr.Code, rr.Body.String())
	}
	if !strings.Contains(rr.Body.String(), "producción") {
		t.Fatalf("the refusal must say why: %s", rr.Body.String())
	}
}
