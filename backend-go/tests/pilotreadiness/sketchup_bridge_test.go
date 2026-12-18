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
