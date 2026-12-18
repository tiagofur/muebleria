package api

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/tiagofur/muebles-backend/internal/auth"
	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/storage"
)

// #1830 M3: the organization-admin device directory reuses the session
// revocation capability, projects the server-owned lifecycle and maps the
// database confinement to a 403 with an explanation.
func TestMembershipDevicesCapabilityLifecycleAndConfinement(t *testing.T) {
	organizationID := "c0000000-0000-0000-0000-000000000001"
	membershipID := "d0000000-0000-0000-0000-000000000001"
	targetUserID := "a0000000-0000-0000-0000-000000000002"
	deviceID := "e0000000-0000-0000-0000-000000000001"
	team := []storage.OrgTeamMember{{MembershipID: membershipID, UserID: targetUserID, Roles: []domain.UserRole{domain.RoleVendedor}, Status: domain.MembershipStatusActive}}
	server, capabilityStore := teamCapabilityServer(domain.OrganizationTypeFactory, team)
	capabilityStore.stubStore.getOrgByID.ID = organizationID
	lastSeen := time.Now().Add(-auth.DeviceIdleTTL - time.Hour)
	capabilityStore.stubStore.membershipDevices = []storage.MembershipDeviceEntry{
		{ID: deviceID, UserID: targetUserID, ClientType: "sketchup", DisplayName: "PC taller", CreatedAt: lastSeen.Add(-time.Hour), LastSeenAt: &lastSeen, Revocable: true},
	}

	adminClaims := &auth.Claims{UserID: directoryAPIUser, OrgID: organizationID, Roles: []string{string(domain.RoleAdmin)}}
	list := directoryClaimsRequest(http.MethodGet, "/api/org/memberships/"+membershipID+"/devices", adminClaims, "")
	list.SetPathValue("membershipId", membershipID)
	listRecorder := httptest.NewRecorder()
	server.HandleListMembershipDevices(listRecorder, list)
	if listRecorder.Code != http.StatusOK {
		t.Fatalf("admin list status=%d body=%s", listRecorder.Code, listRecorder.Body.String())
	}
	var directory struct {
		Devices []struct {
			ID        string  `json:"id"`
			Status    string  `json:"status"`
			ExpiresAt *string `json:"expires_at"`
			Revocable bool    `json:"revocable"`
		} `json:"devices"`
	}
	if err := json.Unmarshal(listRecorder.Body.Bytes(), &directory); err != nil {
		t.Fatal(err)
	}
	if len(directory.Devices) != 1 || directory.Devices[0].Status != domain.DeviceStatusExpired || directory.Devices[0].ExpiresAt == nil || !directory.Devices[0].Revocable {
		t.Fatalf("directory = %s, want one expired, revocable device with its idle expiry", listRecorder.Body.String())
	}

	sellerClaims := &auth.Claims{UserID: "seller", OrgID: organizationID, Roles: []string{string(domain.RoleVendedor)}}
	seller := directoryClaimsRequest(http.MethodGet, "/api/org/memberships/"+membershipID+"/devices", sellerClaims, "")
	seller.SetPathValue("membershipId", membershipID)
	sellerRecorder := httptest.NewRecorder()
	server.HandleListMembershipDevices(sellerRecorder, seller)
	if sellerRecorder.Code != http.StatusForbidden {
		t.Fatalf("seller list status=%d body=%s", sellerRecorder.Code, sellerRecorder.Body.String())
	}

	revoke := func(body string) *httptest.ResponseRecorder {
		t.Helper()
		request := directoryClaimsRequest(http.MethodPost, "/api/org/memberships/"+membershipID+"/devices/"+deviceID+"/revoke", adminClaims, body)
		request.SetPathValue("membershipId", membershipID)
		request.SetPathValue("deviceId", deviceID)
		recorder := httptest.NewRecorder()
		server.HandleRevokeMembershipDevice(recorder, request)
		return recorder
	}
	if recorder := revoke(`{"reason":""}`); recorder.Code != http.StatusBadRequest {
		t.Fatalf("empty reason status=%d, want 400", recorder.Code)
	}

	var captured storage.RevokeMembershipDeviceCommand
	capabilityStore.stubStore.revokeMembershipDevice = func(cmd storage.RevokeMembershipDeviceCommand) (*storage.MembershipDeviceRevocation, error) {
		captured = cmd
		return nil, storage.ErrAdminDeviceRevocationOutOfScope
	}
	if recorder := revoke(`{"reason":"equipo robado"}`); recorder.Code != http.StatusForbidden {
		t.Fatalf("out-of-scope status=%d body=%s, want 403", recorder.Code, recorder.Body.String())
	}
	if captured.ActorUserID != directoryAPIUser || captured.OrganizationID != organizationID ||
		captured.TargetMembershipID != membershipID || captured.DeviceID != deviceID || captured.Reason != "equipo robado" {
		t.Fatalf("revoke command = %+v, want the exact actor, organization, membership, device and reason", captured)
	}

	now := time.Now()
	capabilityStore.stubStore.revokeMembershipDevice = func(cmd storage.RevokeMembershipDeviceCommand) (*storage.MembershipDeviceRevocation, error) {
		reason := cmd.Reason
		return &storage.MembershipDeviceRevocation{Revoked: true, Device: storage.MembershipDeviceEntry{
			ID: cmd.DeviceID, ClientType: "sketchup", DisplayName: "PC taller", CreatedAt: now.Add(-time.Hour),
			RevokedAt: &now, RevokeReason: &reason, Revocable: true,
		}}, nil
	}
	recorder := revoke(`{"reason":"equipo robado"}`)
	if recorder.Code != http.StatusOK {
		t.Fatalf("in-scope status=%d body=%s", recorder.Code, recorder.Body.String())
	}
	var revoked struct {
		Revoked bool `json:"revoked"`
		Device  struct {
			Status    string  `json:"status"`
			ExpiresAt *string `json:"expires_at"`
		} `json:"device"`
	}
	if err := json.Unmarshal(recorder.Body.Bytes(), &revoked); err != nil {
		t.Fatal(err)
	}
	if !revoked.Revoked || revoked.Device.Status != domain.DeviceStatusRevoked || revoked.Device.ExpiresAt != nil {
		t.Fatalf("revoke response = %s, want revoked without expiry", recorder.Body.String())
	}

	capabilityStore.stubStore.revokeMembershipDevice = nil
	if recorder := revoke(`{"reason":"equipo robado"}`); recorder.Code != http.StatusNotFound {
		t.Fatalf("unknown device status=%d, want 404", recorder.Code)
	}
}

func TestMembershipDeviceRoutesRejectQueryToken(t *testing.T) {
	store := &stubStore{getUserByEmail: &domain.User{ID: directoryAPIUser, Email: "directory@test.com", AccountStatus: domain.AccountStatusActive}}
	server := &Server{Store: store, JWTSecret: "membership-device-route-secret-32-bytes"}
	router := RegisterRoutes(server)
	recorder := httptest.NewRecorder()
	router.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/api/org/memberships/d0000000-0000-0000-0000-000000000001/devices?token=secret-in-url", nil))
	if recorder.Code != http.StatusUnauthorized || recorder.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("query token status/cache=%d/%q", recorder.Code, recorder.Header().Get("Cache-Control"))
	}
}
