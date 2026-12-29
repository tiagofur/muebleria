DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM store_catalog_overlays) THEN
        RAISE EXCEPTION 'cannot roll back 000221: stores keep commercial data of their catalogs (#454)';
    END IF;
END
$$;
DROP TABLE store_catalog_overlays;
DROP FUNCTION guard_store_catalog_overlay();
DELETE FROM rls_policy_inventory WHERE table_name = 'store_catalog_overlays';
