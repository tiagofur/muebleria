DROP FUNCTION project_purchase_terms(UUID);

CREATE OR REPLACE FUNCTION quote_purchase_terms(p_quote_revision_id UUID)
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
              JOIN catalog_publication_items used ON used.publication_id = c.publication_id AND used.product_id = line.product_id
              JOIN catalog_publication_items priced ON priced.publication_id = b.publication_id AND priced.product_id = line.product_id
             WHERE used.checksum = priced.checksum AND used.recipe_fingerprint = priced.recipe_fingerprint), '{}')
      FROM quote_revision_catalogs c
      JOIN quote_revisions q ON q.id = c.quote_revision_id AND q.status = 'draft' AND q.created_at = NOW()
      JOIN LATERAL (SELECT * FROM partner_price_policies r
             WHERE r.relationship_id = c.relationship_id AND r.store_organization_id = c.organization_id AND r.effective_from <= NOW()
             ORDER BY r.version DESC LIMIT 1) p ON TRUE
      JOIN factory_price_books b ON b.id = p.price_book_id AND b.status = 'active'
       AND b.effective_from <= NOW() AND (b.effective_to IS NULL OR b.effective_to > NOW())
      JOIN factory_price_book_bases costs ON costs.price_book_id = b.id AND costs.organization_id = b.organization_id
     WHERE c.quote_revision_id = p_quote_revision_id AND c.created_at = NOW()
       AND c.organization_id = app_current_organization_id() AND app_current_user_id() IS NOT NULL
       AND store_catalog_relationship_allows(c.relationship_id, c.organization_id, c.factory_organization_id, 'catalog:consume')
$$;

DROP FUNCTION store_purchase_terms(UUID, UUID, UUID, UUID);
