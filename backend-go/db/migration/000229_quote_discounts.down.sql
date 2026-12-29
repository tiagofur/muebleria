DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM quote_discount_requests) OR EXISTS (SELECT 1 FROM quote_revisions WHERE source_type = 'discount') THEN
        RAISE EXCEPTION 'cannot roll back 000229: there are quotes with a discount (#455)';
    END IF;
END
$$;
DROP TABLE quote_discount_requests;
DROP FUNCTION guard_quote_discount_request();
CREATE OR REPLACE FUNCTION guard_quote_revision_catalog()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
    used store_catalog_subscriptions;
BEGIN
    IF app_session_is_runtime() AND app_current_organization_id() IS DISTINCT FROM NEW.organization_id THEN
        RAISE EXCEPTION 'the catalog of a quote is not authorized (#454)' USING ERRCODE = '42501';
    END IF;
    -- A quote that already existed never gets a version afterwards.
    PERFORM 1 FROM quote_revisions q JOIN projects p ON p.id = q.project_id
      WHERE q.id = NEW.quote_revision_id AND q.project_id = NEW.project_id AND q.organization_id = NEW.organization_id
        AND q.status = 'draft' AND q.created_at = NOW()
        AND p.manufacturing_organization_id = NEW.factory_organization_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'the catalog of a quote is written with the quote (#454)' USING ERRCODE = '23514';
    END IF;
    -- An update of the store either happened before or waits.
    SELECT * INTO used FROM store_catalog_subscriptions WHERE id = NEW.subscription_id FOR SHARE;
    IF used.id IS NULL OR used.status <> 'active'
       OR (used.store_organization_id, used.factory_organization_id, used.relationship_id, used.current_publication_id)
          IS DISTINCT FROM (NEW.organization_id, NEW.factory_organization_id, NEW.relationship_id, NEW.publication_id) THEN
        RAISE EXCEPTION 'the store does not use this version (#454)' USING ERRCODE = '23514';
    END IF;
    SELECT version INTO NEW.catalog_version FROM catalog_publications WHERE id = NEW.publication_id;
    NEW.created_at := NOW();
    RETURN NEW;
END
$$;
CREATE OR REPLACE FUNCTION guard_quote_revision_catalog_item()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
    IF app_session_is_runtime() AND app_current_organization_id() IS DISTINCT FROM NEW.organization_id THEN
        RAISE EXCEPTION 'the catalog of a quote is not authorized (#454)' USING ERRCODE = '42501';
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM quote_revision_catalogs c
         WHERE c.quote_revision_id = NEW.quote_revision_id AND c.publication_id = NEW.publication_id
           AND c.project_id = NEW.project_id AND c.organization_id = NEW.organization_id AND c.created_at = NOW()) THEN
        RAISE EXCEPTION 'the catalog of a quote is written with the quote (#454)' USING ERRCODE = '23514';
    END IF;
    NEW.source_version := NULL;
    NEW.checksum := NULL;
    IF NEW.product_id IS NOT NULL THEN
        -- Only the piece the store said is this product.
        SELECT i.source_version, i.checksum INTO NEW.source_version, NEW.checksum
          FROM quote_revision_items q
          JOIN quote_revision_catalogs c ON c.quote_revision_id = q.quote_revision_id
          JOIN store_catalog_copies l ON l.module_id = q.furniture_definition_id AND l.store_organization_id = c.organization_id
               AND l.factory_organization_id = c.factory_organization_id AND l.decision = 'linked' AND l.product_id = NEW.product_id
          JOIN catalog_publication_items i ON i.publication_id = c.publication_id AND i.product_id = l.product_id
         WHERE q.quote_revision_id = NEW.quote_revision_id AND q.furniture_instance_id = NEW.furniture_instance_id;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'the unit is not this product (#454)' USING ERRCODE = '23514';
        END IF;
    END IF;
    RETURN NEW;
END
$$;
CREATE OR REPLACE FUNCTION guard_quote_revision_price()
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
CREATE OR REPLACE FUNCTION guard_quote_revision_price_item()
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
DROP FUNCTION quote_discount_source(UUID);
ALTER TABLE quote_revisions DROP CONSTRAINT quote_revisions_discount;
ALTER TABLE quote_revisions DROP CONSTRAINT quote_revisions_source_type_check;
ALTER TABLE quote_revisions
    ADD CONSTRAINT quote_revisions_source_type_check
    CHECK (source_type IN ('manual', 'imported', 'requote', 'system', 'price_refresh'));
DELETE FROM rls_policy_inventory WHERE table_name = 'quote_discount_requests';
