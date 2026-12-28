DROP INDEX IF EXISTS idx_security_audit_events_support_session;
ALTER TABLE security_audit_events DROP COLUMN IF EXISTS support_session_id;
