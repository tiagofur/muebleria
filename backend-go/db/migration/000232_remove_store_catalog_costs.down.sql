-- The costs that were removed do not come back.
DROP FUNCTION IF EXISTS remove_store_catalog_costs(UUID, BIGINT);
DROP FUNCTION IF EXISTS store_catalog_costs_review(UUID);
DROP FUNCTION IF EXISTS copied_catalog_rows(UUID, UUID);
