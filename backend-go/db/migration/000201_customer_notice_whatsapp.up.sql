-- #1691 fase 2: avisos al cliente por WhatsApp prellenado con confirmación
-- (mismo modelo que la cotización por WhatsApp de #1650).
--
-- A pending notice can be prepared for WhatsApp: the server renders the
-- message, seals it with the customer's stored phone and the notice becomes
-- "prepared". It only counts as sent when the seller confirms «Ya lo envié»
-- (sent_at = the confirmation, confirmed_by = who). A prepared notice is
-- still open: it can be re-prepared, sent by email instead, dismissed, and
-- it is superseded/opted-out exactly like a pending one.

ALTER TABLE customer_notices ADD COLUMN confirmed_by UUID NULL REFERENCES users(id);

ALTER TABLE customer_notices DROP CONSTRAINT customer_notices_status_check;
ALTER TABLE customer_notices ADD CONSTRAINT customer_notices_status_check
    CHECK (status IN ('pending', 'prepared', 'queued', 'sent', 'failed', 'dismissed', 'superseded'));

ALTER TABLE customer_notices DROP CONSTRAINT customer_notices_channel_check;
ALTER TABLE customer_notices ADD CONSTRAINT customer_notices_channel_check CHECK (channel IN ('email', 'whatsapp'));

-- Email needs a subject; a WhatsApp message is only the body. queued/failed
-- only exist for email (the outbox); prepared only for WhatsApp.
ALTER TABLE customer_notices DROP CONSTRAINT customer_notices_requested;
ALTER TABLE customer_notices ADD CONSTRAINT customer_notices_requested CHECK (
    status NOT IN ('prepared', 'queued', 'sent', 'failed')
    OR (recipient IS NOT NULL AND body IS NOT NULL AND requested_at IS NOT NULL AND requested_by IS NOT NULL
        AND (channel <> 'email' OR subject IS NOT NULL))
);
ALTER TABLE customer_notices ADD CONSTRAINT customer_notices_channel_status CHECK (
    (status NOT IN ('queued', 'failed') OR channel = 'email')
    AND (status <> 'prepared' OR channel = 'whatsapp')
);
ALTER TABLE customer_notices ADD CONSTRAINT customer_notices_confirmed CHECK (
    confirmed_by IS NULL OR (channel = 'whatsapp' AND status = 'sent')
);

-- Milestones: a prepared WhatsApp message about an old date is superseded
-- like a pending one; reopening a superseded notice clears its channel.
CREATE OR REPLACE FUNCTION detect_customer_notice_milestones()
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
           AND status IN ('pending', 'prepared', 'failed')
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
               channel = 'email', recipient = NULL, subject = NULL, body = NULL, requested_by = NULL,
               requested_at = NULL, failure_reason = NULL, confirmed_by = NULL
         WHERE customer_notices.status = 'superseded';
    END IF;
    RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION detect_customer_notice_milestones() FROM PUBLIC;

-- Email: a prepared WhatsApp notice can still go by email instead.
CREATE OR REPLACE FUNCTION request_customer_notice_email(p_project_id UUID, p_notice_id UUID, p_recipient TEXT, p_subject TEXT, p_body TEXT)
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
    IF n.status NOT IN ('pending', 'prepared', 'failed') THEN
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
       SET status = 'queued', channel = 'email', recipient = p_recipient, subject = p_subject, body = p_body,
           requested_by = public.app_current_user_id(), requested_at = NOW(),
           attempts = attempts + 1, failure_reason = NULL
     WHERE id = n.id;
    INSERT INTO security_audit_events (event_type, schema_version, actor_user_id, organization_id, details)
    VALUES ('customer_notice_requested', 1, public.app_current_user_id(), v_org,
            jsonb_build_object('notice_id', n.id, 'project_id', n.project_id, 'milestone', n.milestone,
                               'milestone_key', n.milestone_key, 'channel', 'email', 'attempt', n.attempts + 1));
    RETURN 'queued';
END
$$;
REVOKE ALL ON FUNCTION request_customer_notice_email(UUID, UUID, TEXT, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION request_customer_notice_email(UUID, UUID, TEXT, TEXT, TEXT) TO granete_app;

-- WhatsApp: seal the rendered message with the customer's international
-- phone. Same refusals as email: not_found | not_sendable | disabled |
-- milestone_stale; answers 'prepared'. Re-preparing a prepared notice
-- re-seals it (the message follows the current template and phone).
CREATE FUNCTION prepare_customer_notice_whatsapp(p_project_id UUID, p_notice_id UUID, p_recipient TEXT, p_body TEXT)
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
    IF n.status NOT IN ('pending', 'prepared', 'failed') THEN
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
       SET status = 'prepared', channel = 'whatsapp', recipient = p_recipient, subject = NULL, body = p_body,
           requested_by = public.app_current_user_id(), requested_at = NOW(), failure_reason = NULL
     WHERE id = n.id;
    INSERT INTO security_audit_events (event_type, schema_version, actor_user_id, organization_id, details)
    VALUES ('customer_notice_requested', 1, public.app_current_user_id(), v_org,
            jsonb_build_object('notice_id', n.id, 'project_id', n.project_id, 'milestone', n.milestone,
                               'milestone_key', n.milestone_key, 'channel', 'whatsapp'));
    RETURN 'prepared';
END
$$;
REVOKE ALL ON FUNCTION prepare_customer_notice_whatsapp(UUID, UUID, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION prepare_customer_notice_whatsapp(UUID, UUID, TEXT, TEXT) TO granete_app;

-- «Ya lo envié»: the seller's confirmation is the real send moment. Only a
-- prepared WhatsApp notice whose milestone still holds. Answers 'sent' or
-- not_found | not_confirmable | milestone_stale.
CREATE FUNCTION confirm_customer_notice_whatsapp(p_project_id UUID, p_notice_id UUID)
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
    IF n.status <> 'prepared' OR n.channel <> 'whatsapp' THEN
        RETURN 'not_confirmable';
    END IF;
    IF NOT customer_notice_milestone_holds(n.milestone, n.installation_date, v_units, v_scheduled) THEN
        RETURN 'milestone_stale';
    END IF;
    UPDATE customer_notices
       SET status = 'sent', sent_at = NOW(), confirmed_by = public.app_current_user_id(), attempts = attempts + 1
     WHERE id = n.id;
    INSERT INTO security_audit_events (event_type, schema_version, actor_user_id, organization_id, details)
    VALUES ('customer_notice_sent', 1, public.app_current_user_id(), v_org,
            jsonb_build_object('notice_id', n.id, 'project_id', n.project_id, 'milestone', n.milestone,
                               'milestone_key', n.milestone_key, 'channel', 'whatsapp', 'confirmed', true));
    RETURN 'sent';
END
$$;
REVOKE ALL ON FUNCTION confirm_customer_notice_whatsapp(UUID, UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION confirm_customer_notice_whatsapp(UUID, UUID) TO granete_app;

-- Dismiss and opt-out cover a prepared WhatsApp notice too.
CREATE OR REPLACE FUNCTION dismiss_customer_notice(p_project_id UUID, p_notice_id UUID)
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
    IF NOT FOUND OR n.status NOT IN ('pending', 'prepared', 'failed') THEN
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

CREATE OR REPLACE FUNCTION set_project_customer_notice_preference(p_project_id UUID, p_enabled BOOLEAN)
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
         WHERE project_id = p_project_id AND organization_id = v_org AND status IN ('pending', 'prepared', 'failed');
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

UPDATE rls_policy_inventory
   SET rationale = 'Customer notices (#1691): one row per real milestone with its send history (email or confirmed WhatsApp); created by the projects milestone trigger, transitions only through request/prepare/confirm/dismiss/preference functions (tenant + active membership checked) and record_customer_notice_outcome (email worker)'
 WHERE table_name = 'customer_notices';
