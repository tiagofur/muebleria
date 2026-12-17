-- #1830 down: restore the 000158 body (no workshop-scope guard on admin
-- issuance). Only for an emergency rollback: it reopens cross-workshop
-- account takeover through the admin reset.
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
