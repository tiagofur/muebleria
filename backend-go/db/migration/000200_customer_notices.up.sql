-- #1691 (phase 1, email): customer notices for two REAL lifecycle milestones —
-- the order is ready (every module unit of the project reached packaged or a
-- later physical status) and the installation is scheduled (each distinct
-- projects.installation_scheduled_date). A milestone never sends anything by
-- itself: it prepares one PENDING notice that a seller sends with one click
-- (owner decision on #1691). The notice is idempotent per (project,
-- milestone, key): the same installation date never produces two notices.
--
-- The notifying organization is the one that sells to the customer:
-- COALESCE(sales_organization_id, organization_id). The milestone is usually
-- written by the manufacturing organization (packaging units), so detection
-- runs as a SECURITY DEFINER trigger that reads the seller's settings.
--
-- Tables:
--   customer_notice_settings            per organization: on/off (off by
--                                       default) and the editable templates
--                                       (NULL = the built-in default text).
--   project_customer_notice_preferences per project opt-out of the notifying
--                                       organization (absent row = on).
--   customer_notices                    one row per milestone fact, with its
--                                       whole send history (never deleted
--                                       except with its project).
--
-- State machine of a notice (only through the functions below):
--   pending  → queued (seller sends) → sent | failed (email worker)
--   failed   → queued (retry, the same notice)
--   pending | failed → dismissed (seller, or the project opt-out)
--   pending | failed → superseded (the installation date changed or was
--                      cleared before sending); a superseded notice whose
--                      date comes back is reopened as pending (it was never
--                      sent).

CREATE TABLE customer_notice_settings (
    organization_id UUID PRIMARY KEY REFERENCES organizations(id),
    enabled BOOLEAN NOT NULL DEFAULT FALSE,
    order_ready_subject TEXT NULL CHECK (order_ready_subject IS NULL OR char_length(order_ready_subject) BETWEEN 1 AND 150),
    order_ready_body TEXT NULL CHECK (order_ready_body IS NULL OR char_length(order_ready_body) BETWEEN 1 AND 2000),
    installation_subject TEXT NULL CHECK (installation_subject IS NULL OR char_length(installation_subject) BETWEEN 1 AND 150),
    installation_body TEXT NULL CHECK (installation_body IS NULL OR char_length(installation_body) BETWEEN 1 AND 2000),
    version INT NOT NULL DEFAULT 1 CHECK (version > 0),
    updated_by UUID NULL REFERENCES users(id),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE customer_notice_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE customer_notice_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY customer_notice_settings_read ON customer_notice_settings FOR SELECT TO granete_app
    USING (organization_id = app_current_organization_id());
CREATE POLICY customer_notice_settings_insert ON customer_notice_settings FOR INSERT TO granete_app
    WITH CHECK (organization_id = app_current_organization_id());
CREATE POLICY customer_notice_settings_update ON customer_notice_settings FOR UPDATE TO granete_app
    USING (organization_id = app_current_organization_id())
    WITH CHECK (organization_id = app_current_organization_id());
GRANT SELECT, INSERT, UPDATE ON customer_notice_settings TO granete_app;
REVOKE DELETE ON customer_notice_settings FROM granete_app;

CREATE TABLE project_customer_notice_preferences (
    project_id UUID PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
    organization_id UUID NOT NULL REFERENCES organizations(id),
    enabled BOOLEAN NOT NULL,
    updated_by UUID NOT NULL REFERENCES users(id),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_project_customer_notice_preferences_org ON project_customer_notice_preferences (organization_id);

ALTER TABLE project_customer_notice_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE project_customer_notice_preferences FORCE ROW LEVEL SECURITY;
CREATE POLICY project_customer_notice_preferences_read ON project_customer_notice_preferences FOR SELECT TO granete_app
    USING (organization_id = app_current_organization_id());
GRANT SELECT ON project_customer_notice_preferences TO granete_app;
REVOKE INSERT, UPDATE, DELETE ON project_customer_notice_preferences FROM granete_app;

CREATE TABLE customer_notices (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL REFERENCES organizations(id),
    project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    milestone TEXT NOT NULL CHECK (milestone IN ('order_ready', 'installation_scheduled')),
    milestone_key TEXT NOT NULL CHECK (char_length(milestone_key) BETWEEN 1 AND 40),
    installation_date DATE NULL,
    occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    status TEXT NOT NULL CHECK (status IN ('pending', 'queued', 'sent', 'failed', 'dismissed', 'superseded')),
    channel TEXT NOT NULL DEFAULT 'email' CHECK (channel = 'email'),
    recipient TEXT NULL CHECK (recipient IS NULL OR char_length(recipient) BETWEEN 3 AND 320),
    subject TEXT NULL CHECK (subject IS NULL OR char_length(subject) BETWEEN 1 AND 300),
    body TEXT NULL CHECK (body IS NULL OR char_length(body) BETWEEN 1 AND 4000),
    requested_by UUID NULL REFERENCES users(id),
    requested_at TIMESTAMPTZ NULL,
    attempts INT NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    sent_at TIMESTAMPTZ NULL,
    failure_reason TEXT NULL CHECK (failure_reason IS NULL OR char_length(failure_reason) <= 500),
    closed_by UUID NULL REFERENCES users(id),
    closed_at TIMESTAMPTZ NULL,
    close_reason TEXT NULL CHECK (close_reason IN ('dismissed', 'project_opted_out', 'rescheduled', 'date_cleared')),
    CONSTRAINT customer_notices_milestone_key UNIQUE (project_id, milestone, milestone_key),
    CONSTRAINT customer_notices_installation_date CHECK (
        (milestone = 'installation_scheduled' AND installation_date IS NOT NULL)
        OR (milestone = 'order_ready' AND installation_date IS NULL AND milestone_key = 'ready')
    ),
    CONSTRAINT customer_notices_sent_at CHECK ((status = 'sent') = (sent_at IS NOT NULL)),
    CONSTRAINT customer_notices_requested CHECK (
        status NOT IN ('queued', 'sent', 'failed')
        OR (recipient IS NOT NULL AND subject IS NOT NULL AND body IS NOT NULL AND requested_at IS NOT NULL AND requested_by IS NOT NULL)
    ),
    CONSTRAINT customer_notices_closed CHECK ((status IN ('dismissed', 'superseded')) = (closed_at IS NOT NULL AND close_reason IS NOT NULL))
);

CREATE INDEX idx_customer_notices_project ON customer_notices (project_id, occurred_at DESC);
CREATE INDEX idx_customer_notices_organization ON customer_notices (organization_id);

ALTER TABLE customer_notices ENABLE ROW LEVEL SECURITY;
ALTER TABLE customer_notices FORCE ROW LEVEL SECURITY;
CREATE POLICY customer_notices_read ON customer_notices FOR SELECT TO granete_app
    USING (organization_id = app_current_organization_id());
GRANT SELECT ON customer_notices TO granete_app;
REVOKE INSERT, UPDATE, DELETE ON customer_notices FROM granete_app;

-- A project is "ready" when it has module units and every one of them reached
-- packaged or a later physical status.
CREATE FUNCTION customer_notice_units_packaged(p_units JSONB)
RETURNS BOOLEAN
LANGUAGE sql
IMMUTABLE
SET search_path = pg_catalog, public
AS $$
    SELECT COALESCE(jsonb_typeof(p_units) = 'array', FALSE)
       AND jsonb_array_length(p_units) > 0
       AND NOT EXISTS (
           SELECT 1 FROM jsonb_array_elements(p_units) unit
            WHERE COALESCE(unit->>'status', '') NOT IN ('packaged', 'loaded', 'installed')
       )
$$;

-- Milestone detection on every write path of projects (generic save, floor
-- commands, internal messages…): the server is the authority, never a client.
CREATE FUNCTION detect_customer_notice_milestones()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
SET row_security = off
AS $$
DECLARE
    v_org UUID := COALESCE(NEW.sales_organization_id, NEW.organization_id);
    v_enabled BOOLEAN;
BEGIN
    -- A notice about a date that is no longer the scheduled one must never be
    -- sent, whatever the settings say now.
    IF TG_OP = 'UPDATE' AND NEW.installation_scheduled_date IS DISTINCT FROM OLD.installation_scheduled_date THEN
        UPDATE customer_notices
           SET status = 'superseded', closed_at = NOW(),
               close_reason = CASE WHEN NEW.installation_scheduled_date IS NULL THEN 'date_cleared' ELSE 'rescheduled' END
         WHERE project_id = NEW.id AND milestone = 'installation_scheduled'
           AND status IN ('pending', 'failed')
           AND installation_date IS DISTINCT FROM NEW.installation_scheduled_date;
    END IF;

    IF v_org IS NULL THEN
        RETURN NULL;
    END IF;
    SELECT enabled INTO v_enabled FROM customer_notice_settings WHERE organization_id = v_org;
    IF NOT COALESCE(v_enabled, FALSE) THEN
        RETURN NULL;
    END IF;
    IF EXISTS (SELECT 1 FROM project_customer_notice_preferences WHERE project_id = NEW.id AND NOT enabled) THEN
        RETURN NULL;
    END IF;

    -- Only the transition into "every unit packaged" is the fact: enabling
    -- notices later never produces a late notice for an old milestone.
    IF customer_notice_units_packaged(NEW.module_units)
       AND (TG_OP = 'INSERT' OR NOT customer_notice_units_packaged(OLD.module_units)) THEN
        INSERT INTO customer_notices (organization_id, project_id, milestone, milestone_key, status)
        VALUES (v_org, NEW.id, 'order_ready', 'ready', 'pending')
        ON CONFLICT (project_id, milestone, milestone_key) DO NOTHING;
    END IF;

    IF NEW.installation_scheduled_date IS NOT NULL
       AND (TG_OP = 'INSERT' OR NEW.installation_scheduled_date IS DISTINCT FROM OLD.installation_scheduled_date) THEN
        INSERT INTO customer_notices (organization_id, project_id, milestone, milestone_key, installation_date, status)
        VALUES (v_org, NEW.id, 'installation_scheduled', to_char(NEW.installation_scheduled_date, 'YYYY-MM-DD'), NEW.installation_scheduled_date, 'pending')
        ON CONFLICT (project_id, milestone, milestone_key) DO UPDATE
           SET status = 'pending', occurred_at = NOW(), closed_at = NULL, close_reason = NULL, closed_by = NULL,
               recipient = NULL, subject = NULL, body = NULL, requested_by = NULL, requested_at = NULL, failure_reason = NULL
         WHERE customer_notices.status = 'superseded';
    END IF;
    RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION detect_customer_notice_milestones() FROM PUBLIC;

CREATE TRIGGER trg_projects_customer_notice_milestones
    AFTER INSERT OR UPDATE OF module_units, installation_scheduled_date ON projects
    FOR EACH ROW EXECUTE FUNCTION detect_customer_notice_milestones();

-- The caller's organization when it is writable and backed by the caller's
-- live active membership (same binding as confirm_quote_delivery, 000193).
CREATE FUNCTION customer_notice_actor_organization()
RETURNS UUID
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
    actor_organization UUID := public.app_current_organization_id();
BEGIN
    IF actor_organization IS NULL OR NOT public.app_can_write_organization(actor_organization) THEN
        RETURN NULL;
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM public.memberships membership
         WHERE membership.id = public.app_current_membership_id()
           AND membership.user_id = public.app_current_user_id()
           AND membership.organization_id = actor_organization
           AND membership.status = 'active'
    ) THEN
        RETURN NULL;
    END IF;
    RETURN actor_organization;
END
$$;
REVOKE ALL ON FUNCTION customer_notice_actor_organization() FROM PUBLIC;

-- Does the milestone of a notice still hold for the project right now?
CREATE FUNCTION customer_notice_milestone_holds(p_milestone TEXT, p_installation_date DATE, p_units JSONB, p_scheduled DATE)
RETURNS BOOLEAN
LANGUAGE sql
IMMUTABLE
SET search_path = pg_catalog, public
AS $$
    SELECT CASE p_milestone
        WHEN 'order_ready' THEN customer_notice_units_packaged(p_units)
        WHEN 'installation_scheduled' THEN p_scheduled IS NOT NULL AND p_scheduled = p_installation_date
        ELSE FALSE
    END
$$;

-- The seller sends a pending (or retries a failed) notice. The caller renders
-- the message from the organization's template and enqueues the sealed email
-- in the same transaction. Answers 'queued' or the refusal reason:
-- not_found | not_sendable | disabled | milestone_stale.
CREATE FUNCTION request_customer_notice_email(p_project_id UUID, p_notice_id UUID, p_recipient TEXT, p_subject TEXT, p_body TEXT)
RETURNS TEXT
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public
SET row_security = off
AS $$
DECLARE
    v_org UUID := customer_notice_actor_organization();
    v_units JSONB;
    v_scheduled DATE;
    v_project_org UUID;
    n customer_notices%ROWTYPE;
BEGIN
    IF v_org IS NULL THEN
        RETURN 'not_found';
    END IF;
    -- Project first, then the notice: the same lock order as the milestone
    -- trigger (which runs while the project row is locked).
    SELECT module_units, installation_scheduled_date, COALESCE(sales_organization_id, organization_id)
      INTO v_units, v_scheduled, v_project_org
      FROM projects WHERE id = p_project_id FOR UPDATE;
    IF NOT FOUND OR v_project_org IS DISTINCT FROM v_org THEN
        RETURN 'not_found';
    END IF;
    SELECT * INTO n FROM customer_notices
     WHERE id = p_notice_id AND project_id = p_project_id AND organization_id = v_org FOR UPDATE;
    IF NOT FOUND THEN
        RETURN 'not_found';
    END IF;
    IF n.status NOT IN ('pending', 'failed') THEN
        RETURN 'not_sendable';
    END IF;
    IF NOT COALESCE((SELECT enabled FROM customer_notice_settings WHERE organization_id = v_org), FALSE)
       OR EXISTS (SELECT 1 FROM project_customer_notice_preferences WHERE project_id = p_project_id AND NOT enabled) THEN
        RETURN 'disabled';
    END IF;
    IF NOT customer_notice_milestone_holds(n.milestone, n.installation_date, v_units, v_scheduled) THEN
        RETURN 'milestone_stale';
    END IF;
    UPDATE customer_notices
       SET status = 'queued', recipient = p_recipient, subject = p_subject, body = p_body,
           requested_by = public.app_current_user_id(), requested_at = NOW(),
           attempts = attempts + 1, failure_reason = NULL
     WHERE id = n.id;
    INSERT INTO security_audit_events (event_type, schema_version, actor_user_id, organization_id, details)
    VALUES ('customer_notice_requested', 1, public.app_current_user_id(), v_org,
            jsonb_build_object('notice_id', n.id, 'project_id', n.project_id, 'milestone', n.milestone,
                               'milestone_key', n.milestone_key, 'channel', n.channel, 'attempt', n.attempts + 1));
    RETURN 'queued';
END
$$;
REVOKE ALL ON FUNCTION request_customer_notice_email(UUID, UUID, TEXT, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION request_customer_notice_email(UUID, UUID, TEXT, TEXT, TEXT) TO granete_app;

-- The seller dismisses a pending or failed notice: it stays in the history.
CREATE FUNCTION dismiss_customer_notice(p_project_id UUID, p_notice_id UUID)
RETURNS BOOLEAN
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public
SET row_security = off
AS $$
DECLARE
    v_org UUID := customer_notice_actor_organization();
    n customer_notices%ROWTYPE;
BEGIN
    IF v_org IS NULL THEN
        RETURN FALSE;
    END IF;
    SELECT * INTO n FROM customer_notices
     WHERE id = p_notice_id AND project_id = p_project_id AND organization_id = v_org FOR UPDATE;
    IF NOT FOUND OR n.status NOT IN ('pending', 'failed') THEN
        RETURN FALSE;
    END IF;
    UPDATE customer_notices
       SET status = 'dismissed', closed_by = public.app_current_user_id(), closed_at = NOW(), close_reason = 'dismissed'
     WHERE id = n.id;
    INSERT INTO security_audit_events (event_type, schema_version, actor_user_id, organization_id, details)
    VALUES ('customer_notice_dismissed', 1, public.app_current_user_id(), v_org,
            jsonb_build_object('notice_id', n.id, 'project_id', n.project_id, 'milestone', n.milestone,
                               'milestone_key', n.milestone_key));
    RETURN TRUE;
END
$$;
REVOKE ALL ON FUNCTION dismiss_customer_notice(UUID, UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION dismiss_customer_notice(UUID, UUID) TO granete_app;

-- «Avisar a este cliente»: only the notifying organization of the project.
-- Turning it off dismisses the pending/failed notices with that reason (the
-- history explains why the customer was not told); turning it on again never
-- revives them: the next real milestone prepares a new one.
CREATE FUNCTION set_project_customer_notice_preference(p_project_id UUID, p_enabled BOOLEAN)
RETURNS BOOLEAN
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public
SET row_security = off
AS $$
DECLARE
    v_org UUID := customer_notice_actor_organization();
    v_project_org UUID;
    v_dismissed INT := 0;
BEGIN
    IF v_org IS NULL OR p_enabled IS NULL THEN
        RETURN FALSE;
    END IF;
    SELECT COALESCE(sales_organization_id, organization_id) INTO v_project_org
      FROM projects WHERE id = p_project_id FOR UPDATE;
    IF NOT FOUND OR v_project_org IS DISTINCT FROM v_org THEN
        RETURN FALSE;
    END IF;
    INSERT INTO project_customer_notice_preferences (project_id, organization_id, enabled, updated_by, updated_at)
    VALUES (p_project_id, v_org, p_enabled, public.app_current_user_id(), NOW())
    ON CONFLICT (project_id) DO UPDATE
       SET enabled = EXCLUDED.enabled, organization_id = EXCLUDED.organization_id,
           updated_by = EXCLUDED.updated_by, updated_at = EXCLUDED.updated_at;
    IF NOT p_enabled THEN
        UPDATE customer_notices
           SET status = 'dismissed', closed_by = public.app_current_user_id(), closed_at = NOW(), close_reason = 'project_opted_out'
         WHERE project_id = p_project_id AND organization_id = v_org AND status IN ('pending', 'failed');
        GET DIAGNOSTICS v_dismissed = ROW_COUNT;
    END IF;
    INSERT INTO security_audit_events (event_type, schema_version, actor_user_id, organization_id, details)
    VALUES ('customer_notice_preference_changed', 1, public.app_current_user_id(), v_org,
            jsonb_build_object('project_id', p_project_id, 'enabled', p_enabled, 'dismissed', v_dismissed));
    RETURN TRUE;
END
$$;
REVOKE ALL ON FUNCTION set_project_customer_notice_preference(UUID, BOOLEAN) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION set_project_customer_notice_preference(UUID, BOOLEAN) TO granete_app;

-- The email worker's outcome: queued → sent (SMTP acceptance, the real send
-- moment) or failed.
CREATE FUNCTION record_customer_notice_outcome(p_notice_id UUID, p_outcome TEXT, p_reason TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public
SET row_security = off
AS $$
DECLARE
    n customer_notices%ROWTYPE;
BEGIN
    IF p_outcome NOT IN ('sent', 'failed') THEN
        RAISE EXCEPTION 'unknown customer notice outcome %', p_outcome;
    END IF;
    SELECT * INTO n FROM customer_notices WHERE id = p_notice_id FOR UPDATE;
    IF NOT FOUND OR n.status <> 'queued' THEN
        RETURN FALSE;
    END IF;
    IF p_outcome = 'sent' THEN
        UPDATE customer_notices SET status = 'sent', sent_at = NOW() WHERE id = n.id;
    ELSE
        UPDATE customer_notices SET status = 'failed', failure_reason = left(p_reason, 500) WHERE id = n.id;
    END IF;
    INSERT INTO security_audit_events (event_type, schema_version, actor_user_id, organization_id, details)
    VALUES (CASE p_outcome WHEN 'sent' THEN 'customer_notice_sent' ELSE 'customer_notice_failed' END, 1,
            n.requested_by, n.organization_id,
            jsonb_build_object('notice_id', n.id, 'project_id', n.project_id, 'milestone', n.milestone,
                               'milestone_key', n.milestone_key, 'channel', n.channel,
                               'reason', CASE WHEN p_outcome = 'failed' THEN left(p_reason, 500) END));
    RETURN TRUE;
END
$$;
REVOKE ALL ON FUNCTION record_customer_notice_outcome(UUID, TEXT, TEXT) FROM PUBLIC;

-- Email outbox: a fourth kind whose ref is the customer notice id; the mark
-- and claim functions report its outcome exactly like the quote kind.
ALTER TABLE email_outbox DROP CONSTRAINT email_outbox_kind_check;
ALTER TABLE email_outbox ADD CONSTRAINT email_outbox_kind_check CHECK (kind IN ('password_reset', 'invitation', 'quote', 'customer_notice'));

CREATE OR REPLACE FUNCTION mark_email_outbox_sent(p_id UUID, p_lease_token UUID)
RETURNS BOOLEAN
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
    v_kind TEXT;
    v_ref TEXT;
BEGIN
    UPDATE email_outbox
       SET status = 'sent', sent_at = NOW(), payload = NULL, lease_token = NULL, last_error = NULL
     WHERE id = p_id AND status = 'pending' AND lease_token = p_lease_token
    RETURNING kind, ref INTO v_kind, v_ref;
    IF NOT FOUND THEN
        RETURN FALSE;
    END IF;
    -- The email already left: the outbox mark must commit even if the
    -- bookkeeping fails (otherwise the row stays leased and the customer gets
    -- the email again every lease period).
    IF v_kind = 'quote' THEN
        BEGIN
            PERFORM record_quote_delivery_outcome(v_ref::uuid, 'sent', NULL, NULL);
        EXCEPTION WHEN OTHERS THEN
            UPDATE email_outbox SET last_error = left('quote delivery bookkeeping failed: ' || SQLSTATE, 500) WHERE id = p_id;
            RAISE WARNING 'quote delivery bookkeeping failed for outbox %: %', p_id, SQLSTATE;
        END;
    ELSIF v_kind = 'customer_notice' THEN
        BEGIN
            PERFORM record_customer_notice_outcome(v_ref::uuid, 'sent', NULL);
        EXCEPTION WHEN OTHERS THEN
            UPDATE email_outbox SET last_error = left('customer notice bookkeeping failed: ' || SQLSTATE, 500) WHERE id = p_id;
            RAISE WARNING 'customer notice bookkeeping failed for outbox %: %', p_id, SQLSTATE;
        END;
    END IF;
    RETURN TRUE;
END
$$;

CREATE OR REPLACE FUNCTION mark_email_outbox_failed(p_id UUID, p_lease_token UUID, p_error TEXT, p_retry_at TIMESTAMPTZ, p_final BOOLEAN)
RETURNS BOOLEAN
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
    v_kind TEXT;
    v_ref TEXT;
BEGIN
    UPDATE email_outbox
       SET status = CASE WHEN p_final THEN 'failed' ELSE 'pending' END,
           next_attempt_at = CASE WHEN p_final THEN next_attempt_at ELSE p_retry_at END,
           payload = CASE WHEN p_final THEN NULL ELSE payload END,
           lease_token = NULL,
           last_error = left(p_error, 500)
     WHERE id = p_id AND status = 'pending' AND lease_token = p_lease_token
    RETURNING kind, ref INTO v_kind, v_ref;
    IF NOT FOUND THEN
        RETURN FALSE;
    END IF;
    IF p_final AND v_kind = 'quote' THEN
        BEGIN
            PERFORM record_quote_delivery_outcome(v_ref::uuid, 'failed', p_error, NULL);
        EXCEPTION WHEN OTHERS THEN
            RAISE WARNING 'quote delivery bookkeeping failed for outbox %: %', p_id, SQLSTATE;
        END;
    ELSIF p_final AND v_kind = 'customer_notice' THEN
        BEGIN
            PERFORM record_customer_notice_outcome(v_ref::uuid, 'failed', p_error);
        EXCEPTION WHEN OTHERS THEN
            RAISE WARNING 'customer notice bookkeeping failed for outbox %: %', p_id, SQLSTATE;
        END;
    END IF;
    RETURN TRUE;
END
$$;

-- Expiry also closes a quote delivery / customer notice as failed (its email
-- never left).
CREATE OR REPLACE FUNCTION claim_email_outbox_batch(p_limit INT, p_lease_seconds INT)
RETURNS TABLE (
    id UUID,
    kind TEXT,
    payload TEXT,
    attempts INT,
    lease_token UUID
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
    expired RECORD;
BEGIN
    FOR expired IN
        UPDATE email_outbox o
           SET status = 'expired', payload = NULL, lease_token = NULL
         WHERE o.status = 'pending' AND o.expires_at <= NOW()
        RETURNING o.kind, o.ref
    LOOP
        IF expired.kind = 'quote' THEN
            BEGIN
                PERFORM record_quote_delivery_outcome(expired.ref::uuid, 'failed', 'el email venció sin poder enviarse', NULL);
            EXCEPTION WHEN OTHERS THEN
                RAISE WARNING 'quote delivery bookkeeping failed for expired %: %', expired.ref, SQLSTATE;
            END;
        ELSIF expired.kind = 'customer_notice' THEN
            BEGIN
                PERFORM record_customer_notice_outcome(expired.ref::uuid, 'failed', 'el email venció sin poder enviarse');
            EXCEPTION WHEN OTHERS THEN
                RAISE WARNING 'customer notice bookkeeping failed for expired %: %', expired.ref, SQLSTATE;
            END;
        END IF;
    END LOOP;

    RETURN QUERY
    WITH due AS (
        SELECT o.id
          FROM email_outbox o
         WHERE o.status = 'pending' AND o.next_attempt_at <= NOW()
         ORDER BY o.next_attempt_at
         LIMIT GREATEST(p_limit, 1)
         FOR UPDATE SKIP LOCKED
    )
    UPDATE email_outbox o
       SET attempts = o.attempts + 1,
           next_attempt_at = NOW() + make_interval(secs => GREATEST(p_lease_seconds, 1)),
           lease_token = gen_random_uuid()
      FROM due
     WHERE o.id = due.id
    RETURNING o.id, o.kind, o.payload, o.attempts, o.lease_token;
END
$$;

-- A notice only disappears with its project (FK cascade): its still-queued
-- email must not reach the customer after the project is gone.
CREATE FUNCTION cancel_customer_notice_email()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
    UPDATE email_outbox
       SET status = 'cancelled', payload = NULL, lease_token = NULL
     WHERE kind = 'customer_notice' AND ref = OLD.id::text AND status = 'pending';
    RETURN OLD;
END
$$;
REVOKE ALL ON FUNCTION cancel_customer_notice_email() FROM PUBLIC;
CREATE TRIGGER trg_customer_notice_cancel_email
    BEFORE DELETE ON customer_notices
    FOR EACH ROW EXECUTE FUNCTION cancel_customer_notice_email();

INSERT INTO rls_policy_inventory (table_name, classification, read_scope, write_scope, rationale)
VALUES
    ('customer_notice_settings', 'tenant-owned', 'current-organization', 'current-organization',
     'Customer notices (#1691): the notifying organization''s on/off switch and editable email templates'),
    ('project_customer_notice_preferences', 'tenant-owned', 'current-organization', 'definer-only',
     'Customer notices (#1691): per-project opt-out of the notifying organization; written only by set_project_customer_notice_preference (tenant + active membership checked)'),
    ('customer_notices', 'tenant-owned', 'current-organization', 'definer-only',
     'Customer notices (#1691): one row per real milestone with its send history; created by the projects milestone trigger, transitions only through request/dismiss/preference functions (tenant + active membership checked) and record_customer_notice_outcome (email worker)')
ON CONFLICT (table_name) DO NOTHING;
