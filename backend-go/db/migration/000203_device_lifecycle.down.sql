-- #1830 (M3) down. Emergency rollback only: revoking a SketchUp session no
-- longer cuts its device, so the extension re-mints a session from its secret.
DROP TRIGGER IF EXISTS membership_departure_cuts_devices ON memberships;
DROP FUNCTION IF EXISTS app_membership_departure_cuts_devices();
DROP FUNCTION IF EXISTS app_revoke_membership_auth_device(UUID, UUID, UUID, UUID, TEXT, TEXT, TEXT);
DROP FUNCTION IF EXISTS app_list_membership_auth_devices(UUID, UUID, UUID);
DROP FUNCTION IF EXISTS app_membership_devices_revocable(UUID, UUID, UUID);
DROP TRIGGER IF EXISTS auth_session_revocation_cuts_device ON auth_sessions;
DROP FUNCTION IF EXISTS app_auth_session_revocation_cuts_device();
DROP FUNCTION IF EXISTS app_revoke_auth_device_internal(UUID, UUID, UUID, TEXT, TEXT, TEXT, TEXT);

ALTER TABLE auth_devices
    DROP COLUMN IF EXISTS revoke_reason,
    DROP COLUMN IF EXISTS revoked_by;

UPDATE rls_policy_inventory
SET rationale = 'Identity-owned hash-only device credentials; the unauthenticated token path is limited to exact secret-hash possession inside one transaction, mirroring refresh credentials',
    policy_version = policy_version + 1,
    updated_at = NOW()
WHERE table_name = 'auth_devices';
