-- #1919: the security trail is kept for two years (docs/audit-retention.md).
-- The runtime role still cannot delete from it: it can only ask for what is
-- past its time, and has no say in which events nor in how long. Whole months
-- go together, so each workshop gets at most one note of this a month.

CREATE INDEX idx_security_audit_events_created ON security_audit_events USING brin (created_at);

CREATE FUNCTION purge_expired_security_audit_events()
RETURNS BIGINT
LANGUAGE sql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
SET timezone = 'UTC'
AS $$
    WITH kept AS (
        SELECT date_trunc('month', NOW() - INTERVAL '2 years') AS since
    ), deleted AS (
        DELETE FROM public.security_audit_events e USING kept
         WHERE e.created_at < kept.since RETURNING e.organization_id
    ), noted AS (
        -- Organization NULL is the trail of accounts and the platform.
        INSERT INTO public.security_audit_events (event_type, schema_version, organization_id, details)
        SELECT 'security_audit_purged', 1, d.organization_id,
               jsonb_build_object('deleted_count', count(*), 'before', to_char(min(kept.since), 'YYYY-MM-DD"T"HH24:MI:SS"Z"'))
          FROM deleted d, kept GROUP BY d.organization_id
        RETURNING (details->>'deleted_count')::bigint AS total
    )
    SELECT COALESCE(sum(total), 0)::bigint FROM noted;
$$;
REVOKE ALL ON FUNCTION purge_expired_security_audit_events() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION purge_expired_security_audit_events() TO granete_app;
