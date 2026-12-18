package pilotreadiness

import (
	"net/http"
	"strings"
	"testing"
)

// #1830 M1: the SketchUp bearer bridge is closed. The extension credential
// comes only from the device flow (approved by a stepped-up web session) and
// is renewed only from the device secret — never by a password login nor by
// the bodyless /api/auth/refresh bridge, which now serves support sessions.
func TestPilotReadiness_SketchUpBearerRenewsOnlyFromDeviceSecret(t *testing.T) {
	user := fx.a.admin
	enrollmentID, code := enrollDeviceOnSketchUpFlow(t, "Mac del puente #1830")
	fx.pilotStepUp(t, user, fx.mfaFor(t, user), "device_enrollment")
	fx.want(t, http.MethodPost, "/api/auth/devices/approve", user.token, map[string]string{"code": code}, http.StatusOK)

	var exchanged struct {
		DeviceSecret string `json:"device_secret"`
	}
	fx.decode(t, http.MethodPost, "/api/auth/devices/exchange", "", map[string]string{"enrollment_id": enrollmentID}, http.StatusOK, &exchanged)
	if exchanged.DeviceSecret == "" {
		t.Fatal("exchange returned no device secret")
	}
	mint := func() string {
		t.Helper()
		var minted struct {
			AccessToken string `json:"access_token"`
		}
		fx.decode(t, http.MethodPost, "/api/auth/devices/token", "", map[string]string{"device_secret": exchanged.DeviceSecret}, http.StatusOK, &minted)
		if minted.AccessToken == "" {
			t.Fatal("device token returned no bearer")
		}
		return minted.AccessToken
	}
	bearer := mint()

	if status, body := fx.rawRequest(http.MethodGet, "/api/auth/sketchup/profile", bearer, nil); status != http.StatusOK {
		t.Fatalf("device-minted bearer must work: status=%d body=%s", status, body)
	}
	status, body := fx.rawRequest(http.MethodPost, "/api/auth/refresh", bearer, nil)
	if status == http.StatusOK || strings.Contains(string(body), `"token"`) {
		t.Fatalf("a SketchUp bearer must not renew through /api/auth/refresh: status=%d body=%s", status, body)
	}
	// Renewal is the device secret, and it keeps working.
	if renewed := mint(); renewed == bearer {
		t.Fatal("device token must mint a fresh bearer")
	}
}

// #1830 M3: an organization admin sees the member's SketchUp devices and
// revokes one behind an organization_admin step-up; the secret stops minting
// at once, and the device stays listed as revoked with the admin's reason.
func TestPilotReadiness_OrganizationAdminRevokesMemberDevice(t *testing.T) {
	user := fx.a.admin
	enrollmentID, code := enrollDeviceOnSketchUpFlow(t, "PC del taller #1830 M3")
	fx.pilotStepUp(t, user, fx.mfaFor(t, user), "device_enrollment")
	fx.want(t, http.MethodPost, "/api/auth/devices/approve", user.token, map[string]string{"code": code}, http.StatusOK)
	var exchanged struct {
		DeviceSecret string `json:"device_secret"`
	}
	fx.decode(t, http.MethodPost, "/api/auth/devices/exchange", "", map[string]string{"enrollment_id": enrollmentID}, http.StatusOK, &exchanged)
	// The secret is "<device id>:<hex>" (storage.ExchangedDevice.RawSecret).
	deviceID, _, _ := strings.Cut(exchanged.DeviceSecret, ":")
	fx.want(t, http.MethodPost, "/api/auth/devices/token", "", map[string]string{"device_secret": exchanged.DeviceSecret}, http.StatusOK)

	var team struct {
		Items []struct {
			UserID       string `json:"user_id"`
			MembershipID string `json:"membership_id"`
		} `json:"items"`
	}
	fx.decode(t, http.MethodGet, "/api/org/memberships", user.token, nil, http.StatusOK, &team)
	membershipID := ""
	for _, m := range team.Items {
		if m.UserID == user.id {
			membershipID = m.MembershipID
		}
	}
	if membershipID == "" {
		t.Fatal("the admin's own membership is not in the team directory")
	}

	type deviceView struct {
		ID           string  `json:"id"`
		Status       string  `json:"status"`
		ExpiresAt    *string `json:"expires_at"`
		RevokeReason *string `json:"revoke_reason"`
		Revocable    bool    `json:"revocable"`
	}
	var directory struct {
		Devices []deviceView `json:"devices"`
	}
	fx.decode(t, http.MethodGet, "/api/org/memberships/"+membershipID+"/devices", user.token, nil, http.StatusOK, &directory)
	var listed *deviceView
	for i := range directory.Devices {
		if directory.Devices[i].ID == deviceID && directory.Devices[i].Status == "active" && directory.Devices[i].Revocable && directory.Devices[i].ExpiresAt != nil {
			listed = &directory.Devices[i]
		}
	}
	if listed == nil {
		t.Fatalf("directory = %+v, want device %s active, revocable, with an idle expiry", directory.Devices, deviceID)
	}

	revokePath := "/api/org/memberships/" + membershipID + "/devices/" + listed.ID + "/revoke"
	status, body := fx.gatedRequest(t, user, "organization_admin", func() (int, []byte) {
		return fx.rawRequest(http.MethodPost, revokePath, user.token, map[string]string{"reason": "equipo robado"})
	})
	if status != http.StatusOK {
		t.Fatalf("admin device revoke: status=%d body=%s", status, body)
	}
	if status, body := fx.rawRequest(http.MethodPost, "/api/auth/devices/token", "", map[string]string{"device_secret": exchanged.DeviceSecret}); status == http.StatusOK {
		t.Fatalf("a revoked device secret still mints: body=%s", body)
	}
	var after struct {
		Devices []deviceView `json:"devices"`
	}
	fx.decode(t, http.MethodGet, "/api/org/memberships/"+membershipID+"/devices", user.token, nil, http.StatusOK, &after)
	found := false
	for _, d := range after.Devices {
		found = found || d.ID == listed.ID
		if d.ID == listed.ID && (d.Status != "revoked" || d.RevokeReason == nil || *d.RevokeReason != "equipo robado" || d.ExpiresAt != nil) {
			t.Fatalf("revoked device view = %+v, want revoked with the admin's reason and no expiry", d)
		}
	}
	if !found {
		t.Fatalf("revoked device %s disappeared from the directory", listed.ID)
	}
}
