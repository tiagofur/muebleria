-- #455: what each unit of a store's quote costs the store and what the store
-- charges, with the exact versions of both decisions. It is written with the
-- revision and never again: a new list, a new policy or a stopped relationship
-- changes nothing of what was quoted. It belongs to the store: what the store
-- charges is not for its factory.

CREATE TABLE quote_revision_prices (
    quote_revision_id UUID PRIMARY KEY,
    project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    organization_id UUID NOT NULL REFERENCES organizations(id),
    factory_organization_id UUID NOT NULL REFERENCES organizations(id),
    relationship_id UUID NOT NULL REFERENCES organization_relationships(id),
    -- What the factory gave: NULL without prices of the factory.
    purchase_policy_id UUID REFERENCES partner_price_policies(id),
    purchase_version BIGINT,
    purchase_currency TEXT,
    purchase_tax_included BOOLEAN,
    purchase_visible_to_sellers BOOLEAN,
    -- What the store decided: NULL when it had decided nothing.
    retail_policy_id UUID REFERENCES store_retail_policies(id),
    retail_version BIGINT,
    retail_currency TEXT,
    retail_tax_percent NUMERIC(5, 2),
    retail_tax_included BOOLEAN,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    FOREIGN KEY (quote_revision_id, project_id) REFERENCES quote_revisions(id, project_id) ON DELETE CASCADE,
    CHECK (num_nonnulls(purchase_policy_id, retail_policy_id) > 0),
    CHECK (num_nonnulls(purchase_policy_id, purchase_version, purchase_currency, purchase_tax_included, purchase_visible_to_sellers) IN (0, 5)),
    CHECK (num_nonnulls(retail_policy_id, retail_version, retail_currency, retail_tax_percent, retail_tax_included) IN (0, 5))
);
CREATE INDEX quote_revision_prices_project ON quote_revision_prices (project_id);
CREATE INDEX quote_revision_prices_organization ON quote_revision_prices (organization_id, project_id);
CREATE INDEX quote_revision_prices_purchase ON quote_revision_prices (purchase_policy_id);
CREATE INDEX quote_revision_prices_retail ON quote_revision_prices (retail_policy_id);

CREATE TABLE quote_revision_price_items (
    quote_revision_id UUID NOT NULL REFERENCES quote_revision_prices(quote_revision_id) ON DELETE CASCADE,
    furniture_instance_id UUID NOT NULL,
    project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    organization_id UUID NOT NULL REFERENCES organizations(id),
    purchase_price NUMERIC(14, 2) CHECK (purchase_price > 0),
    purchase_missing TEXT CHECK (purchase_missing IN ('not_in_catalog', 'no_purchase_price', 'needs_factory_quote')),
    list_price NUMERIC(14, 2) CHECK (list_price >= 0),
    price NUMERIC(14, 2) CHECK (price >= 0),
    price_fixed BOOLEAN NOT NULL DEFAULT FALSE,
    promotion_name TEXT,
    promotion_percent NUMERIC(5, 2),
    price_missing TEXT CHECK (price_missing IN ('not_in_catalog', 'no_purchase_price', 'needs_factory_quote', 'other_currency', 'no_retail_prices')),
    PRIMARY KEY (quote_revision_id, furniture_instance_id),
    FOREIGN KEY (quote_revision_id, furniture_instance_id) REFERENCES quote_revision_items(quote_revision_id, furniture_instance_id) ON DELETE CASCADE,
    CHECK ((purchase_price IS NULL) = (purchase_missing IS NOT NULL)),
    CHECK ((price IS NULL) = (price_missing IS NOT NULL) AND (price IS NULL) = (list_price IS NULL)),
    CHECK (price <= list_price),
    CHECK ((promotion_name IS NULL) = (promotion_percent IS NULL) AND (promotion_name IS NULL OR price IS NOT NULL))
);
CREATE INDEX quote_revision_price_items_project ON quote_revision_price_items (project_id);
CREATE INDEX quote_revision_price_items_organization ON quote_revision_price_items (organization_id, project_id);

-- What the server needs to price a unit with its own measures and options.
-- It carries the costs of the factory, so it answers only inside the
-- transaction that is writing a quote of the store with the catalog of that
-- factory, and only while the factory gives it prices. The server returns
-- prices; no answer of the API carries this.
CREATE FUNCTION quote_purchase_terms(p_quote_revision_id UUID)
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
REVOKE ALL ON FUNCTION quote_purchase_terms(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION quote_purchase_terms(UUID) TO granete_app;

-- The database reads the versions by itself.
CREATE FUNCTION guard_quote_revision_price()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
    pin quote_revision_catalogs;
    bought partner_price_policies;
    sold store_retail_policies;
BEGIN
    IF app_session_is_runtime() AND app_current_organization_id() IS DISTINCT FROM NEW.organization_id THEN
        RAISE EXCEPTION 'the prices of a quote are not authorized (#455)' USING ERRCODE = '42501';
    END IF;
    -- A quote that already existed never gets prices afterwards.
    SELECT c.* INTO pin FROM quote_revision_catalogs c JOIN quote_revisions q ON q.id = c.quote_revision_id
     WHERE c.quote_revision_id = NEW.quote_revision_id AND c.project_id = NEW.project_id AND c.organization_id = NEW.organization_id
       AND c.created_at = NOW() AND q.status = 'draft' AND q.created_at = NOW();
    IF NOT FOUND THEN
        RAISE EXCEPTION 'the prices of a quote are written with the quote (#455)' USING ERRCODE = '23514';
    END IF;
    NEW.factory_organization_id := pin.factory_organization_id;
    NEW.relationship_id := pin.relationship_id;
    IF NEW.purchase_policy_id IS NOT NULL THEN
        SELECT p.* INTO bought FROM partner_price_policies p
         WHERE p.relationship_id = pin.relationship_id AND p.effective_from <= NOW() ORDER BY p.version DESC LIMIT 1;
        IF bought.id IS DISTINCT FROM NEW.purchase_policy_id OR bought.price_book_id IS NULL THEN
            RAISE EXCEPTION 'these are not the prices of the store (#455)' USING ERRCODE = '23514';
        END IF;
        NEW.purchase_version := bought.version;
        NEW.purchase_tax_included := bought.tax_included;
        NEW.purchase_visible_to_sellers := bought.visible_to_sellers;
        SELECT currency INTO NEW.purchase_currency FROM factory_price_books WHERE id = bought.price_book_id;
    END IF;
    IF NEW.retail_policy_id IS NOT NULL THEN
        SELECT r.* INTO sold FROM store_retail_policies r
         WHERE r.store_organization_id = NEW.organization_id AND r.factory_organization_id = pin.factory_organization_id
           AND r.effective_from <= NOW() ORDER BY r.version DESC LIMIT 1;
        IF sold.id IS DISTINCT FROM NEW.retail_policy_id THEN
            RAISE EXCEPTION 'these are not the retail prices of the store (#455)' USING ERRCODE = '23514';
        END IF;
        NEW.retail_version := sold.version;
        NEW.retail_currency := sold.currency;
        NEW.retail_tax_percent := sold.tax_percent;
        NEW.retail_tax_included := sold.tax_included;
    END IF;
    NEW.created_at := NOW();
    RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION guard_quote_revision_price() FROM PUBLIC;
CREATE TRIGGER guard_quote_revision_price
    BEFORE INSERT ON quote_revision_prices
    FOR EACH ROW EXECUTE FUNCTION guard_quote_revision_price();

CREATE FUNCTION guard_quote_revision_price_item()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
    header quote_revision_prices;
BEGIN
    IF app_session_is_runtime() AND app_current_organization_id() IS DISTINCT FROM NEW.organization_id THEN
        RAISE EXCEPTION 'the prices of a quote are not authorized (#455)' USING ERRCODE = '42501';
    END IF;
    SELECT * INTO header FROM quote_revision_prices p
     WHERE p.quote_revision_id = NEW.quote_revision_id AND p.project_id = NEW.project_id
       AND p.organization_id = NEW.organization_id AND p.created_at = NOW();
    IF NOT FOUND THEN
        RAISE EXCEPTION 'the prices of a quote are written with the quote (#455)' USING ERRCODE = '23514';
    END IF;
    IF (NEW.purchase_price IS NOT NULL AND header.purchase_policy_id IS NULL)
       OR (NEW.price IS NOT NULL AND header.retail_policy_id IS NULL) THEN
        RAISE EXCEPTION 'a price needs the decision it comes from (#455)' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION guard_quote_revision_price_item() FROM PUBLIC;
CREATE TRIGGER guard_quote_revision_price_item
    BEFORE INSERT ON quote_revision_price_items
    FOR EACH ROW EXECUTE FUNCTION guard_quote_revision_price_item();

-- Only deleting the whole project removes them.
CREATE FUNCTION protect_quote_revision_price()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
    IF TG_OP = 'DELETE' AND current_setting('app.allow_project_cascade_delete', true) = 'on' THEN
        RETURN OLD;
    END IF;
    RAISE EXCEPTION 'the prices of a quote are immutable (#455)' USING ERRCODE = '42501';
END
$$;
CREATE TRIGGER protect_quote_revision_price
    BEFORE UPDATE OR DELETE ON quote_revision_prices
    FOR EACH ROW EXECUTE FUNCTION protect_quote_revision_price();
CREATE TRIGGER protect_quote_revision_price
    BEFORE UPDATE OR DELETE ON quote_revision_price_items
    FOR EACH ROW EXECUTE FUNCTION protect_quote_revision_price();

ALTER TABLE quote_revision_prices ENABLE ROW LEVEL SECURITY;
ALTER TABLE quote_revision_prices FORCE ROW LEVEL SECURITY;
ALTER TABLE quote_revision_price_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE quote_revision_price_items FORCE ROW LEVEL SECURITY;
CREATE POLICY quote_revision_prices_read ON quote_revision_prices
    FOR SELECT TO granete_app USING (organization_id = app_current_organization_id());
CREATE POLICY quote_revision_prices_insert ON quote_revision_prices
    FOR INSERT TO granete_app
    WITH CHECK (organization_id = app_current_organization_id() AND app_can_access_project(project_id));
CREATE POLICY quote_revision_price_items_read ON quote_revision_price_items
    FOR SELECT TO granete_app USING (organization_id = app_current_organization_id());
CREATE POLICY quote_revision_price_items_insert ON quote_revision_price_items
    FOR INSERT TO granete_app
    WITH CHECK (organization_id = app_current_organization_id() AND app_can_access_project(project_id));

REVOKE ALL ON quote_revision_prices, quote_revision_price_items FROM granete_app;
GRANT SELECT ON quote_revision_prices, quote_revision_price_items TO granete_app;
-- The guard fills the parties and the versions.
GRANT INSERT (quote_revision_id, project_id, organization_id, purchase_policy_id, retail_policy_id) ON quote_revision_prices TO granete_app;
GRANT INSERT (quote_revision_id, furniture_instance_id, project_id, organization_id, purchase_price, purchase_missing, list_price, price,
    price_fixed, promotion_name, promotion_percent, price_missing) ON quote_revision_price_items TO granete_app;

INSERT INTO rls_policy_inventory (table_name, classification, read_scope, write_scope, rationale)
VALUES
    ('quote_revision_prices', 'tenant-owned', 'current-organization', 'current-organization-insert-only',
     'Versions of the prices a store quoted with (#455): written with the revision, never changed, private to the store'),
    ('quote_revision_price_items', 'tenant-owned', 'current-organization', 'current-organization-insert-only',
     'Purchase and retail price of each quoted unit (#455): written with the revision, never changed, private to the store');
