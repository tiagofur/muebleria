-- #456: what follows an accepted order: the factory commits to a date, moves it
-- forward and finishes it. It says how the order goes, not how the workshop
-- floor does: it reads and writes nothing of the production releases.

ALTER TABLE manufacturing_orders ADD COLUMN committed_date DATE;
ALTER TABLE manufacturing_orders ADD CONSTRAINT manufacturing_orders_committed
    CHECK ((committed_date IS NOT NULL) = (status IN ('scheduled', 'in_production', 'ready_to_ship', 'completed')));
ALTER TABLE manufacturing_order_events ADD COLUMN committed_date DATE;

-- Which side moves an order from one state to another. The state machine of the
-- server (internal/domain/manufacturing_order.go) is the same list.
CREATE OR REPLACE FUNCTION manufacturing_order_mover(p_from TEXT, p_to TEXT)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
SET search_path = pg_catalog, pg_temp
AS $$
    SELECT CASE
        WHEN p_from IN ('submitted', 'resubmitted') AND p_to = 'factory_review' THEN 'factory'
        WHEN p_from = 'factory_review' AND p_to IN ('clarification_required', 'accepted', 'rejected') THEN 'factory'
        WHEN p_from = 'accepted' AND p_to = 'scheduled' THEN 'factory'
        -- The same state twice is another date for the same work.
        WHEN p_from IN ('scheduled', 'in_production') AND p_to = p_from THEN 'factory'
        WHEN p_from = 'scheduled' AND p_to = 'in_production' THEN 'factory'
        WHEN p_from = 'in_production' AND p_to = 'ready_to_ship' THEN 'factory'
        WHEN p_from = 'ready_to_ship' AND p_to = 'completed' THEN 'factory'
        WHEN p_from = 'clarification_required' AND p_to = 'resubmitted' THEN 'store'
        WHEN p_from IN ('submitted', 'factory_review', 'clarification_required', 'resubmitted') AND p_to = 'cancelled' THEN 'store'
        -- What the factory accepted only the factory cancels, before it produces.
        WHEN p_from IN ('accepted', 'scheduled') AND p_to = 'cancelled' THEN 'factory'
    END
$$;

DROP FUNCTION move_manufacturing_order(UUID, BIGINT, TEXT, TEXT, UUID, DATE);
-- Moves an order. The quote and the requested date are only for answering a
-- question; the committed date, for scheduling it or changing that date.
CREATE FUNCTION move_manufacturing_order(p_order_id UUID, p_expected_version BIGINT, p_to TEXT, p_note TEXT, p_quote_revision_id UUID, p_requested_date DATE, p_committed_date DATE)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
    acting UUID := manufacturing_order_actor();
    current manufacturing_orders;
    mover TEXT;
    said TEXT := NULLIF(btrim(p_note), '');
BEGIN
    PERFORM 1 FROM organization_relationships r JOIN manufacturing_orders o ON o.relationship_id = r.id WHERE o.id = p_order_id FOR SHARE OF r;
    -- The same order as submitting: first the project, then the order.
    PERFORM pg_advisory_xact_lock(hashtextextended(project_id::text, 0)) FROM manufacturing_orders WHERE id = p_order_id;
    SELECT * INTO current FROM manufacturing_orders
     WHERE id = p_order_id AND acting IN (sales_organization_id, manufacturing_organization_id) FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'the manufacturing order is not authorized (#456)' USING ERRCODE = '42501', CONSTRAINT = 'manufacturing_orders_actor';
    END IF;
    IF current.version IS DISTINCT FROM p_expected_version THEN
        RAISE EXCEPTION 'the manufacturing order changed (#456)' USING ERRCODE = '23514', CONSTRAINT = 'manufacturing_orders_version';
    END IF;
    mover := manufacturing_order_mover(current.status, p_to);
    IF mover IS DISTINCT FROM (CASE acting WHEN current.manufacturing_organization_id THEN 'factory' ELSE 'store' END) THEN
        RAISE EXCEPTION 'the manufacturing order does not admit this now (#456)' USING ERRCODE = '23514', CONSTRAINT = 'manufacturing_orders_status';
    END IF;
    IF said IS NULL AND (p_to IN ('clarification_required', 'rejected', 'cancelled') OR p_to = current.status) THEN
        RAISE EXCEPTION 'say why (#456)' USING ERRCODE = '23514', CONSTRAINT = 'manufacturing_orders_note';
    END IF;
    -- Until the factory accepts, going on needs the relationship. What was
    -- accepted is finished even if the workshops stop working together.
    IF p_to IN ('factory_review', 'clarification_required', 'resubmitted', 'accepted') AND NOT store_catalog_relationship_allows(current.relationship_id, current.sales_organization_id,
        current.manufacturing_organization_id, CASE mover WHEN 'factory' THEN 'manufacturing_order:review' ELSE 'quote:submit' END) THEN
        RAISE EXCEPTION 'the relationship does not allow it (#456)' USING ERRCODE = '42501', CONSTRAINT = 'manufacturing_orders_factory';
    END IF;
    -- The customer accepted another quote: the factory asks for it first.
    IF p_to = 'accepted' AND NOT EXISTS (
        SELECT 1 FROM manufacturing_order_submissions s JOIN quote_revisions q ON q.id = s.quote_revision_id
         WHERE s.order_id = current.id AND s.number = current.submission_number AND q.status = 'accepted') THEN
        RAISE EXCEPTION 'the quote of the order was replaced (#456)' USING ERRCODE = '23514', CONSTRAINT = 'manufacturing_orders_quote';
    END IF;
    IF (p_to = 'resubmitted') <> (p_quote_revision_id IS NOT NULL) THEN
        RAISE EXCEPTION 'an answer comes with its quote (#456)' USING ERRCODE = '23514', CONSTRAINT = 'manufacturing_orders_quote';
    END IF;
    IF (p_to = 'scheduled' OR p_to = current.status) <> (p_committed_date IS NOT NULL) OR p_committed_date = current.committed_date THEN
        RAISE EXCEPTION 'a schedule comes with its date (#456)' USING ERRCODE = '23514', CONSTRAINT = 'manufacturing_orders_date';
    END IF;
    IF p_to = 'resubmitted' THEN
        current.submission_number := current.submission_number + 1;
        PERFORM pin_manufacturing_order_submission(current, p_quote_revision_id, p_requested_date, said);
    END IF;
    UPDATE manufacturing_orders SET status = p_to, submission_number = current.submission_number, version = version + 1, updated_at = NOW(),
        committed_date = CASE WHEN p_to <> 'cancelled' THEN COALESCE(p_committed_date, committed_date) END WHERE id = current.id;
    INSERT INTO manufacturing_order_events (order_id, version, project_id, sales_organization_id, manufacturing_organization_id, submission_number,
        from_status, to_status, note, committed_date, acting_organization_id, actor_user_id)
    VALUES (current.id, current.version + 1, current.project_id, current.sales_organization_id, current.manufacturing_organization_id, current.submission_number,
        current.status, p_to, said, p_committed_date, acting, app_current_user_id());
END
$$;
REVOKE ALL ON FUNCTION move_manufacturing_order(UUID, BIGINT, TEXT, TEXT, UUID, DATE, DATE) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION move_manufacturing_order(UUID, BIGINT, TEXT, TEXT, UUID, DATE, DATE) TO granete_app;

