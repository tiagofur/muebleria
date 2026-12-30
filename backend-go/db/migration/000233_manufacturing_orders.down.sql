-- An order is a commitment between two workshops: it is not dropped.
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM manufacturing_orders) THEN
        RAISE EXCEPTION 'cannot roll back 000233: there are manufacturing orders';
    END IF;
END
$$;

DELETE FROM rls_policy_inventory WHERE table_name IN ('manufacturing_orders', 'manufacturing_order_submissions', 'manufacturing_order_items', 'manufacturing_order_events');
DROP FUNCTION move_manufacturing_order(UUID, BIGINT, TEXT, TEXT, UUID, DATE);
DROP FUNCTION submit_manufacturing_order(UUID, UUID, DATE, TEXT);
DROP FUNCTION pin_manufacturing_order_submission(manufacturing_orders, UUID, DATE, TEXT);
DROP FUNCTION manufacturing_order_actor();
DROP TABLE manufacturing_order_events, manufacturing_order_items, manufacturing_order_submissions, manufacturing_orders;
DROP FUNCTION guard_manufacturing_order();
DROP FUNCTION manufacturing_order_mover(TEXT, TEXT);
