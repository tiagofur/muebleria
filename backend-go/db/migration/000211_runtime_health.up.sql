-- #461: what readiness may know. The runtime role reads neither the migration
-- ledger (000094) nor the email outbox (000192), so it gets two narrow
-- functions: version numbers and one duration, never a message, a recipient or an
-- organization.

CREATE FUNCTION applied_schema_versions()
RETURNS INT[]
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
    SELECT COALESCE(array_agg(version ORDER BY version), ARRAY[]::INT[]) FROM schema_migrations;
$$;
REVOKE ALL ON FUNCTION applied_schema_versions() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION applied_schema_versions() TO granete_app;

-- Seconds that the oldest due message has waited for a worker.
-- A claimed or rescheduled message has its next attempt in the future, so a
-- mail provider that rejects messages does not count as lag.
CREATE FUNCTION email_outbox_lag()
RETURNS INT
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
    SELECT COALESCE(EXTRACT(EPOCH FROM NOW() - min(next_attempt_at)), 0)::INT
      FROM email_outbox
     WHERE status = 'pending' AND next_attempt_at <= NOW();
$$;
REVOKE ALL ON FUNCTION email_outbox_lag() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION email_outbox_lag() TO granete_app;
