-- #1917: every event written inside a support session says which one, so the
-- workshop can read what support did from start to end. The value comes from
-- the transaction the server opened, also for the events the SQL functions
-- write. Earlier rows stay without it: the trail is append-only.
ALTER TABLE security_audit_events ADD COLUMN support_session_id UUID;
ALTER TABLE security_audit_events
    ALTER COLUMN support_session_id
        SET DEFAULT nullif(current_setting('app.support_session_id', true), '')::uuid;

CREATE INDEX idx_security_audit_events_support_session
    ON security_audit_events(support_session_id, created_at DESC)
    WHERE support_session_id IS NOT NULL;
