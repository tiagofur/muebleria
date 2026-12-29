DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM store_catalog_subscriptions) THEN
        RAISE EXCEPTION 'cannot roll back 000220: stores subscribed to catalogs (#454)';
    END IF;
END
$$;
DROP FUNCTION subscribed_catalog_version(UUID);
DROP FUNCTION store_catalog_publication_items(UUID);
DROP FUNCTION store_catalog_publication(UUID);
DROP FUNCTION store_can_read_catalog_publication(UUID);
DROP FUNCTION offered_catalog_publication(UUID);
DROP TABLE store_catalog_applied_publications;
DROP TABLE store_catalog_subscriptions;
DROP FUNCTION record_store_catalog_application();
DROP FUNCTION guard_store_catalog_subscription();
DROP FUNCTION store_catalog_relationship_allows(UUID, UUID, UUID, TEXT);
DELETE FROM rls_policy_inventory WHERE table_name IN ('store_catalog_subscriptions', 'store_catalog_applied_publications');
