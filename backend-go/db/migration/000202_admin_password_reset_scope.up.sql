-- #1830 (A1): an admin-issued password reset hands the workshop admin a raw
-- credential for the member's GLOBAL identity. It is therefore only allowed
-- when that identity carries no authority outside the admin's workshop:
--   * the issuing actor is the live admin of the current organization
--     (same authority as revoking the member's sessions, 000107);
--   * the target holds an active membership in that organization;
--   * unless the target is the actor, the target is not a platform admin,
--     not an admin of this workshop, and holds no non-left membership in any
--     other organization.
-- Out-of-scope targets keep the self-service email reset. The function owner
-- reads memberships of every organization (it is the migration role), which
-- is exactly what the cross-workshop check needs; nothing is returned to the
-- caller beyond the refusal.
CREATE OR REPLACE FUNCTION issue_password_reset_token(
    p_user_id UUID,
    p_token_hash TEXT,
    p_issued_via TEXT,
    p_issued_by UUID,
    p_expires_at TIMESTAMPTZ,
    p_request_ip TEXT,
    p_request_id TEXT
)
RETURNS UUID
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
    v_id UUID;
    v_org UUID;
BEGIN
    IF p_issued_via NOT IN ('admin', 'self') THEN
        RAISE EXCEPTION 'issued_via must be admin or self';
    END IF;
    IF p_issued_via = 'admin' AND p_issued_by IS NULL THEN
        RAISE EXCEPTION 'admin-issued reset tokens require the issuing actor';
    END IF;
    IF p_issued_via = 'self' AND p_issued_by IS NOT NULL THEN
        RAISE EXCEPTION 'self-issued reset tokens cannot carry an issuing actor';
    END IF;
    IF p_issued_via = 'admin' THEN
        v_org := app_current_organization_id();
        IF v_org IS NULL OR NOT app_actor_can_revoke_membership_sessions(p_issued_by, v_org) THEN
            RAISE EXCEPTION 'admin_password_reset_out_of_scope'
                USING ERRCODE = '42501', DETAIL = 'actor';
        END IF;
        IF NOT EXISTS (
            SELECT 1 FROM memberships target
            WHERE target.user_id = p_user_id
              AND target.organization_id = v_org
              AND target.status = 'active'
        ) THEN
            RAISE EXCEPTION 'admin_password_reset_out_of_scope'
                USING ERRCODE = '42501', DETAIL = 'not_member';
        END IF;
        IF p_user_id <> p_issued_by THEN
            IF EXISTS (SELECT 1 FROM users WHERE id = p_user_id AND platform_admin) THEN
                RAISE EXCEPTION 'admin_password_reset_out_of_scope'
                    USING ERRCODE = '42501', DETAIL = 'platform_admin';
            END IF;
            IF EXISTS (
                SELECT 1 FROM memberships target
                WHERE target.user_id = p_user_id
                  AND target.organization_id = v_org
                  AND 'admin' = ANY(target.roles)
            ) THEN
                RAISE EXCEPTION 'admin_password_reset_out_of_scope'
                    USING ERRCODE = '42501', DETAIL = 'workshop_admin';
            END IF;
            IF EXISTS (
                SELECT 1 FROM memberships other
                WHERE other.user_id = p_user_id
                  AND other.organization_id <> v_org
                  AND other.status <> 'left'
            ) THEN
                RAISE EXCEPTION 'admin_password_reset_out_of_scope'
                    USING ERRCODE = '42501', DETAIL = 'other_organization';
            END IF;
        END IF;
    END IF;
    UPDATE password_reset_tokens
       SET revoked_at = NOW(), revoked_reason = 'replaced_by_new_issuance'
     WHERE user_id = p_user_id
       AND used_at IS NULL AND revoked_at IS NULL;
    INSERT INTO password_reset_tokens(user_id, token_hash, issued_via, issued_by, expires_at, request_ip, request_id)
    VALUES (p_user_id, p_token_hash, p_issued_via, p_issued_by, p_expires_at, p_request_ip, p_request_id)
    RETURNING id INTO v_id;
    RETURN v_id;
END
$$;
REVOKE ALL ON FUNCTION issue_password_reset_token(UUID, TEXT, TEXT, UUID, TIMESTAMPTZ, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION issue_password_reset_token(UUID, TEXT, TEXT, UUID, TIMESTAMPTZ, TEXT, TEXT) TO granete_app;
