-- #455: how a store sets its prices to the public over what it pays a factory.
-- Every change is a new version that starts now or later. It belongs to the
-- store: the factory has no way to it. The fixed price of a product stays in
-- store_catalog_overlays, where the store already keeps it.

CREATE TABLE store_retail_policies (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    store_organization_id UUID NOT NULL REFERENCES organizations(id),
    factory_organization_id UUID NOT NULL REFERENCES organizations(id),
    version BIGINT NOT NULL CHECK (version >= 1),
    currency TEXT NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
    markup_percent NUMERIC(6, 2) NOT NULL CHECK (markup_percent >= 0 AND markup_percent <= 1000),
    -- [{product_id, markup_percent}]: products with a markup of their own.
    products JSONB NOT NULL DEFAULT '[]' CHECK (CASE jsonb_typeof(products) WHEN 'array' THEN jsonb_array_length(products) <= 2000 ELSE false END),
    -- [{name, discount_percent, starts_at, ends_at, product_ids}]: no products means all.
    promotions JSONB NOT NULL DEFAULT '[]' CHECK (CASE jsonb_typeof(promotions) WHEN 'array' THEN jsonb_array_length(promotions) <= 50 ELSE false END),
    -- Calculated prices go up to a multiple of this.
    rounding NUMERIC(6, 2) NOT NULL DEFAULT 0.01 CHECK (rounding IN (0.01, 1, 5, 10, 50, 100)),
    tax_percent NUMERIC(5, 2) NOT NULL DEFAULT 0 CHECK (tax_percent >= 0 AND tax_percent <= 100),
    tax_included BOOLEAN NOT NULL DEFAULT false,
    seller_discount_percent NUMERIC(5, 2) NOT NULL DEFAULT 0 CHECK (seller_discount_percent >= 0),
    manager_discount_percent NUMERIC(5, 2) NOT NULL DEFAULT 0 CHECK (manager_discount_percent < 100),
    effective_from TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    created_by UUID REFERENCES users(id),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    -- By factory, as the rest of what the store says of its products.
    CONSTRAINT store_retail_policies_number UNIQUE (store_organization_id, factory_organization_id, version),
    CHECK (store_organization_id <> factory_organization_id),
    CHECK (seller_discount_percent <= manager_discount_percent)
);

CREATE FUNCTION guard_store_retail_policy()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
    last_version BIGINT;
BEGIN
    IF TG_OP <> 'INSERT' THEN
        RAISE EXCEPTION 'retail prices do not change, they get a new version (#455)' USING ERRCODE = '42501';
    END IF;
    IF app_session_is_runtime() AND (app_current_user_id() IS NULL
        OR app_current_support_session_id() IS NOT NULL
        OR app_current_organization_id() IS DISTINCT FROM NEW.store_organization_id) THEN
        RAISE EXCEPTION 'retail price change is not authorized (#455)' USING ERRCODE = '42501';
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('store_retail_policies:' || NEW.store_organization_id::text || NEW.factory_organization_id::text, 0));
    SELECT COALESCE(MAX(version), 0) INTO last_version FROM store_retail_policies
     WHERE store_organization_id = NEW.store_organization_id AND factory_organization_id = NEW.factory_organization_id;
    IF NEW.version <> last_version + 1 THEN
        RAISE EXCEPTION 'the retail prices already changed (#455)' USING ERRCODE = '23505', CONSTRAINT = 'store_retail_policies_number';
    END IF;

    -- Only products the factory published for this store.
    IF NOT EXISTS (
        SELECT 1 FROM store_catalog_applied_publications a
          JOIN catalog_publication_items i ON i.publication_id = a.publication_id
         WHERE a.store_organization_id = NEW.store_organization_id AND i.organization_id = NEW.factory_organization_id
    ) OR EXISTS (
        SELECT 1 FROM (
            SELECT product_id FROM jsonb_to_recordset(NEW.products) AS own(product_id UUID)
            UNION ALL
            SELECT chosen::uuid FROM jsonb_to_recordset(NEW.promotions) AS promotion(product_ids JSONB)
              CROSS JOIN LATERAL jsonb_array_elements_text(promotion.product_ids) AS chosen
        ) named
         WHERE NOT EXISTS (
            SELECT 1 FROM store_catalog_applied_publications a
              JOIN catalog_publication_items i ON i.publication_id = a.publication_id
             WHERE a.store_organization_id = NEW.store_organization_id
               AND i.organization_id = NEW.factory_organization_id AND i.product_id = named.product_id)
    ) THEN
        RAISE EXCEPTION 'the store does not have this product (#455)' USING ERRCODE = '23514', CONSTRAINT = 'store_retail_policy_product';
    END IF;
    IF EXISTS (
        SELECT 1 FROM jsonb_to_recordset(NEW.products) AS own(product_id UUID, markup_percent NUMERIC)
         GROUP BY product_id HAVING count(*) > 1 OR bool_or(COALESCE(markup_percent, -1) NOT BETWEEN 0 AND 1000)
    ) OR EXISTS (
        SELECT 1 FROM jsonb_to_recordset(NEW.promotions) AS p(name TEXT, discount_percent NUMERIC, starts_at TIMESTAMPTZ, ends_at TIMESTAMPTZ)
         WHERE COALESCE(char_length(name), 0) NOT BETWEEN 1 AND 100 OR discount_percent IS NULL OR discount_percent <= 0 OR discount_percent >= 100
            OR starts_at IS NULL OR ends_at IS NULL OR ends_at <= starts_at
    ) THEN
        RAISE EXCEPTION 'invalid retail prices (#455)' USING ERRCODE = '23514';
    END IF;
    NEW.effective_from := GREATEST(COALESCE(NEW.effective_from, NOW()), NOW());
    NEW.created_by := app_current_user_id();
    NEW.created_at := NOW();
    RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION guard_store_retail_policy() FROM PUBLIC;
CREATE TRIGGER guard_store_retail_policy
    BEFORE INSERT OR UPDATE OR DELETE ON store_retail_policies
    FOR EACH ROW EXECUTE FUNCTION guard_store_retail_policy();

ALTER TABLE store_retail_policies ENABLE ROW LEVEL SECURITY;
ALTER TABLE store_retail_policies FORCE ROW LEVEL SECURITY;
CREATE POLICY store_retail_policies_read ON store_retail_policies
    FOR SELECT TO granete_app USING (store_organization_id = app_current_organization_id());
CREATE POLICY store_retail_policies_insert ON store_retail_policies
    FOR INSERT TO granete_app
    WITH CHECK (store_organization_id = app_current_organization_id() AND app_can_write_organization(store_organization_id));

REVOKE ALL ON store_retail_policies FROM granete_app;
GRANT SELECT ON store_retail_policies TO granete_app;
GRANT INSERT (store_organization_id, factory_organization_id, version, currency, markup_percent, products, promotions, rounding,
    tax_percent, tax_included, seller_discount_percent, manager_discount_percent, effective_from) ON store_retail_policies TO granete_app;

INSERT INTO rls_policy_inventory (table_name, classification, read_scope, write_scope, rationale)
VALUES ('store_retail_policies', 'append-only', 'current-organization', 'current-organization-insert-only',
    'How a store sets its prices to the public (#455): private to the store, the factory does not read it');
