DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM quote_revision_catalogs) THEN
        RAISE EXCEPTION 'cannot roll back 000223: quotes keep the catalog version they were made with (#454)';
    END IF;
END
$$;
DROP TABLE quote_revision_catalog_items;
DROP TABLE quote_revision_catalogs;
DROP FUNCTION guard_quote_revision_catalog();
DROP FUNCTION guard_quote_revision_catalog_item();
DROP FUNCTION protect_quote_revision_catalog();
DELETE FROM rls_policy_inventory WHERE table_name IN ('quote_revision_catalogs', 'quote_revision_catalog_items');
