package storage

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

// ErrAdminDeviceRevocationOutOfScope (#1830 M3): the device belongs to an
// identity outside the admin's confinement (platform staff, or someone who
// still belongs to another organization the device also serves). The
// database function app_revoke_membership_auth_device (migration 000203) is
// the authority.
var ErrAdminDeviceRevocationOutOfScope = errors.New("admin device revocation out of scope")

const adminDeviceRevocationOutOfScopeMessage = "admin_device_revocation_out_of_scope"

// MembershipDeviceEntry is the metadata an organization admin sees about a
// member's device. The credential hash and the backing session never cross
// this boundary.
type MembershipDeviceEntry struct {
	ID           string
	UserID       string
	ClientType   string
	DisplayName  string
	CreatedAt    time.Time
	LastSeenAt   *time.Time
	RevokedAt    *time.Time
	RevokeReason *string
	// Revocable is whether THIS actor may revoke it (000203 confinement).
	Revocable bool
}

// IdleSince mirrors domain.AuthDevice.IdleSince for the directory view.
func (e MembershipDeviceEntry) IdleSince() time.Time {
	if e.LastSeenAt != nil {
		return *e.LastSeenAt
	}
	return e.CreatedAt
}

type RevokeMembershipDeviceCommand struct {
	ActorUserID        string
	OrganizationID     string
	TargetMembershipID string
	DeviceID           string
	Reason             string
	IP                 string
	RequestID          string
}

type MembershipDeviceRevocation struct {
	Device  MembershipDeviceEntry
	Revoked bool
}

// ListMembershipAuthDevices lists the devices of a member of the actor's
// organization. An actor who is not the live admin sees an empty list (the
// API checks the capability first).
func (s *PostgresStore) ListMembershipAuthDevices(ctx context.Context, actorUserID, organizationID, membershipID string) ([]MembershipDeviceEntry, error) {
	if err := validateSessionDirectoryUUIDs(actorUserID, organizationID, membershipID); err != nil {
		return nil, err
	}
	rows, err := s.db(ctx).Query(ctx, `
		SELECT device_id, target_user_id, client_type, display_name, created_at,
			last_seen_at, revoked_at, revoke_reason, revocable
		FROM app_list_membership_auth_devices($1::uuid, $2::uuid, $3::uuid)`,
		actorUserID, organizationID, membershipID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]MembershipDeviceEntry, 0)
	for rows.Next() {
		var entry MembershipDeviceEntry
		if err := rows.Scan(&entry.ID, &entry.UserID, &entry.ClientType, &entry.DisplayName,
			&entry.CreatedAt, &entry.LastSeenAt, &entry.RevokedAt, &entry.RevokeReason,
			&entry.Revocable); err != nil {
			return nil, err
		}
		out = append(out, entry)
	}
	return out, rows.Err()
}

// RevokeMembershipAuthDevice revokes a member's device and cuts its live
// SketchUp session in one statement. ErrDeviceNotFound covers an unknown
// device, a device of another person, or an actor who is not the live admin.
func (s *PostgresStore) RevokeMembershipAuthDevice(ctx context.Context, cmd RevokeMembershipDeviceCommand) (*MembershipDeviceRevocation, error) {
	if err := validateSessionDirectoryUUIDs(cmd.ActorUserID, cmd.OrganizationID, cmd.TargetMembershipID, cmd.DeviceID); err != nil {
		return nil, ErrDeviceNotFound
	}
	var out MembershipDeviceRevocation
	entry := &out.Device
	err := s.db(ctx).QueryRow(ctx, `
		SELECT device_id, target_user_id, client_type, display_name, created_at,
			last_seen_at, revoked_at, revoke_reason, revocable, revoked_now
		FROM app_revoke_membership_auth_device(
			$1::uuid, $2::uuid, $3::uuid, $4::uuid, $5, $6, $7
		)`, cmd.ActorUserID, cmd.OrganizationID, cmd.TargetMembershipID,
		cmd.DeviceID, cmd.Reason, cmd.IP, cmd.RequestID).
		Scan(&entry.ID, &entry.UserID, &entry.ClientType, &entry.DisplayName,
			&entry.CreatedAt, &entry.LastSeenAt, &entry.RevokedAt, &entry.RevokeReason,
			&entry.Revocable, &out.Revoked)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrDeviceNotFound
	}
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) && pgErr.Code == "42501" && pgErr.Message == adminDeviceRevocationOutOfScopeMessage {
		return nil, ErrAdminDeviceRevocationOutOfScope
	}
	if err != nil {
		return nil, fmt.Errorf("revoke membership device: %w", err)
	}
	return &out, nil
}
