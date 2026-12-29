DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM store_catalog_copies) THEN
        RAISE EXCEPTION 'cannot roll back 000222: stores decided what their copied catalogs are (#454)';
    END IF;
    IF EXISTS (SELECT 1 FROM catalog_publication_items WHERE recipe_fingerprint IS NOT NULL) THEN
        RAISE EXCEPTION 'cannot roll back 000222: published versions keep the recipe they can be compared with (#454)';
    END IF;
END
$$;
DROP TABLE store_catalog_copies;
DROP FUNCTION guard_store_catalog_copy();
DROP FUNCTION store_catalog_recipe_matches(UUID, UUID[], TEXT[]);
ALTER TABLE catalog_publication_items DROP COLUMN recipe_fingerprint;
DELETE FROM rls_policy_inventory WHERE table_name = 'store_catalog_copies';
