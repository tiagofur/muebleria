DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM catalog_publications) THEN
        RAISE EXCEPTION 'cannot roll back 000219: there are catalog publications (#454)';
    END IF;
END
$$;
DROP TABLE catalog_publication_items;
DROP TABLE catalog_publications;
DROP FUNCTION guard_catalog_publication_item();
DROP FUNCTION guard_catalog_publication();
DELETE FROM rls_policy_inventory WHERE table_name IN ('catalog_publications', 'catalog_publication_items');
