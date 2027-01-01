-- #454: a store created before 000242 still reads the recipes of the factory
-- that created it. That factory can mark it: the store ends as one created now.

-- What the factory of the session may know before it decides. It learns that the
-- store has recipes of its own, not which or how many.
CREATE FUNCTION store_catalog_recipes_review(p_relationship_id UUID)
RETURNS TABLE (store_organization_id UUID, copied BOOLEAN, withheld BOOLEAN, usable BOOLEAN, costs_withheld BOOLEAN, own_recipes BOOLEAN,
    furniture_count BIGINT)
LANGUAGE sql
STABLE
SECURITY DEFINER
ROWS 1
SET search_path = pg_catalog, public, pg_temp
AS $$
    WITH parties AS (
        SELECT r.id, CASE r.type WHEN 'sales_channel' THEN r.target_organization_id ELSE r.source_organization_id END AS store_id,
               CASE r.type WHEN 'sales_channel' THEN r.source_organization_id ELSE r.target_organization_id END AS factory_id
          FROM organization_relationships r
         WHERE r.id = p_relationship_id AND r.type IN ('sales_channel', 'manufacturer')
    ), link AS (
        SELECT p.*, store.created_at, store.parent_organization_id IS NOT DISTINCT FROM p.factory_id AND store.type IN ('store', 'dealer') AS copied
          FROM parties p JOIN organizations store ON store.id = p.store_id
         WHERE p.factory_id = app_current_organization_id() AND app_current_user_id() IS NOT NULL
    ), copies AS (
        SELECT c.id FROM link CROSS JOIN LATERAL copied_catalog_rows(link.store_id, link.factory_id) c WHERE link.copied AND c.kind = 'furniture'
    )
    SELECT link.store_id, link.copied, COALESCE(w.catalog_recipes_withheld, FALSE),
           store_catalog_relationship_allows(link.id, link.store_id, link.factory_id, 'catalog:consume'),
           COALESCE(w.catalog_costs_withheld, FALSE),
           -- The mark covers the whole catalog, so it would hide these from the
           -- store that made them. Same rule as copied_catalog_rows.
           EXISTS (SELECT 1 FROM modules m WHERE m.organization_id = link.store_id AND m.id NOT IN (SELECT id FROM copies))
           OR EXISTS (SELECT 1 FROM structures c WHERE c.organization_id = link.store_id AND c.created_at IS DISTINCT FROM link.created_at
               AND NOT EXISTS (SELECT 1 FROM structures f WHERE f.organization_id = link.factory_id AND f.code = c.code))
           OR EXISTS (SELECT 1 FROM components c WHERE c.organization_id = link.store_id AND c.created_at IS DISTINCT FROM link.created_at
               AND NOT EXISTS (SELECT 1 FROM components f WHERE f.organization_id = link.factory_id AND f.code = c.code))
           OR EXISTS (SELECT 1 FROM agregados c WHERE c.organization_id = link.store_id AND c.created_at IS DISTINCT FROM link.created_at
               AND NOT EXISTS (SELECT 1 FROM agregados f WHERE f.organization_id = link.factory_id AND f.code = c.code)),
           (SELECT count(*) FROM copies)
      FROM link LEFT JOIN workshop_settings w ON w.organization_id = link.store_id
$$;
REVOKE ALL ON FUNCTION store_catalog_recipes_review(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION store_catalog_recipes_review(UUID) TO granete_app;

-- Marks the store (000242). Nothing of its catalog changes.
CREATE FUNCTION withhold_store_catalog_recipes(p_relationship_id UUID)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
    review RECORD;
    store_id UUID;
    factory_id UUID := app_current_organization_id();
BEGIN
    IF app_current_user_id() IS NULL OR factory_id IS NULL OR app_current_support_session_id() IS NOT NULL
        OR NOT app_can_write_organization(factory_id) THEN
        RAISE EXCEPTION 'withholding the recipes of a store is not authorized (#454)' USING ERRCODE = '42501';
    END IF;
    -- A suspension either happened before or waits.
    PERFORM 1 FROM organization_relationships WHERE id = p_relationship_id FOR SHARE;
    SELECT r.store_organization_id INTO store_id FROM store_catalog_recipes_review(p_relationship_id) r;
    IF store_id IS NULL THEN
        RAISE EXCEPTION 'this workshop is not the factory of the store (#454)' USING ERRCODE = '42501';
    END IF;
    -- One at a time.
    PERFORM 1 FROM workshop_settings WHERE organization_id = store_id FOR UPDATE;
    SELECT * INTO review FROM store_catalog_recipes_review(p_relationship_id);
    IF NOT review.copied OR review.withheld OR NOT review.usable OR NOT review.costs_withheld OR review.own_recipes THEN
        RAISE EXCEPTION 'the recipes of this store cannot be withheld now (#454)' USING ERRCODE = '23514', CONSTRAINT = 'store_catalog_recipes_ready';
    END IF;
    UPDATE workshop_settings SET catalog_recipes_withheld = TRUE WHERE organization_id = store_id;
END
$$;
REVOKE ALL ON FUNCTION withhold_store_catalog_recipes(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION withhold_store_catalog_recipes(UUID) TO granete_app;
