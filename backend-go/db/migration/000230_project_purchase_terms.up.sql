-- #455: what a store pays for the units of a project that is still open, so
-- that its live price is the one its quote will have. Until now the terms
-- answered only to the quote being written. They carry the costs of the
-- factory: they answer only to the store that owns the project, while its
-- factory gives it prices, and no answer of the API carries them.

-- The one rule of both functions. Nobody else calls it.
CREATE FUNCTION store_purchase_terms(p_relationship_id UUID, p_store_id UUID, p_factory_id UUID, p_publication_id UUID)
RETURNS TABLE (policy_id UUID, discount_percent NUMERIC, minimum_markup_percent NUMERIC, currency TEXT, tax_included BOOLEAN,
    factor NUMERIC, lines JSONB, basis JSONB, product_ids TEXT[])
LANGUAGE sql
STABLE
SECURITY DEFINER
ROWS 1
SET search_path = pg_catalog, public, pg_temp
AS $$
    SELECT p.id, p.discount_percent, p.minimum_markup_percent, b.currency, p.tax_included, b.factor, b.lines, costs.basis,
           -- Only what the store sells exactly as the list has it.
           COALESCE((SELECT array_agg(used.product_id::text)
              FROM jsonb_to_recordset(p.prices) AS line(product_id UUID)
              JOIN catalog_publication_items used ON used.publication_id = p_publication_id AND used.product_id = line.product_id
              JOIN catalog_publication_items priced ON priced.publication_id = b.publication_id AND priced.product_id = line.product_id
             WHERE used.checksum = priced.checksum AND used.recipe_fingerprint = priced.recipe_fingerprint), '{}')
      FROM (SELECT * FROM partner_price_policies r
             WHERE r.relationship_id = p_relationship_id AND r.store_organization_id = p_store_id AND r.effective_from <= NOW()
             ORDER BY r.version DESC LIMIT 1) p
      JOIN factory_price_books b ON b.id = p.price_book_id AND b.status = 'active'
       AND b.effective_from <= NOW() AND (b.effective_to IS NULL OR b.effective_to > NOW())
      JOIN factory_price_book_bases costs ON costs.price_book_id = b.id AND costs.organization_id = b.organization_id
     WHERE p_store_id = app_current_organization_id() AND app_current_user_id() IS NOT NULL
       AND store_catalog_relationship_allows(p_relationship_id, p_store_id, p_factory_id, 'catalog:consume')
$$;
REVOKE ALL ON FUNCTION store_purchase_terms(UUID, UUID, UUID, UUID) FROM PUBLIC;

CREATE OR REPLACE FUNCTION quote_purchase_terms(p_quote_revision_id UUID)
RETURNS TABLE (policy_id UUID, discount_percent NUMERIC, minimum_markup_percent NUMERIC, currency TEXT, tax_included BOOLEAN,
    factor NUMERIC, lines JSONB, basis JSONB, product_ids TEXT[])
LANGUAGE sql
STABLE
SECURITY DEFINER
ROWS 1
SET search_path = pg_catalog, public, pg_temp
AS $$
    SELECT terms.*
      FROM quote_revision_catalogs c
      JOIN quote_revisions q ON q.id = c.quote_revision_id AND q.status = 'draft' AND q.created_at = NOW()
     CROSS JOIN LATERAL store_purchase_terms(c.relationship_id, c.organization_id, c.factory_organization_id, c.publication_id) terms
     WHERE c.quote_revision_id = p_quote_revision_id AND c.created_at = NOW()
$$;

-- The catalog is the one its quote would use.
CREATE FUNCTION project_purchase_terms(p_project_id UUID)
RETURNS TABLE (policy_id UUID, discount_percent NUMERIC, minimum_markup_percent NUMERIC, currency TEXT, tax_included BOOLEAN,
    factor NUMERIC, lines JSONB, basis JSONB, product_ids TEXT[])
LANGUAGE sql
STABLE
SECURITY DEFINER
ROWS 1
SET search_path = pg_catalog, public, pg_temp
AS $$
    SELECT terms.*
      FROM projects p
     CROSS JOIN LATERAL (SELECT * FROM store_catalog_subscriptions s
             WHERE s.factory_organization_id = p.manufacturing_organization_id AND s.store_organization_id = p.organization_id AND s.status = 'active'
             ORDER BY (s.relationship_id = p.manufacturing_relationship_id) DESC NULLS LAST, s.created_at DESC, s.id LIMIT 1) s
     CROSS JOIN LATERAL store_purchase_terms(s.relationship_id, s.store_organization_id, s.factory_organization_id, s.current_publication_id) terms
     WHERE p.id = p_project_id AND p.organization_id = app_current_organization_id() AND app_can_access_project(p.id)
$$;
REVOKE ALL ON FUNCTION project_purchase_terms(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION project_purchase_terms(UUID) TO granete_app;
