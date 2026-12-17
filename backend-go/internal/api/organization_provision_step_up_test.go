package api

// #1830 A2: platform provisioning on POST /api/organizations needs a fresh
// platform_admin step-up; factory self-service on the same route does not.

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	openapi "github.com/tiagofur/muebles-backend/internal/api/openapi/generated"
	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/storage"
)

func TestRequirePlatformProvisioningStepUp(t *testing.T) {
	const selfService = `{"name":"Tienda Centro","type":"store","license_plan":"none"}`
	const platform = `{"name":"Nueva","type":"factory","license_plan":"none","bootstrap_admin_user_id":"00000000-0000-0000-0000-000000000001"}`
	cases := []struct {
		name          string
		platformAdmin bool
		orgID         string
		body          string
		freshness     storage.MFAStepUpFreshness
		wantNext      bool
		wantCode      openapi.ApiErrorCode
	}{
		{name: "factory admin self-service passes", platformAdmin: false, orgID: "org-1", body: selfService, wantNext: true},
		{name: "platform admin using factory self-service passes", platformAdmin: true, orgID: "org-1", body: selfService, wantNext: true},
		{name: "platform admin choosing a bootstrap admin needs step-up", platformAdmin: true, orgID: "org-1", body: platform, wantCode: openapi.ApiErrorCodeStepUpRequired},
		{name: "org-less platform admin needs step-up", platformAdmin: true, orgID: "", body: selfService, wantCode: openapi.ApiErrorCodeStepUpRequired},
		{name: "clone_catalog_from needs step-up", platformAdmin: true, orgID: "org-1", body: `{"name":"X","type":"factory","license_plan":"none","clone_catalog_from":"victim"}`, wantCode: openapi.ApiErrorCodeStepUpRequired},
		{name: "unparseable platform-admin body fails closed", platformAdmin: true, orgID: "org-1", body: selfService + `{"bootstrap_admin_user_id":"x"}`, wantCode: openapi.ApiErrorCodeStepUpRequired},
		{name: "expired grant is typed", platformAdmin: true, orgID: "org-1", body: platform, freshness: storage.MFAStepUpFreshness{Expired: true}, wantCode: openapi.ApiErrorCodeStepUpExpired},
		{name: "fresh grant reaches the command with the body intact", platformAdmin: true, orgID: "org-1", body: platform, freshness: storage.MFAStepUpFreshness{Valid: true}, wantNext: true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			store := &stubStore{mfaEnabledFactors: 1, mfaStepUpFreshness: tc.freshness}
			srv := stepUpTestServer(store)
			var reached bool
			var seenBody string
			next := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				reached = true
				raw, _ := io.ReadAll(r.Body)
				seenBody = string(raw)
				w.WriteHeader(http.StatusCreated)
			})
			req := withClaims(httptest.NewRequest(http.MethodPost, "/api/organizations", strings.NewReader(tc.body)), "u-platform", string(domain.RoleAdmin))
			claims := claimsFromRequest(req)
			claims.PlatformAdmin = tc.platformAdmin
			claims.OrgID = tc.orgID
			claims.Sid = "sid-1"
			rec := httptest.NewRecorder()
			srv.RequirePlatformProvisioningStepUp(next).ServeHTTP(rec, req)

			if reached != tc.wantNext {
				t.Fatalf("reached next = %v, want %v (status=%d body=%s)", reached, tc.wantNext, rec.Code, rec.Body.String())
			}
			if tc.wantNext {
				if seenBody != tc.body {
					t.Fatalf("the command must see the original body, got %q", seenBody)
				}
				return
			}
			if rec.Code != http.StatusForbidden {
				t.Fatalf("status = %d, want 403 (body=%s)", rec.Code, rec.Body.String())
			}
			payload := decodeStepUpError(t, rec)
			if payload.Code != tc.wantCode || payload.Details["scope"] != domain.StepUpScopePlatformAdmin {
				t.Fatalf("refusal = %s %v, want %s with scope platform_admin", payload.Code, payload.Details, tc.wantCode)
			}
		})
	}
}
