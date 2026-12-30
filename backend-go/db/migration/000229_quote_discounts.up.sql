-- #455: discounts of a store on what it quoted. A discount is a new revision
-- that keeps the units, the catalog and the prices of its source, and says in
-- its snapshot how much it takes off. Over the limit of the position, the
-- discount waits for somebody else of the store. The factory has no way to it.

ALTER TABLE quote_revisions DROP CONSTRAINT quote_revisions_source_type_check;
ALTER TABLE quote_revisions
    ADD CONSTRAINT quote_revisions_source_type_check
    CHECK (source_type IN ('manual', 'imported', 'requote', 'system', 'price_refresh', 'discount'));
ALTER TABLE quote_revisions
    ADD CONSTRAINT quote_revisions_discount
    CHECK (source_type <> 'discount' OR (base_quote_revision_id IS NOT NULL AND jsonb_typeof(commercial_snapshot -> 'retail') IS NOT DISTINCT FROM 'object'));

-- The source of a discount being written now, or NULL for anything else.
CREATE FUNCTION quote_discount_source(p_quote_revision_id UUID)
RETURNS UUID
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
    SELECT q.base_quote_revision_id FROM quote_revisions q
      JOIN quote_revisions source ON source.id = q.base_quote_revision_id AND source.project_id = q.project_id AND source.organization_id = q.organization_id
     WHERE q.id = p_quote_revision_id AND q.source_type = 'discount' AND q.status = 'draft' AND q.created_at = NOW()
$$;
REVOKE ALL ON FUNCTION quote_discount_source(UUID) FROM PUBLIC;

CREATE OR REPLACE FUNCTION guard_quote_revision_catalog()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
    copied quote_revision_catalogs;
    used store_catalog_subscriptions;
BEGIN
    IF app_session_is_runtime() AND app_current_organization_id() IS DISTINCT FROM NEW.organization_id THEN
        RAISE EXCEPTION 'the catalog of a quote is not authorized (#454)' USING ERRCODE = '42501';
    END IF;
    -- #455: a discount keeps what its source was made with.
    IF quote_discount_source(NEW.quote_revision_id) IS NOT NULL THEN
        SELECT * INTO copied FROM quote_revision_catalogs
         WHERE quote_revision_id = quote_discount_source(NEW.quote_revision_id);
        IF NOT FOUND THEN
            RAISE EXCEPTION 'the source of the discount does not have this (#455)' USING ERRCODE = '23514';
        END IF;
        copied.quote_revision_id := NEW.quote_revision_id;
        copied.created_at := NOW();
        RETURN copied;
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
DECLARE
    copied quote_revision_catalog_items;
BEGIN
    IF app_session_is_runtime() AND app_current_organization_id() IS DISTINCT FROM NEW.organization_id THEN
        RAISE EXCEPTION 'the catalog of a quote is not authorized (#454)' USING ERRCODE = '42501';
    END IF;
    -- #455: a discount keeps what its source was made with.
    IF quote_discount_source(NEW.quote_revision_id) IS NOT NULL THEN
        SELECT * INTO copied FROM quote_revision_catalog_items
         WHERE quote_revision_id = quote_discount_source(NEW.quote_revision_id) AND furniture_instance_id = NEW.furniture_instance_id;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'the source of the discount does not have this (#455)' USING ERRCODE = '23514';
        END IF;
        copied.quote_revision_id := NEW.quote_revision_id;
        RETURN copied;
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
    copied quote_revision_prices;
    pin quote_revision_catalogs;
    bought partner_price_policies;
    sold store_retail_policies;
BEGIN
    IF app_session_is_runtime() AND app_current_organization_id() IS DISTINCT FROM NEW.organization_id THEN
        RAISE EXCEPTION 'the prices of a quote are not authorized (#455)' USING ERRCODE = '42501';
    END IF;
    -- #455: a discount keeps what its source was made with.
    IF quote_discount_source(NEW.quote_revision_id) IS NOT NULL THEN
        SELECT * INTO copied FROM quote_revision_prices
         WHERE quote_revision_id = quote_discount_source(NEW.quote_revision_id);
        IF NOT FOUND THEN
            RAISE EXCEPTION 'the source of the discount does not have this (#455)' USING ERRCODE = '23514';
        END IF;
        copied.quote_revision_id := NEW.quote_revision_id;
        copied.created_at := NOW();
        RETURN copied;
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
    copied quote_revision_price_items;
    header quote_revision_prices;
BEGIN
    IF app_session_is_runtime() AND app_current_organization_id() IS DISTINCT FROM NEW.organization_id THEN
        RAISE EXCEPTION 'the prices of a quote are not authorized (#455)' USING ERRCODE = '42501';
    END IF;
    -- #455: a discount keeps what its source was made with.
    IF quote_discount_source(NEW.quote_revision_id) IS NOT NULL THEN
        SELECT * INTO copied FROM quote_revision_price_items
         WHERE quote_revision_id = quote_discount_source(NEW.quote_revision_id) AND furniture_instance_id = NEW.furniture_instance_id;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'the source of the discount does not have this (#455)' USING ERRCODE = '23514';
        END IF;
        copied.quote_revision_id := NEW.quote_revision_id;
        RETURN copied;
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

CREATE TABLE quote_discount_requests (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    organization_id UUID NOT NULL REFERENCES organizations(id),
    project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    quote_revision_id UUID NOT NULL,
    discount_percent NUMERIC(5, 2) NOT NULL CHECK (discount_percent > 0 AND discount_percent < 100),
    reason TEXT NOT NULL CHECK (char_length(btrim(reason)) BETWEEN 1 AND 500),
    currency TEXT NOT NULL,
    -- What the quote says now, and what it would say.
    current_total NUMERIC(14, 2) NOT NULL CHECK (current_total >= 0),
    discounted_total NUMERIC(14, 2) NOT NULL CHECK (discounted_total >= 0),
    state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'approved', 'rejected', 'cancelled')),
    requested_by UUID REFERENCES users(id),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    decided_by UUID REFERENCES users(id),
    decided_at TIMESTAMPTZ,
    decision_note TEXT CHECK (char_length(decision_note) <= 500),
    result_quote_revision_id UUID,
    FOREIGN KEY (quote_revision_id, project_id) REFERENCES quote_revisions(id, project_id) ON DELETE CASCADE,
    FOREIGN KEY (result_quote_revision_id, project_id) REFERENCES quote_revisions(id, project_id) ON DELETE CASCADE,
    CHECK ((state = 'pending') = (decided_at IS NULL)),
    CHECK ((state = 'approved') = (result_quote_revision_id IS NOT NULL))
);
CREATE INDEX quote_discount_requests_organization ON quote_discount_requests (organization_id, created_at DESC, id DESC);
CREATE INDEX quote_discount_requests_project ON quote_discount_requests (project_id);
CREATE INDEX quote_discount_requests_result ON quote_discount_requests (result_quote_revision_id);
CREATE UNIQUE INDEX quote_discount_requests_one_pending ON quote_discount_requests (quote_revision_id) WHERE state = 'pending';

CREATE FUNCTION guard_quote_discount_request()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        IF current_setting('app.allow_project_cascade_delete', true) = 'on' THEN
            RETURN OLD;
        END IF;
        RAISE EXCEPTION 'the discount requests of a quote are kept (#455)' USING ERRCODE = '42501';
    END IF;
    IF app_session_is_runtime() AND (app_current_user_id() IS NULL
        OR app_current_support_session_id() IS NOT NULL
        OR app_current_organization_id() IS DISTINCT FROM NEW.organization_id) THEN
        RAISE EXCEPTION 'the discount request is not authorized (#455)' USING ERRCODE = '42501';
    END IF;
    IF TG_OP = 'INSERT' THEN
        -- Only on the last quote of a project of the store, sold at its prices.
        IF NOT EXISTS (
            SELECT 1 FROM quote_revisions q
             WHERE q.id = NEW.quote_revision_id AND q.project_id = NEW.project_id AND q.organization_id = NEW.organization_id
               AND jsonb_typeof(q.commercial_snapshot -> 'retail') = 'object'
               AND NOT EXISTS (SELECT 1 FROM quote_revisions later WHERE later.project_id = q.project_id AND later.revision_number > q.revision_number)) THEN
            RAISE EXCEPTION 'this quote takes no discount (#455)' USING ERRCODE = '23514';
        END IF;
        NEW.state := 'pending';
        NEW.requested_by := app_current_user_id();
        NEW.created_at := NOW();
        NEW.decided_by := NULL;
        NEW.decided_at := NULL;
        NEW.decision_note := NULL;
        NEW.result_quote_revision_id := NULL;
        RETURN NEW;
    END IF;

    IF OLD.state <> 'pending' OR NEW.state = 'pending' THEN
        RAISE EXCEPTION 'the discount request was already decided (#455)' USING ERRCODE = '42501';
    END IF;
    IF (NEW.id, NEW.organization_id, NEW.project_id, NEW.quote_revision_id, NEW.discount_percent, NEW.reason, NEW.currency, NEW.current_total,
        NEW.discounted_total, NEW.requested_by, NEW.created_at) IS DISTINCT FROM
       (OLD.id, OLD.organization_id, OLD.project_id, OLD.quote_revision_id, OLD.discount_percent, OLD.reason, OLD.currency, OLD.current_total,
        OLD.discounted_total, OLD.requested_by, OLD.created_at) THEN
        RAISE EXCEPTION 'a discount request does not change (#455)' USING ERRCODE = '42501';
    END IF;
    NEW.decided_by := app_current_user_id();
    NEW.decided_at := NOW();
    -- Who asked takes it back; somebody else decides.
    IF (NEW.state = 'cancelled') <> (NEW.decided_by IS NOT DISTINCT FROM OLD.requested_by) THEN
        RAISE EXCEPTION 'nobody decides their own discount (#455)' USING ERRCODE = '42501', CONSTRAINT = 'quote_discount_requests_own';
    END IF;
    IF NEW.state = 'approved' AND NOT EXISTS (
        SELECT 1 FROM quote_revisions q
         WHERE q.id = NEW.result_quote_revision_id AND quote_discount_source(q.id) = NEW.quote_revision_id
           AND (q.commercial_snapshot #>> '{retail,discountPercent}')::numeric = NEW.discount_percent) THEN
        RAISE EXCEPTION 'an approved discount needs its quote (#455)' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION guard_quote_discount_request() FROM PUBLIC;
CREATE TRIGGER guard_quote_discount_request
    BEFORE INSERT OR UPDATE OR DELETE ON quote_discount_requests
    FOR EACH ROW EXECUTE FUNCTION guard_quote_discount_request();

ALTER TABLE quote_discount_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE quote_discount_requests FORCE ROW LEVEL SECURITY;
CREATE POLICY quote_discount_requests_read ON quote_discount_requests
    FOR SELECT TO granete_app USING (organization_id = app_current_organization_id());
CREATE POLICY quote_discount_requests_insert ON quote_discount_requests
    FOR INSERT TO granete_app
    WITH CHECK (organization_id = app_current_organization_id() AND app_can_access_project(project_id) AND app_can_write_organization(organization_id));
CREATE POLICY quote_discount_requests_update ON quote_discount_requests
    FOR UPDATE TO granete_app
    USING (organization_id = app_current_organization_id())
    WITH CHECK (organization_id = app_current_organization_id() AND app_can_write_organization(organization_id));

REVOKE ALL ON quote_discount_requests FROM granete_app;
GRANT SELECT ON quote_discount_requests TO granete_app;
GRANT INSERT (organization_id, project_id, quote_revision_id, discount_percent, reason, currency, current_total, discounted_total) ON quote_discount_requests TO granete_app;
GRANT UPDATE (state, decision_note, result_quote_revision_id) ON quote_discount_requests TO granete_app;

INSERT INTO rls_policy_inventory (table_name, classification, read_scope, write_scope, rationale)
VALUES ('quote_discount_requests', 'tenant-owned', 'current-organization', 'current-organization',
    'Discounts of a store that wait for somebody else of the store (#455): private to the store, the factory does not read them');
