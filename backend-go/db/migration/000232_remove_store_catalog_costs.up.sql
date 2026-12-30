-- #455: a store created before 000231 still has what its furniture costs the
-- factory that created it. When its prices are ready, that factory takes those
-- costs away: the store ends as one created now. It cannot be undone.

-- A row came from the factory when it has the code of one of the factory, or
-- when it was written together with the store. What the store added with codes
-- of its own is not the factory's. Nobody else calls it.
CREATE FUNCTION copied_catalog_rows(p_store_id UUID, p_factory_id UUID)
RETURNS TABLE (kind TEXT, id UUID, cost NUMERIC)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
    WITH store AS (SELECT o.id, o.created_at FROM organizations o WHERE o.id = p_store_id)
    SELECT 'board', c.id, c.board_price FROM material_boards c JOIN store ON store.id = c.organization_id
     WHERE c.created_at = store.created_at OR EXISTS (SELECT 1 FROM material_boards f WHERE f.organization_id = p_factory_id AND f.code = c.code)
    UNION ALL
    SELECT 'edge', c.id, c.cost_per_ml FROM edge_bands c JOIN store ON store.id = c.organization_id
     WHERE c.created_at = store.created_at OR EXISTS (SELECT 1 FROM edge_bands f WHERE f.organization_id = p_factory_id AND f.code = c.code)
    UNION ALL
    SELECT 'hardware', c.id, c.cost_per_unit FROM hardwares c JOIN store ON store.id = c.organization_id
     WHERE c.created_at = store.created_at OR EXISTS (SELECT 1 FROM hardwares f WHERE f.organization_id = p_factory_id AND f.code = c.code)
    UNION ALL
    SELECT 'furniture', c.id, c.base_labor_cost FROM modules c JOIN store ON store.id = c.organization_id
     WHERE c.created_at = store.created_at OR EXISTS (SELECT 1 FROM modules f WHERE f.organization_id = p_factory_id AND f.code = c.code)
$$;
REVOKE ALL ON FUNCTION copied_catalog_rows(UUID, UUID) FROM PUBLIC;

-- What the factory of the session may know before it decides. Nothing of what
-- the store charges, of its own furniture or of who else it works with: only
-- whether it is ready.
CREATE FUNCTION store_catalog_costs_review(p_relationship_id UUID)
RETURNS TABLE (store_organization_id UUID, copied BOOLEAN, withheld BOOLEAN, usable BOOLEAN, priced BOOLEAN, store_ready BOOLEAN,
    cost_count BIGINT, furniture_count BIGINT, priced_furniture_count BIGINT)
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
        SELECT p.*, store.parent_organization_id IS NOT DISTINCT FROM p.factory_id AND store.type IN ('store', 'dealer') AS copied
          FROM parties p JOIN organizations store ON store.id = p.store_id
         WHERE p.factory_id = app_current_organization_id() AND app_current_user_id() IS NOT NULL
    ), copies AS (
        SELECT c.* FROM link CROSS JOIN LATERAL copied_catalog_rows(link.store_id, link.factory_id) c WHERE link.copied
    ), prices AS (
        SELECT used.product_id
          FROM link
         CROSS JOIN LATERAL (SELECT * FROM partner_price_policies r WHERE r.relationship_id = link.id AND r.effective_from <= NOW() ORDER BY r.version DESC LIMIT 1) p
          JOIN factory_price_books b ON b.id = p.price_book_id AND b.status = 'active'
           AND b.effective_from <= NOW() AND (b.effective_to IS NULL OR b.effective_to > NOW())
         CROSS JOIN LATERAL jsonb_to_recordset(p.prices) AS line(product_id UUID)
          JOIN store_catalog_subscriptions s ON s.relationship_id = link.id AND s.status = 'active'
          JOIN catalog_publication_items used ON used.publication_id = s.current_publication_id AND used.product_id = line.product_id
          JOIN catalog_publication_items listed ON listed.publication_id = b.publication_id AND listed.product_id = line.product_id
         WHERE used.checksum = listed.checksum AND used.recipe_fingerprint = listed.recipe_fingerprint
    )
    SELECT link.store_id, link.copied,
           COALESCE((SELECT w.catalog_costs_withheld FROM workshop_settings w WHERE w.organization_id = link.store_id), FALSE),
           store_catalog_relationship_allows(link.id, link.store_id, link.factory_id, 'catalog:consume'),
           EXISTS (SELECT 1 FROM prices),
           -- Every factory it sells for: all its projects lose the calculated price.
           NOT EXISTS (
               SELECT 1 FROM parties mine
                 JOIN organization_relationships r ON (r.type = 'sales_channel' AND r.target_organization_id = mine.store_id)
                   OR (r.type = 'manufacturer' AND r.source_organization_id = mine.store_id)
                CROSS JOIN LATERAL (SELECT CASE r.type WHEN 'sales_channel' THEN r.source_organization_id ELSE r.target_organization_id END AS id) maker
                WHERE store_catalog_relationship_allows(r.id, mine.store_id, maker.id, 'catalog:consume')
                  AND NOT EXISTS (SELECT 1 FROM store_retail_policies own
                       WHERE own.store_organization_id = mine.store_id AND own.factory_organization_id = maker.id AND own.effective_from <= NOW())),
           (SELECT count(*) FROM copies WHERE cost > 0),
           (SELECT count(*) FROM copies WHERE kind = 'furniture'),
           (SELECT count(*) FROM copies
              JOIN store_catalog_copies c ON c.module_id = copies.id AND c.store_organization_id = link.store_id
               AND c.factory_organization_id = link.factory_id AND c.decision = 'linked'
             WHERE copies.kind = 'furniture' AND c.product_id IN (SELECT product_id FROM prices))
      FROM link
$$;
REVOKE ALL ON FUNCTION store_catalog_costs_review(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION store_catalog_costs_review(UUID) TO granete_app;

-- Takes the costs away and marks the store (000231). The caller says how many
-- pieces of furniture it saw without a price: with another number it has to
-- look again.
CREATE FUNCTION remove_store_catalog_costs(p_relationship_id UUID, p_unpriced BIGINT)
RETURNS BIGINT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
    review RECORD;
    store_id UUID;
    factory_id UUID := app_current_organization_id();
    removed BIGINT;
    changed BIGINT;
BEGIN
    IF app_current_user_id() IS NULL OR factory_id IS NULL OR app_current_support_session_id() IS NOT NULL
        OR NOT app_can_write_organization(factory_id) THEN
        RAISE EXCEPTION 'removing the costs of a store is not authorized (#455)' USING ERRCODE = '42501';
    END IF;
    -- A suspension either happened before or waits.
    PERFORM 1 FROM organization_relationships WHERE id = p_relationship_id FOR SHARE;
    SELECT r.store_organization_id INTO store_id FROM store_catalog_costs_review(p_relationship_id) r;
    IF store_id IS NULL THEN
        RAISE EXCEPTION 'this workshop is not the factory of the store (#455)' USING ERRCODE = '42501';
    END IF;
    -- One at a time, and neither side changes its prices meanwhile.
    PERFORM pg_advisory_xact_lock_shared(hashtextextended('partner_price_policies:' || p_relationship_id::text, 0));
    INSERT INTO workshop_settings (organization_id) VALUES (store_id) ON CONFLICT DO NOTHING;
    PERFORM 1 FROM workshop_settings WHERE organization_id = store_id FOR UPDATE;
    SELECT * INTO review FROM store_catalog_costs_review(p_relationship_id);
    IF NOT review.copied OR review.withheld OR NOT review.usable OR NOT review.priced OR NOT review.store_ready
        OR review.priced_furniture_count = 0 THEN
        RAISE EXCEPTION 'this store is not ready to lose the costs (#455)' USING ERRCODE = '23514', CONSTRAINT = 'store_catalog_costs_ready';
    END IF;
    IF p_unpriced IS DISTINCT FROM review.furniture_count - review.priced_furniture_count THEN
        RAISE EXCEPTION 'the furniture without a price changed (#455)' USING ERRCODE = '23514', CONSTRAINT = 'store_catalog_costs_seen';
    END IF;

    removed := 0;
    UPDATE material_boards t SET board_price = 0, version = t.version + 1, updated_at = NOW()
      FROM copied_catalog_rows(store_id, factory_id) c WHERE c.kind = 'board' AND c.id = t.id AND c.cost > 0;
    GET DIAGNOSTICS changed = ROW_COUNT;
    removed := removed + changed;
    UPDATE edge_bands t SET cost_per_ml = 0, version = t.version + 1, updated_at = NOW()
      FROM copied_catalog_rows(store_id, factory_id) c WHERE c.kind = 'edge' AND c.id = t.id AND c.cost > 0;
    GET DIAGNOSTICS changed = ROW_COUNT;
    removed := removed + changed;
    UPDATE hardwares t SET cost_per_unit = 0, version = t.version + 1, updated_at = NOW()
      FROM copied_catalog_rows(store_id, factory_id) c WHERE c.kind = 'hardware' AND c.id = t.id AND c.cost > 0;
    GET DIAGNOSTICS changed = ROW_COUNT;
    removed := removed + changed;
    UPDATE modules t SET base_labor_cost = 0, version = t.version + 1, updated_at = NOW()
      FROM copied_catalog_rows(store_id, factory_id) c WHERE c.kind = 'furniture' AND c.id = t.id AND c.cost > 0;
    GET DIAGNOSTICS changed = ROW_COUNT;
    removed := removed + changed;
    UPDATE workshop_settings SET catalog_costs_withheld = TRUE WHERE organization_id = store_id;
    RETURN removed;
END
$$;
REVOKE ALL ON FUNCTION remove_store_catalog_costs(UUID, BIGINT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION remove_store_catalog_costs(UUID, BIGINT) TO granete_app;
