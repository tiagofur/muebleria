-- #1691 down: remove customer notices and restore the 000193 outbox.

DELETE FROM rls_policy_inventory
 WHERE table_name IN ('customer_notice_settings', 'project_customer_notice_preferences', 'customer_notices');

DROP TRIGGER IF EXISTS trg_projects_customer_notice_milestones ON projects;
DROP TRIGGER IF EXISTS trg_customer_notice_cancel_email ON customer_notices;

DELETE FROM email_outbox WHERE kind = 'customer_notice';
ALTER TABLE email_outbox DROP CONSTRAINT email_outbox_kind_check;
ALTER TABLE email_outbox ADD CONSTRAINT email_outbox_kind_check CHECK (kind IN ('password_reset', 'invitation', 'quote'));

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
    IF v_kind = 'quote' THEN
        -- The email already left: the outbox mark must commit even if the
        -- delivery bookkeeping fails (otherwise the row stays leased and the
        -- customer gets the email again every lease period).
        BEGIN
            PERFORM record_quote_delivery_outcome(v_ref::uuid, 'sent', NULL, NULL);
        EXCEPTION WHEN OTHERS THEN
            UPDATE email_outbox SET last_error = left('quote delivery bookkeeping failed: ' || SQLSTATE, 500) WHERE id = p_id;
            RAISE WARNING 'quote delivery bookkeeping failed for outbox %: %', p_id, SQLSTATE;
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
    END IF;
    RETURN TRUE;
END
$$;

-- Expiry also closes a quote delivery as failed (its email never left).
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

DROP FUNCTION IF EXISTS cancel_customer_notice_email();
DROP FUNCTION IF EXISTS record_customer_notice_outcome(UUID, TEXT, TEXT);
DROP FUNCTION IF EXISTS set_project_customer_notice_preference(UUID, BOOLEAN);
DROP FUNCTION IF EXISTS dismiss_customer_notice(UUID, UUID);
DROP FUNCTION IF EXISTS request_customer_notice_email(UUID, UUID, TEXT, TEXT, TEXT);
DROP FUNCTION IF EXISTS customer_notice_milestone_holds(TEXT, DATE, JSONB, DATE);
DROP FUNCTION IF EXISTS customer_notice_actor_organization();
DROP FUNCTION IF EXISTS detect_customer_notice_milestones();
DROP FUNCTION IF EXISTS customer_notice_units_packaged(JSONB);

DROP TABLE IF EXISTS customer_notices;
DROP TABLE IF EXISTS project_customer_notice_preferences;
DROP TABLE IF EXISTS customer_notice_settings;
