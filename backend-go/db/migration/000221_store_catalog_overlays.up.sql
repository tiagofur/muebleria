-- #454: how a store presents a product of its factory. Only commercial fields
-- exist here: nothing in this table can change how the product is built. The
-- factory does not read it: prices and notes belong to the store.

CREATE TABLE store_catalog_overlays (
    store_organization_id UUID NOT NULL REFERENCES organizations(id),
    factory_organization_id UUID NOT NULL REFERENCES organizations(id),
    product_id UUID NOT NULL,
    display_name TEXT NOT NULL DEFAULT '' CHECK (char_length(display_name) <= 200),
    description TEXT NOT NULL DEFAULT '' CHECK (char_length(description) <= 2000),
    category_name TEXT NOT NULL DEFAULT '' CHECK (char_length(category_name) <= 100),
    sort_order INTEGER CHECK (sort_order BETWEEN 0 AND 1000000),
    hidden BOOLEAN NOT NULL DEFAULT FALSE,
    unavailable BOOLEAN NOT NULL DEFAULT FALSE,
    retail_price NUMERIC(14, 2) CHECK (retail_price >= 0),
    retail_currency TEXT CHECK (retail_currency ~ '^[A-Z]{3}$'),
    notes TEXT NOT NULL DEFAULT '' CHECK (char_length(notes) <= 2000),
    updated_by UUID REFERENCES users(id),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    version BIGINT NOT NULL DEFAULT 1 CHECK (version >= 1),
    -- By factory and not by subscription: it survives every version, and a
    -- store that comes back finds it.
    PRIMARY KEY (store_organization_id, factory_organization_id, product_id),
    CHECK (store_organization_id <> factory_organization_id),
    CHECK ((retail_price IS NULL) = (retail_currency IS NULL))
);

CREATE FUNCTION guard_store_catalog_overlay()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
    IF app_session_is_runtime() AND (app_current_user_id() IS NULL
        OR app_current_support_session_id() IS NOT NULL
        OR app_current_organization_id() IS DISTINCT FROM NEW.store_organization_id) THEN
        RAISE EXCEPTION 'store catalog change is not authorized (#454)' USING ERRCODE = '42501';
    END IF;
    IF TG_OP = 'INSERT' THEN
        IF NEW.version <> 1 THEN
            RAISE EXCEPTION 'store catalog data starts at version 1 (#454)' USING ERRCODE = '23514';
        END IF;
        -- Only what the factory published for this store.
        IF NOT EXISTS (
            SELECT 1
              FROM store_catalog_applied_publications a
              JOIN catalog_publication_items i ON i.publication_id = a.publication_id
             WHERE a.store_organization_id = NEW.store_organization_id
               AND i.organization_id = NEW.factory_organization_id AND i.product_id = NEW.product_id) THEN
            RAISE EXCEPTION 'the store does not have this product (#454)' USING ERRCODE = '23514', CONSTRAINT = 'store_catalog_overlay_product';
        END IF;
    ELSE
        IF (NEW.store_organization_id, NEW.factory_organization_id, NEW.product_id)
           IS DISTINCT FROM (OLD.store_organization_id, OLD.factory_organization_id, OLD.product_id) THEN
            RAISE EXCEPTION 'store catalog data keeps its product (#454)' USING ERRCODE = '42501';
        END IF;
        IF NEW.version <> OLD.version + 1 THEN
            RAISE EXCEPTION 'store catalog data version must advance by 1 (#454)' USING ERRCODE = '23514';
        END IF;
    END IF;
    NEW.updated_by := app_current_user_id();
    NEW.updated_at := NOW();
    RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION guard_store_catalog_overlay() FROM PUBLIC;
CREATE TRIGGER guard_store_catalog_overlay
    BEFORE INSERT OR UPDATE ON store_catalog_overlays
    FOR EACH ROW EXECUTE FUNCTION guard_store_catalog_overlay();

ALTER TABLE store_catalog_overlays ENABLE ROW LEVEL SECURITY;
ALTER TABLE store_catalog_overlays FORCE ROW LEVEL SECURITY;
CREATE POLICY store_catalog_overlays_read ON store_catalog_overlays
    FOR SELECT TO granete_app USING (store_organization_id = app_current_organization_id());
CREATE POLICY store_catalog_overlays_insert ON store_catalog_overlays
    FOR INSERT TO granete_app
    WITH CHECK (store_organization_id = app_current_organization_id() AND app_can_write_organization(store_organization_id));
CREATE POLICY store_catalog_overlays_update ON store_catalog_overlays
    FOR UPDATE TO granete_app
    USING (store_organization_id = app_current_organization_id() AND app_can_write_organization(store_organization_id))
    WITH CHECK (store_organization_id = app_current_organization_id() AND app_can_write_organization(store_organization_id));

REVOKE ALL ON store_catalog_overlays FROM granete_app;
GRANT SELECT ON store_catalog_overlays TO granete_app;
GRANT INSERT (store_organization_id, factory_organization_id, product_id, display_name, description, category_name, sort_order,
    hidden, unavailable, retail_price, retail_currency, notes) ON store_catalog_overlays TO granete_app;
GRANT UPDATE (display_name, description, category_name, sort_order, hidden, unavailable, retail_price, retail_currency, notes, version)
    ON store_catalog_overlays TO granete_app;

INSERT INTO rls_policy_inventory (table_name, classification, read_scope, write_scope, rationale)
VALUES ('store_catalog_overlays', 'tenant-owned', 'current-organization', 'current-organization',
    'How a store presents the products of its factory (#454): commercial data, private to the store');
