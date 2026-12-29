-- #455: which price list each store buys with, and on what terms. Every
-- change is a new version that starts now or later: what was agreed before is
-- never rewritten. Each version keeps the prices already calculated by the
-- factory, so that a store reads prices and has no way to a cost, a factor, a
-- discount or a minimum.

CREATE TABLE partner_price_policies (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    factory_organization_id UUID NOT NULL REFERENCES organizations(id),
    store_organization_id UUID NOT NULL REFERENCES organizations(id),
    relationship_id UUID NOT NULL REFERENCES organization_relationships(id),
    version BIGINT NOT NULL CHECK (version >= 1),
    -- NULL: the factory stopped giving prices to this store.
    price_book_id UUID,
    discount_percent NUMERIC(5, 2) NOT NULL DEFAULT 0 CHECK (discount_percent >= 0 AND discount_percent < 100),
    -- No price goes under the cost plus this much. Private to the factory.
    minimum_markup_percent NUMERIC(6, 2) CHECK (minimum_markup_percent >= 0 AND minimum_markup_percent <= 1000),
    payment_terms TEXT NOT NULL DEFAULT '' CHECK (char_length(payment_terms) <= 500),
    tax_included BOOLEAN NOT NULL DEFAULT false,
    -- Administration and sales management of the store always see the prices.
    visible_to_sellers BOOLEAN NOT NULL DEFAULT false,
    -- [{product_id, price}]: each product with its own measures and the first
    -- option of each required choice.
    prices JSONB NOT NULL DEFAULT '[]' CHECK (CASE jsonb_typeof(prices) WHEN 'array' THEN jsonb_array_length(prices) <= 2000 ELSE false END),
    effective_from TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    created_by UUID REFERENCES users(id),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    FOREIGN KEY (price_book_id, factory_organization_id) REFERENCES factory_price_books(id, organization_id),
    CONSTRAINT partner_price_policies_number UNIQUE (relationship_id, version),
    CHECK (factory_organization_id <> store_organization_id),
    CHECK ((price_book_id IS NULL) = (jsonb_array_length(prices) = 0))
);
CREATE INDEX partner_price_policies_factory ON partner_price_policies (factory_organization_id, created_at DESC, id DESC);
CREATE INDEX partner_price_policies_store ON partner_price_policies (store_organization_id, relationship_id, version DESC);
CREATE INDEX partner_price_policies_book ON partner_price_policies (price_book_id);

CREATE FUNCTION guard_partner_price_policy()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
    book factory_price_books;
    last_version BIGINT;
BEGIN
    IF TG_OP <> 'INSERT' THEN
        RAISE EXCEPTION 'agreed prices do not change (#455)' USING ERRCODE = '42501';
    END IF;
    IF app_session_is_runtime() AND (app_current_user_id() IS NULL
        OR app_current_support_session_id() IS NOT NULL
        OR app_current_organization_id() IS DISTINCT FROM NEW.factory_organization_id) THEN
        RAISE EXCEPTION 'partner price change is not authorized (#455)' USING ERRCODE = '42501';
    END IF;
    -- A suspension either happened before or waits.
    PERFORM 1 FROM organization_relationships r
      WHERE r.id = NEW.relationship_id
        AND ((r.type = 'sales_channel' AND r.source_organization_id = NEW.factory_organization_id AND r.target_organization_id = NEW.store_organization_id)
          OR (r.type = 'manufacturer' AND r.source_organization_id = NEW.store_organization_id AND r.target_organization_id = NEW.factory_organization_id))
        FOR SHARE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'these workshops do not sell through each other (#455)' USING ERRCODE = '42501';
    END IF;

    PERFORM pg_advisory_xact_lock(hashtextextended('partner_price_policies:' || NEW.relationship_id::text, 0));
    SELECT COALESCE(MAX(version), 0) INTO last_version FROM partner_price_policies WHERE relationship_id = NEW.relationship_id;
    IF NEW.version <> last_version + 1 THEN
        RAISE EXCEPTION 'the prices of this store already changed (#455)' USING ERRCODE = '23505', CONSTRAINT = 'partner_price_policies_number';
    END IF;

    IF NEW.price_book_id IS NOT NULL THEN
        IF NOT store_catalog_relationship_allows(NEW.relationship_id, NEW.store_organization_id, NEW.factory_organization_id, 'catalog:consume') THEN
            RAISE EXCEPTION 'the relationship does not allow prices (#455)' USING ERRCODE = '42501';
        END IF;
        SELECT * INTO book FROM factory_price_books
         WHERE id = NEW.price_book_id AND organization_id = NEW.factory_organization_id FOR SHARE;
        IF book.id IS NULL OR book.status <> 'active' OR book.effective_to <= GREATEST(NEW.effective_from, NOW()) THEN
            RAISE EXCEPTION 'this price book is not on offer (#455)' USING ERRCODE = '23514', CONSTRAINT = 'partner_price_book_offered';
        END IF;
        IF EXISTS (
            SELECT 1 FROM jsonb_to_recordset(NEW.prices) AS line(product_id UUID, price NUMERIC)
              LEFT JOIN catalog_publication_items item ON item.publication_id = book.publication_id AND item.product_id = line.product_id
             GROUP BY line.product_id
            HAVING count(*) > 1 OR count(item.product_id) = 0 OR bool_or(COALESCE(line.price, 0) <= 0)
        ) OR EXISTS (SELECT 1 FROM jsonb_array_elements(NEW.prices) AS line WHERE line - 'product_id' - 'price' <> '{}'::jsonb) THEN
            RAISE EXCEPTION 'partner prices hold one price for each published product (#455)' USING ERRCODE = '23514';
        END IF;
    END IF;
    -- Prices never apply to the past.
    NEW.effective_from := GREATEST(COALESCE(NEW.effective_from, NOW()), NOW());
    NEW.created_by := app_current_user_id();
    NEW.created_at := NOW();
    RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION guard_partner_price_policy() FROM PUBLIC;
CREATE TRIGGER guard_partner_price_policy
    BEFORE INSERT OR UPDATE OR DELETE ON partner_price_policies
    FOR EACH ROW EXECUTE FUNCTION guard_partner_price_policy();

-- What the active store pays now to each factory that gives it prices. The
-- last version already started decides. A price reaches the store only for the
-- products that its version of the catalog has exactly as the price list. No
-- cost, factor, discount, minimum or name of the list travels here.
CREATE FUNCTION store_partner_prices()
RETURNS TABLE (relationship_id UUID, policy_id UUID, version BIGINT, effective_from TIMESTAMPTZ, valid_to TIMESTAMPTZ,
    currency TEXT, tax_included BOOLEAN, payment_terms TEXT, visible_to_sellers BOOLEAN, prices JSONB)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
    SELECT p.relationship_id, p.id, p.version, GREATEST(p.effective_from, b.effective_from), b.effective_to,
           b.currency, p.tax_included, p.payment_terms, p.visible_to_sellers,
           COALESCE((SELECT jsonb_agg(jsonb_build_object('product_id', line.product_id, 'code', used.product->>'code', 'name', used.product->>'name',
                            'price', line.price) ORDER BY used.position)
              FROM jsonb_to_recordset(p.prices) AS line(product_id UUID, price NUMERIC)
              JOIN store_catalog_subscriptions s ON s.relationship_id = p.relationship_id AND s.status = 'active'
              JOIN catalog_publication_items used ON used.publication_id = s.current_publication_id AND used.product_id = line.product_id
              JOIN catalog_publication_items priced ON priced.publication_id = b.publication_id AND priced.product_id = line.product_id
             WHERE used.checksum = priced.checksum AND used.recipe_fingerprint = priced.recipe_fingerprint), '[]'::jsonb)
      FROM (SELECT DISTINCT ON (relationship_id) * FROM partner_price_policies
             WHERE store_organization_id = app_current_organization_id() AND effective_from <= NOW()
             ORDER BY relationship_id, version DESC) p
      JOIN factory_price_books b ON b.id = p.price_book_id AND b.status = 'active'
       AND b.effective_from <= NOW() AND (b.effective_to IS NULL OR b.effective_to > NOW())
     WHERE store_catalog_relationship_allows(p.relationship_id, p.store_organization_id, p.factory_organization_id, 'catalog:consume')
     ORDER BY p.relationship_id
$$;
REVOKE ALL ON FUNCTION store_partner_prices() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION store_partner_prices() TO granete_app;

ALTER TABLE partner_price_policies ENABLE ROW LEVEL SECURITY;
ALTER TABLE partner_price_policies FORCE ROW LEVEL SECURITY;
CREATE POLICY partner_price_policies_read ON partner_price_policies
    FOR SELECT TO granete_app USING (factory_organization_id = app_current_organization_id());
CREATE POLICY partner_price_policies_insert ON partner_price_policies
    FOR INSERT TO granete_app
    WITH CHECK (factory_organization_id = app_current_organization_id() AND app_can_write_organization(factory_organization_id));

REVOKE ALL ON partner_price_policies FROM granete_app;
GRANT SELECT ON partner_price_policies TO granete_app;
GRANT INSERT (factory_organization_id, store_organization_id, relationship_id, version, price_book_id, discount_percent,
    minimum_markup_percent, payment_terms, tax_included, visible_to_sellers, prices, effective_from) ON partner_price_policies TO granete_app;

INSERT INTO rls_policy_inventory (table_name, classification, read_scope, write_scope, rationale)
VALUES ('partner_price_policies', 'append-only', 'factory-organization', 'factory-organization-insert-only',
    'Prices and terms a factory gives to each store (#455): only the factory reads the rows; the store reads its prices through store_partner_prices');
