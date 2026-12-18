-- #1830 (M3): lifecycle of the SketchUp device credential (auth_devices).
--
-- Since M1 (#1839) the device secret is the ONLY way SketchUp obtains a
-- bearer, so every control that used to cut "the SketchUp session" must now
-- cut the device too, or the extension simply mints a fresh session from its
-- secret on the next call:
--
--   1. Revoking a SketchUp registry session revokes the device whose current
--      session it is. A trigger on auth_sessions covers every revocation path
--      (own session directory, organization admin, mass membership
--      revocation, platform staff, password reset) without each SECURITY
--      DEFINER function having to remember it.
--   2. A device whose secret has not been used for the idle window can no
--      longer mint (enforced in ResolveDeviceToken; the window lives in Go
--      as auth.DeviceIdleTTL). Nothing here: the bound is derived from
--      last_seen_at/created_at, so no sweeper is needed.
--   3. An organization admin lists and revokes the devices of a member of
--      THEIR organization through two narrow functions, mirroring the
--      session directory (000107). A device is an identity credential that
--      crosses organizations, so revocation is confined exactly like the
--      admin password reset (000202): never a platform admin's device, never
--      the device of someone who still belongs to another organization.
--   4. When a membership is marked 'left' and the person has no other
--      non-left membership (and is not platform staff), their open devices
--      are revoked in the same statement (trigger on memberships).
--
-- Classification of auth_devices is unchanged (platform-global, identity
-- owned, RLS self-or-platform): every organization crossing goes through the
-- SECURITY DEFINER functions below, which return only device metadata.

ALTER TABLE auth_devices
    ADD COLUMN revoked_by UUID REFERENCES users(id) ON DELETE SET NULL,
    ADD COLUMN revoke_reason TEXT;

-- ---------------------------------------------------------------------------
-- Shared revocation primitive (runs as the migration role: bypasses the
-- self-or-platform RLS on purpose; callers are the guarded entry points).
-- Revokes the device, cuts its current registry session and writes the
-- audit row. Returns TRUE when this call performed the transition.
CREATE FUNCTION app_revoke_auth_device_internal(
    p_device_id UUID,
    p_actor_user_id UUID,
    p_organization_id UUID,
    p_revoke_reason TEXT,
    p_event_type TEXT,
    p_source_ip TEXT,
    p_request_id TEXT
)
RETURNS BOOLEAN
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
    v_device auth_devices%ROWTYPE;
BEGIN
    UPDATE auth_devices device
    SET revoked_at = NOW(), revoked_by = p_actor_user_id,
        revoke_reason = p_revoke_reason,
        updated_at = NOW(), version = device.version + 1
    WHERE device.id = p_device_id AND device.revoked_at IS NULL
    RETURNING device.* INTO v_device;
    IF NOT FOUND THEN
        RETURN FALSE;
    END IF;

    -- The session trigger below fires on this UPDATE too; it finds the
    -- device already revoked and does nothing.
    UPDATE auth_sessions session
    SET revoked_at = NOW(), revoked_by = p_actor_user_id,
        revoke_reason = 'device_revoked', version = session.version + 1
    WHERE session.id = v_device.current_session_id
      AND session.revoked_at IS NULL;

    INSERT INTO security_audit_events (
        event_type, actor_user_id, target_user_id, organization_id, ip, details
    ) VALUES (
        p_event_type, p_actor_user_id, v_device.user_id, p_organization_id,
        NULLIF(p_source_ip, ''),
        jsonb_build_object(
            'device_id', v_device.id,
            'client_type', v_device.client_type,
            'session_id', v_device.current_session_id,
            'reason', p_revoke_reason,
            'request_id', p_request_id
        )
    );
    RETURN TRUE;
END
$$;
REVOKE ALL ON FUNCTION app_revoke_auth_device_internal(UUID, UUID, UUID, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION app_revoke_auth_device_internal(UUID, UUID, UUID, TEXT, TEXT, TEXT, TEXT) FROM granete_app;

-- ---------------------------------------------------------------------------
-- (1) Revoking a SketchUp session revokes the device that minted it.
CREATE FUNCTION app_auth_session_revocation_cuts_device()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
    v_device_id UUID;
BEGIN
    SELECT device.id INTO v_device_id
    FROM auth_devices device
    WHERE device.current_session_id = NEW.id
      AND device.revoked_at IS NULL;
    IF FOUND THEN
        PERFORM app_revoke_auth_device_internal(
            v_device_id, NEW.revoked_by, NEW.active_organization_id,
            'session_revoked', 'device_revoked_with_session', NULL, ''
        );
    END IF;
    RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION app_auth_session_revocation_cuts_device() FROM PUBLIC;

CREATE TRIGGER auth_session_revocation_cuts_device
    AFTER UPDATE OF revoked_at ON auth_sessions
    FOR EACH ROW
    WHEN (OLD.revoked_at IS NULL AND NEW.revoked_at IS NOT NULL
          AND NEW.client_type = 'sketchup')
    EXECUTE FUNCTION app_auth_session_revocation_cuts_device();

-- ---------------------------------------------------------------------------
-- (3) Organization-admin device directory.
--
-- Whether the actor may revoke the target's devices: same confinement as the
-- admin password reset (000202) — the actor themself always; otherwise the
-- target is not platform staff and holds no non-left membership in another
-- organization (their device also serves that other organization).
CREATE FUNCTION app_membership_devices_revocable(
    p_actor_user_id UUID,
    p_organization_id UUID,
    p_target_user_id UUID
)
RETURNS BOOLEAN
LANGUAGE SQL
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
    SELECT p_target_user_id = p_actor_user_id
        OR (
            NOT EXISTS (SELECT 1 FROM users WHERE id = p_target_user_id AND platform_admin)
            AND NOT EXISTS (
                SELECT 1 FROM memberships other
                WHERE other.user_id = p_target_user_id
                  AND other.organization_id <> p_organization_id
                  AND other.status <> 'left'
            )
        )
$$;
REVOKE ALL ON FUNCTION app_membership_devices_revocable(UUID, UUID, UUID) FROM PUBLIC;

CREATE FUNCTION app_list_membership_auth_devices(
    p_actor_user_id UUID,
    p_organization_id UUID,
    p_target_membership_id UUID
)
RETURNS TABLE (
    device_id UUID,
    target_user_id UUID,
    client_type TEXT,
    display_name TEXT,
    created_at TIMESTAMPTZ,
    last_seen_at TIMESTAMPTZ,
    revoked_at TIMESTAMPTZ,
    revoke_reason TEXT,
    revocable BOOLEAN
)
LANGUAGE SQL
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
    SELECT device.id, device.user_id, device.client_type, device.display_name,
           device.created_at, device.last_seen_at, device.revoked_at,
           device.revoke_reason,
           app_membership_devices_revocable(p_actor_user_id, p_organization_id, target.user_id)
    FROM memberships target
    JOIN auth_devices device ON device.user_id = target.user_id
    WHERE app_actor_can_revoke_membership_sessions(p_actor_user_id, p_organization_id)
      AND target.id = p_target_membership_id
      AND target.organization_id = p_organization_id
    ORDER BY (device.revoked_at IS NULL) DESC, device.created_at DESC
    LIMIT 100
$$;
REVOKE ALL ON FUNCTION app_list_membership_auth_devices(UUID, UUID, UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_list_membership_auth_devices(UUID, UUID, UUID) TO granete_app;

-- Returns no row when the actor, membership or device is not theirs to see
-- (404 upstream); raises admin_device_revocation_out_of_scope when the device
-- exists but belongs to an identity outside the admin's confinement.
CREATE FUNCTION app_revoke_membership_auth_device(
    p_actor_user_id UUID,
    p_organization_id UUID,
    p_target_membership_id UUID,
    p_device_id UUID,
    p_revoke_reason TEXT,
    p_source_ip TEXT,
    p_request_id TEXT
)
RETURNS TABLE (
    device_id UUID,
    target_user_id UUID,
    client_type TEXT,
    display_name TEXT,
    created_at TIMESTAMPTZ,
    last_seen_at TIMESTAMPTZ,
    revoked_at TIMESTAMPTZ,
    revoke_reason TEXT,
    revocable BOOLEAN,
    revoked_now BOOLEAN
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
    v_target_user UUID;
    v_transitioned BOOLEAN := FALSE;
BEGIN
    IF NOT app_actor_can_revoke_membership_sessions(p_actor_user_id, p_organization_id) THEN
        RETURN;
    END IF;
    SELECT target.user_id INTO v_target_user
    FROM memberships target
    JOIN auth_devices device ON device.user_id = target.user_id AND device.id = p_device_id
    WHERE target.id = p_target_membership_id
      AND target.organization_id = p_organization_id;
    IF NOT FOUND THEN
        RETURN;
    END IF;
    IF NOT app_membership_devices_revocable(p_actor_user_id, p_organization_id, v_target_user) THEN
        RAISE EXCEPTION 'admin_device_revocation_out_of_scope'
            USING ERRCODE = '42501';
    END IF;

    v_transitioned := app_revoke_auth_device_internal(
        p_device_id, p_actor_user_id, p_organization_id, p_revoke_reason,
        'device_revoked_by_organization_admin', p_source_ip, p_request_id
    );

    RETURN QUERY
    SELECT device.id, device.user_id, device.client_type, device.display_name,
           device.created_at, device.last_seen_at, device.revoked_at,
           device.revoke_reason, TRUE, v_transitioned
    FROM auth_devices device
    WHERE device.id = p_device_id;
END
$$;
REVOKE ALL ON FUNCTION app_revoke_membership_auth_device(UUID, UUID, UUID, UUID, TEXT, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_revoke_membership_auth_device(UUID, UUID, UUID, UUID, TEXT, TEXT, TEXT) TO granete_app;

-- ---------------------------------------------------------------------------
-- (4) Leaving the last organization revokes the person's devices.
CREATE FUNCTION app_membership_departure_cuts_devices()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
    v_device_id UUID;
BEGIN
    IF EXISTS (SELECT 1 FROM users WHERE id = NEW.user_id AND platform_admin) THEN
        RETURN NULL;
    END IF;
    IF EXISTS (
        SELECT 1 FROM memberships other
        WHERE other.user_id = NEW.user_id
          AND other.id <> NEW.id
          AND other.status <> 'left'
    ) THEN
        RETURN NULL;
    END IF;
    FOR v_device_id IN
        SELECT device.id FROM auth_devices device
        WHERE device.user_id = NEW.user_id AND device.revoked_at IS NULL
    LOOP
        PERFORM app_revoke_auth_device_internal(
            v_device_id, NEW.left_by, NEW.organization_id, 'membership_left',
            'device_revoked_membership_left', NULL, ''
        );
    END LOOP;
    RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION app_membership_departure_cuts_devices() FROM PUBLIC;

CREATE TRIGGER membership_departure_cuts_devices
    AFTER UPDATE OF status ON memberships
    FOR EACH ROW
    WHEN (OLD.status IS DISTINCT FROM 'left' AND NEW.status = 'left')
    EXECUTE FUNCTION app_membership_departure_cuts_devices();

UPDATE rls_policy_inventory
SET rationale = 'Identity-owned hash-only device credentials; the unauthenticated token path is limited to exact secret-hash possession inside one transaction; organization admins list/revoke through #1830 capability-checked narrow functions confined like the admin password reset',
    policy_version = policy_version + 1,
    updated_at = NOW()
WHERE table_name = 'auth_devices';
