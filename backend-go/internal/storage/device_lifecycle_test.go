package storage_test

// #1830 (M3): the SketchUp device secret is the only credential that mints
// SketchUp bearers, so every control that cuts access must cut the device.
// Real PostgreSQL under the runtime role (migration 000203).

import (
	"context"
	"crypto/sha256"
	"errors"
	"os"
	"testing"
	"time"

	"github.com/tiagofur/muebles-backend/internal/auth"
	"github.com/tiagofur/muebles-backend/internal/storage"
)

const (
	deviceLifecycleOnlyA    = "20000000-0000-0000-0000-0000000018b1"
	deviceLifecycleAAndB    = "20000000-0000-0000-0000-0000000018b2"
	deviceLifecyclePlatform = "20000000-0000-0000-0000-0000000018b3"
)

type deviceLifecycleFixture struct {
	t *testing.T
	f *rlsFixture
}

func (d deviceLifecycleFixture) seedUser(id, email string, platformAdmin bool) {
	d.t.Helper()
	if _, err := d.f.admin.Exec(context.Background(), `
		INSERT INTO users (id,email,normalized_email,password_hash,name,account_status,platform_admin)
		VALUES ($1,$2,$2,'x','Device Lifecycle','active',$3)`, id, email, platformAdmin); err != nil {
		d.t.Fatal(err)
	}
}

func (d deviceLifecycleFixture) member(org, user, roles string) string {
	d.t.Helper()
	var id string
	if err := d.f.admin.QueryRow(context.Background(),
		`INSERT INTO memberships (organization_id,user_id,roles) VALUES ($1,$2,$3::text[]) RETURNING id`,
		org, user, roles).Scan(&id); err != nil {
		d.t.Fatal(err)
	}
	return id
}

// device seeds an open SketchUp device whose current registry session is a
// live org-less sketchup session, and returns (deviceID, sessionID, secret).
func (d deviceLifecycleFixture) device(user string) (string, string, string) {
	d.t.Helper()
	ctx := context.Background()
	var sessionID string
	if err := d.f.admin.QueryRow(ctx, `
		INSERT INTO auth_sessions (user_id, client_type, absolute_expires_at)
		VALUES ($1, 'sketchup', NOW() + interval '30 days') RETURNING id`, user).Scan(&sessionID); err != nil {
		d.t.Fatal(err)
	}
	secret := "secret-" + sessionID
	hash := sha256.Sum256([]byte(secret))
	var deviceID string
	if err := d.f.admin.QueryRow(ctx, `
		INSERT INTO auth_devices (user_id, client_type, display_name, credential_hash, current_session_id, last_seen_at)
		VALUES ($1, 'sketchup', 'Taller PC', $2, $3, NOW()) RETURNING id`,
		user, hash[:], sessionID).Scan(&deviceID); err != nil {
		d.t.Fatal(err)
	}
	return deviceID, sessionID, secret
}

func (d deviceLifecycleFixture) deviceState(deviceID string) (revoked bool, reason string) {
	d.t.Helper()
	var r *string
	if err := d.f.admin.QueryRow(context.Background(),
		`SELECT revoked_at IS NOT NULL, revoke_reason FROM auth_devices WHERE id=$1`, deviceID).Scan(&revoked, &r); err != nil {
		d.t.Fatal(err)
	}
	if r != nil {
		reason = *r
	}
	return revoked, reason
}

func (d deviceLifecycleFixture) sessionRevoked(sessionID string) bool {
	d.t.Helper()
	var revoked bool
	if err := d.f.admin.QueryRow(context.Background(),
		`SELECT revoked_at IS NOT NULL FROM auth_sessions WHERE id=$1`, sessionID).Scan(&revoked); err != nil {
		d.t.Fatal(err)
	}
	return revoked
}

func (d deviceLifecycleFixture) mint(deviceID, secret string) error {
	return d.f.store.ResolveDeviceToken(context.Background(), storage.DeviceTokenCommand{DeviceID: deviceID, Secret: secret},
		func(context.Context, storage.DeviceTokenResult) error { return nil })
}

func TestDeviceLifecycle_SessionRevocationCutsTheDevice(t *testing.T) {
	f := newRLSFixture(t)
	d := deviceLifecycleFixture{t: t, f: f}
	ctx := context.Background()
	d.seedUser(deviceLifecycleOnlyA, "device-only-a@example.test", false)
	d.member(rlsOrgA, deviceLifecycleOnlyA, "{vendedor}")
	deviceID, sessionID, secret := d.device(deviceLifecycleOnlyA)

	if err := d.mint(deviceID, secret); err != nil {
		t.Fatalf("live device mint = %v, want success", err)
	}
	revokeOwn := func(session string) (*storage.AuthSessionRevocation, error) {
		t.Helper()
		var out *storage.AuthSessionRevocation
		err := f.store.WithinTenantTx(ctx, storage.TenantActor{UserID: deviceLifecycleOnlyA}, func(txCtx context.Context) error {
			var err error
			out, err = f.store.RevokeOwnAuthSession(txCtx, storage.RevokeAuthSessionCommand{
				ActorUserID: deviceLifecycleOnlyA, SessionID: session, RequestID: "req-1830-m3",
			})
			return err
		})
		return out, err
	}
	result, err := revokeOwn(sessionID)
	if err != nil || !result.Revoked {
		t.Fatalf("revoke own sketchup session = (%+v, %v)", result, err)
	}
	if revoked, reason := d.deviceState(deviceID); !revoked || reason != "session_revoked" {
		t.Fatalf("device after its session was revoked: revoked=%v reason=%q, want revoked by session_revoked", revoked, reason)
	}
	if err := d.mint(deviceID, secret); !errors.Is(err, storage.ErrDeviceNotFound) {
		t.Fatalf("mint after session revocation = %v, want ErrDeviceNotFound (no fresh session from the secret)", err)
	}
	var audits int
	if err := f.admin.QueryRow(ctx, `SELECT count(*) FROM security_audit_events
		WHERE event_type='device_revoked_with_session' AND details->>'device_id'=$1`, deviceID).Scan(&audits); err != nil || audits != 1 {
		t.Fatalf("device_revoked_with_session audit rows = %d (%v), want 1", audits, err)
	}

	// A web session revocation never touches devices.
	webDevice, _, webSecret := d.device(deviceLifecycleOnlyA)
	var webSession string
	if err := f.admin.QueryRow(ctx, `INSERT INTO auth_sessions (user_id, client_type, absolute_expires_at)
		VALUES ($1,'web',NOW()+interval '1 hour') RETURNING id`, deviceLifecycleOnlyA).Scan(&webSession); err != nil {
		t.Fatal(err)
	}
	if _, err := revokeOwn(webSession); err != nil {
		t.Fatal(err)
	}
	if revoked, _ := d.deviceState(webDevice); revoked {
		t.Fatal("revoking a web session revoked an unrelated SketchUp device")
	}
	if err := d.mint(webDevice, webSecret); err != nil {
		t.Fatalf("unrelated device mint = %v, want success", err)
	}
}

func TestDeviceLifecycle_IdleSecretStopsMinting(t *testing.T) {
	f := newRLSFixture(t)
	d := deviceLifecycleFixture{t: t, f: f}
	ctx := context.Background()
	d.seedUser(deviceLifecycleOnlyA, "device-idle@example.test", false)
	d.member(rlsOrgA, deviceLifecycleOnlyA, "{vendedor}")

	fresh, _, freshSecret := d.device(deviceLifecycleOnlyA)
	if _, err := f.admin.Exec(ctx, `UPDATE auth_devices SET last_seen_at = NOW() - make_interval(secs => $2) WHERE id=$1`,
		fresh, (auth.DeviceIdleTTL - 24*time.Hour).Seconds()); err != nil {
		t.Fatal(err)
	}
	if err := d.mint(fresh, freshSecret); err != nil {
		t.Fatalf("device used inside the idle window: mint = %v, want success", err)
	}
	var lastSeen time.Time
	if err := f.admin.QueryRow(ctx, `SELECT last_seen_at FROM auth_devices WHERE id=$1`, fresh).Scan(&lastSeen); err != nil {
		t.Fatal(err)
	}
	if time.Since(lastSeen) > time.Minute {
		t.Fatalf("a successful mint must restart the idle window; last_seen_at = %s", lastSeen)
	}

	idle, _, idleSecret := d.device(deviceLifecycleOnlyA)
	if _, err := f.admin.Exec(ctx, `UPDATE auth_devices SET last_seen_at = NOW() - make_interval(secs => $2) WHERE id=$1`,
		idle, (auth.DeviceIdleTTL + time.Hour).Seconds()); err != nil {
		t.Fatal(err)
	}
	if err := d.mint(idle, idleSecret); !errors.Is(err, storage.ErrDeviceNotFound) {
		t.Fatalf("idle device mint = %v, want ErrDeviceNotFound", err)
	}

	never, _, neverSecret := d.device(deviceLifecycleOnlyA)
	if _, err := f.admin.Exec(ctx, `UPDATE auth_devices SET last_seen_at = NULL, created_at = NOW() - make_interval(secs => $2) WHERE id=$1`,
		never, (auth.DeviceIdleTTL + time.Hour).Seconds()); err != nil {
		t.Fatal(err)
	}
	if err := d.mint(never, neverSecret); !errors.Is(err, storage.ErrDeviceNotFound) {
		t.Fatalf("never-used device past the window: mint = %v, want ErrDeviceNotFound", err)
	}
}

func TestDeviceLifecycle_OrganizationAdminDirectoryIsConfined(t *testing.T) {
	f := newRLSFixture(t)
	d := deviceLifecycleFixture{t: t, f: f}
	ctx := context.Background()
	d.seedUser(deviceLifecycleOnlyA, "dir-only-a@example.test", false)
	onlyAMembership := d.member(rlsOrgA, deviceLifecycleOnlyA, "{vendedor}")
	d.seedUser(deviceLifecycleAAndB, "dir-a-and-b@example.test", false)
	aAndBMembership := d.member(rlsOrgA, deviceLifecycleAAndB, "{vendedor}")
	d.member(rlsOrgB, deviceLifecycleAAndB, "{vendedor}")
	d.seedUser(deviceLifecyclePlatform, "dir-platform@example.test", true)
	platformMembership := d.member(rlsOrgA, deviceLifecyclePlatform, "{vendedor}")

	onlyADevice, onlyASession, onlyASecret := d.device(deviceLifecycleOnlyA)
	aAndBDevice, _, _ := d.device(deviceLifecycleAAndB)
	platformDevice, _, _ := d.device(deviceLifecyclePlatform)

	actorA := storage.TenantActor{OrganizationID: rlsOrgA, UserID: rlsUserA, MembershipID: rlsMembershipA}
	list := func(actor storage.TenantActor, membership string) []storage.MembershipDeviceEntry {
		t.Helper()
		var out []storage.MembershipDeviceEntry
		if err := f.store.WithinTenantTx(ctx, actor, func(txCtx context.Context) error {
			var err error
			out, err = f.store.ListMembershipAuthDevices(txCtx, actor.UserID, actor.OrganizationID, membership)
			return err
		}); err != nil {
			t.Fatal(err)
		}
		return out
	}
	revoke := func(actor storage.TenantActor, membership, device string) (*storage.MembershipDeviceRevocation, error) {
		t.Helper()
		var out *storage.MembershipDeviceRevocation
		err := f.store.WithinTenantTx(ctx, actor, func(txCtx context.Context) error {
			var err error
			out, err = f.store.RevokeMembershipAuthDevice(txCtx, storage.RevokeMembershipDeviceCommand{
				ActorUserID: actor.UserID, OrganizationID: actor.OrganizationID,
				TargetMembershipID: membership, DeviceID: device,
				Reason: "equipo robado", RequestID: "req-1830-m3-admin",
			})
			return err
		})
		return out, err
	}

	for name, tc := range map[string]struct {
		membership, device string
		revocable          bool
	}{
		"member of this workshop only":   {onlyAMembership, onlyADevice, true},
		"member of another organization": {aAndBMembership, aAndBDevice, false},
		"platform admin":                 {platformMembership, platformDevice, false},
	} {
		entries := list(actorA, tc.membership)
		if len(entries) != 1 || entries[0].ID != tc.device || entries[0].Revocable != tc.revocable {
			t.Fatalf("%s: directory = %+v, want exactly device %s with revocable=%v", name, entries, tc.device, tc.revocable)
		}
	}

	for name, tc := range map[string]struct{ membership, device string }{
		"member of another organization": {aAndBMembership, aAndBDevice},
		"platform admin":                 {platformMembership, platformDevice},
	} {
		if _, err := revoke(actorA, tc.membership, tc.device); !errors.Is(err, storage.ErrAdminDeviceRevocationOutOfScope) {
			t.Fatalf("%s: revoke = %v, want ErrAdminDeviceRevocationOutOfScope", name, err)
		}
		if revoked, _ := d.deviceState(tc.device); revoked {
			t.Fatalf("%s: a refused revocation still revoked the device", name)
		}
	}

	// A device paired with the wrong membership is not found.
	if _, err := revoke(actorA, onlyAMembership, aAndBDevice); !errors.Is(err, storage.ErrDeviceNotFound) {
		t.Fatalf("device of another member under this membership: revoke = %v, want ErrDeviceNotFound", err)
	}
	// A non-admin member cannot list or revoke.
	vendedor := storage.TenantActor{OrganizationID: rlsOrgA, UserID: deviceLifecycleAAndB, MembershipID: aAndBMembership}
	if entries := list(vendedor, onlyAMembership); len(entries) != 0 {
		t.Fatalf("non-admin directory = %+v, want empty", entries)
	}
	if _, err := revoke(vendedor, onlyAMembership, onlyADevice); !errors.Is(err, storage.ErrDeviceNotFound) {
		t.Fatalf("non-admin revoke = %v, want ErrDeviceNotFound", err)
	}

	result, err := revoke(actorA, onlyAMembership, onlyADevice)
	if err != nil || !result.Revoked || result.Device.RevokedAt == nil {
		t.Fatalf("in-scope revoke = (%+v, %v), want revoked now", result, err)
	}
	if _, reason := d.deviceState(onlyADevice); reason != "equipo robado" {
		t.Fatalf("revoke reason = %q, want the admin's reason", reason)
	}
	if !d.sessionRevoked(onlyASession) {
		t.Fatal("the device's live SketchUp session must be cut with it")
	}
	if err := d.mint(onlyADevice, onlyASecret); !errors.Is(err, storage.ErrDeviceNotFound) {
		t.Fatalf("mint after admin revocation = %v, want ErrDeviceNotFound", err)
	}
	again, err := revoke(actorA, onlyAMembership, onlyADevice)
	if err != nil || again.Revoked {
		t.Fatalf("idempotent re-revoke = (%+v, %v), want no transition", again, err)
	}
	var audits int
	if err := f.admin.QueryRow(ctx, `SELECT count(*) FROM security_audit_events
		WHERE event_type='device_revoked_by_organization_admin' AND details->>'device_id'=$1 AND actor_user_id=$2 AND organization_id=$3`,
		onlyADevice, rlsUserA, rlsOrgA).Scan(&audits); err != nil || audits != 1 {
		t.Fatalf("admin revocation audit rows = %d (%v), want 1", audits, err)
	}
}

func TestDeviceLifecycle_LeavingTheLastOrganizationRevokesDevices(t *testing.T) {
	f := newRLSFixture(t)
	d := deviceLifecycleFixture{t: t, f: f}
	ctx := context.Background()
	d.seedUser(deviceLifecycleOnlyA, "leave-only-a@example.test", false)
	onlyAMembership := d.member(rlsOrgA, deviceLifecycleOnlyA, "{vendedor}")
	d.seedUser(deviceLifecycleAAndB, "leave-a-and-b@example.test", false)
	aAndBMembership := d.member(rlsOrgA, deviceLifecycleAAndB, "{vendedor}")
	d.member(rlsOrgB, deviceLifecycleAAndB, "{vendedor}")

	onlyADevice, onlyASession, _ := d.device(deviceLifecycleOnlyA)
	aAndBDevice, _, aAndBSecret := d.device(deviceLifecycleAAndB)

	actorA := storage.TenantActor{OrganizationID: rlsOrgA, UserID: rlsUserA, MembershipID: rlsMembershipA}
	leave := func(membership string, version int64) {
		t.Helper()
		if err := f.store.WithinTenantTx(ctx, actorA, func(txCtx context.Context) error {
			_, err := f.store.UpdateMembershipStatus(txCtx, rlsOrgA, membership, "left", "baja", rlsUserA, version)
			return err
		}); err != nil {
			t.Fatal(err)
		}
	}

	// Suspension is reversible: the device stays.
	if err := f.store.WithinTenantTx(ctx, actorA, func(txCtx context.Context) error {
		_, err := f.store.UpdateMembershipStatus(txCtx, rlsOrgA, onlyAMembership, "suspended", "pausa", rlsUserA, 1)
		if err != nil {
			return err
		}
		_, err = f.store.UpdateMembershipStatus(txCtx, rlsOrgA, onlyAMembership, "active", "", rlsUserA, 2)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if revoked, _ := d.deviceState(onlyADevice); revoked {
		t.Fatal("suspending a membership revoked the device")
	}
	leave(onlyAMembership, 3)
	if revoked, reason := d.deviceState(onlyADevice); !revoked || reason != "membership_left" {
		t.Fatalf("leaving the last organization: device revoked=%v reason=%q, want membership_left", revoked, reason)
	}
	if !d.sessionRevoked(onlyASession) {
		t.Fatal("leaving the last organization must cut the device session")
	}

	leave(aAndBMembership, 1)
	if revoked, _ := d.deviceState(aAndBDevice); revoked {
		t.Fatal("leaving one of two organizations must keep the device that serves the other")
	}
	if err := d.mint(aAndBDevice, aAndBSecret); err != nil {
		t.Fatalf("device of a member who still belongs to B: mint = %v, want success", err)
	}
}

func TestDeviceLifecycleMigrationRollsBackAndForward(t *testing.T) {
	f := newRLSFixture(t)
	ctx := context.Background()
	for _, suffix := range []string{"down", "up"} {
		contents, err := os.ReadFile("../../db/migration/000203_device_lifecycle." + suffix + ".sql")
		if err != nil {
			t.Fatal(err)
		}
		if _, err := f.admin.Exec(ctx, string(contents)); err != nil {
			t.Fatalf("000203 %s: %v", suffix, err)
		}
	}
	var triggers int
	if err := f.admin.QueryRow(ctx, `SELECT count(*) FROM pg_trigger WHERE tgname IN
		('auth_session_revocation_cuts_device','membership_departure_cuts_devices')`).Scan(&triggers); err != nil || triggers != 2 {
		t.Fatalf("triggers after down+up = %d (%v), want 2", triggers, err)
	}
}
