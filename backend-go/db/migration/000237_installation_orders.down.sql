-- Who was asked to install is a commitment between workshops: it is not dropped.
-- What the migration recorded by itself is rebuilt by running it again.
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM installation_order_events WHERE action <> 'backfill') THEN
        RAISE EXCEPTION 'cannot roll back 000237: there are installation orders';
    END IF;
END
$$;

DELETE FROM rls_policy_inventory WHERE table_name IN ('installation_orders', 'installation_order_events');
DROP FUNCTION record_installation_audit(UUID, TEXT, TEXT, JSONB);
DROP FUNCTION installation_order_names(UUID[]);
DROP FUNCTION move_installation_order(UUID, BIGINT, TEXT, TEXT, UUID, TEXT, DATE, DATE, TEXT);
DROP FUNCTION create_installation_order(UUID, TEXT, UUID, TEXT, DATE, DATE, TEXT);
DROP FUNCTION set_installation_installer(installation_orders, TEXT, UUID);
DROP FUNCTION installation_relationship_allows(UUID, UUID, UUID);
DROP FUNCTION installation_order_actor();
DROP TABLE installation_order_events, installation_orders;
DROP FUNCTION guard_installation_order();
