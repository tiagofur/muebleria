-- #459: how far each store is from its first quote with the catalog and the
-- prices of a factory. Each side only reads its own rows, so the facts of the
-- other one come from here: whether something is decided and how many pieces of
-- furniture can be quoted. Never a price, a person or a piece of furniture.
CREATE FUNCTION store_setups()
RETURNS TABLE (relationship_id UUID, store_id UUID, store_name TEXT, factory_id UUID, factory_name TEXT, can_enter BOOLEAN,
    invited BOOLEAN, usable BOOLEAN, team_joined BOOLEAN, team_invited BOOLEAN, published BOOLEAN, subscribed BOOLEAN,
    product_count BIGINT, linked_count BIGINT, purchase_current BOOLEAN, purchase_scheduled BOOLEAN, priced_count BIGINT, sellable_count BIGINT,
    retail_current BOOLEAN, retail_scheduled BOOLEAN, costs_withheld BOOLEAN)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
    WITH parties AS (
        SELECT r.id, r.status, CASE r.type WHEN 'sales_channel' THEN r.target_organization_id ELSE r.source_organization_id END AS store_id,
               CASE r.type WHEN 'sales_channel' THEN r.source_organization_id ELSE r.target_organization_id END AS factory_id
          FROM organization_relationships r
         WHERE r.type IN ('sales_channel', 'manufacturer') AND r.status IN ('invited', 'active', 'suspended')
           AND app_current_user_id() IS NOT NULL
           AND app_current_organization_id() IN (r.source_organization_id, r.target_organization_id)
    )
    SELECT p.id, p.store_id, store.name, p.factory_id, factory.name,
           EXISTS (SELECT 1 FROM memberships m WHERE m.organization_id = p.store_id AND m.user_id = app_current_user_id() AND m.status = 'active')
               AND store.status = 'active',
           p.status = 'invited',
           store_catalog_relationship_allows(p.id, p.store_id, p.factory_id, 'catalog:consume'),
           -- Who created the store from the factory is not its team.
           EXISTS (SELECT 1 FROM memberships m WHERE m.organization_id = p.store_id AND m.status = 'active'
               AND NOT EXISTS (SELECT 1 FROM memberships f WHERE f.organization_id = p.factory_id AND f.user_id = m.user_id AND f.status = 'active')),
           EXISTS (SELECT 1 FROM invitations i WHERE i.organization_id = p.store_id AND i.status IN ('pending', 'delivered', 'opened') AND i.expires_at > NOW()),
           EXISTS (SELECT 1 FROM catalog_publications c WHERE c.organization_id = p.factory_id AND c.status = 'published'),
           used.publication_id IS NOT NULL,
           (SELECT count(*) FROM catalog_publication_items i WHERE i.publication_id = used.publication_id),
           COALESCE(linked.total, 0),
           bought.price_book_id IS NOT NULL,
           EXISTS (SELECT 1 FROM partner_price_policies n WHERE n.relationship_id = p.id AND n.effective_from > NOW() AND n.price_book_id IS NOT NULL),
           COALESCE(cardinality(priced.product_ids), 0),
           COALESCE(linked.priced, 0),
           EXISTS (SELECT 1 FROM store_retail_policies s WHERE s.store_organization_id = p.store_id AND s.factory_organization_id = p.factory_id AND s.effective_from <= NOW()),
           EXISTS (SELECT 1 FROM store_retail_policies s WHERE s.store_organization_id = p.store_id AND s.factory_organization_id = p.factory_id AND s.effective_from > NOW()),
           COALESCE((SELECT w.catalog_costs_withheld FROM workshop_settings w WHERE w.organization_id = p.store_id), FALSE)
      FROM parties p
      JOIN organizations store ON store.id = p.store_id
      JOIN organizations factory ON factory.id = p.factory_id
      LEFT JOIN LATERAL (SELECT s.current_publication_id AS publication_id FROM store_catalog_subscriptions s
           WHERE s.relationship_id = p.id AND s.status = 'active' LIMIT 1) used ON TRUE
      LEFT JOIN LATERAL (
          SELECT b.id AS price_book_id, b.publication_id, policy.prices
            FROM (SELECT * FROM partner_price_policies r WHERE r.relationship_id = p.id AND r.effective_from <= NOW() ORDER BY r.version DESC LIMIT 1) policy
            JOIN factory_price_books b ON b.id = policy.price_book_id AND b.status = 'active'
             AND b.effective_from <= NOW() AND (b.effective_to IS NULL OR b.effective_to > NOW())) bought ON TRUE
      -- The rule of store_partner_prices: only what the list has exactly the same.
      LEFT JOIN LATERAL (
          SELECT array_agg(mine.product_id) AS product_ids
            FROM jsonb_to_recordset(bought.prices) AS line(product_id UUID)
            JOIN catalog_publication_items mine ON mine.publication_id = used.publication_id AND mine.product_id = line.product_id
            JOIN catalog_publication_items listed ON listed.publication_id = bought.publication_id AND listed.product_id = line.product_id
           WHERE mine.checksum = listed.checksum AND mine.recipe_fingerprint = listed.recipe_fingerprint) priced ON TRUE
      LEFT JOIN LATERAL (
          SELECT count(*) AS total, count(*) FILTER (WHERE c.product_id = ANY (priced.product_ids)) AS priced
            FROM store_catalog_copies c
            JOIN catalog_publication_items i ON i.publication_id = used.publication_id AND i.product_id = c.product_id
           WHERE c.store_organization_id = p.store_id AND c.factory_organization_id = p.factory_id AND c.decision = 'linked') linked ON TRUE
     ORDER BY CASE WHEN p.store_id = app_current_organization_id() THEN factory.name ELSE store.name END, p.id
$$;
REVOKE ALL ON FUNCTION store_setups() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION store_setups() TO granete_app;
