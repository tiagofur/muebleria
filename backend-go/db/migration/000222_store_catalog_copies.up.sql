-- #454: stores started with a full copy of the catalog of their factory. This
-- says which copied piece of furniture is which published product. The system
-- compares; only a person of the store decides, and nothing is overwritten.

-- How the factory builds the product, without the ids of its catalog, so that
-- a copy can be compared with it. Versions published before stay without it.
ALTER TABLE catalog_publication_items ADD COLUMN recipe_fingerprint TEXT;

-- Whether a recipe is the one of a version this store may read. NULL when the
-- version does not say. The fingerprint of the factory never leaves.
CREATE FUNCTION store_catalog_recipe_matches(p_publication_id UUID, p_product_ids UUID[], p_recipe_fingerprints TEXT[])
RETURNS TABLE (item_index INTEGER, matches BOOLEAN)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
    SELECT asked.item_index::integer, i.recipe_fingerprint = asked.recipe_fingerprint
      FROM unnest(p_product_ids, p_recipe_fingerprints) WITH ORDINALITY AS asked(product_id, recipe_fingerprint, item_index)
      JOIN catalog_publication_items i ON i.publication_id = p_publication_id AND i.product_id = asked.product_id
     WHERE store_can_read_catalog_publication(p_publication_id)
$$;
REVOKE ALL ON FUNCTION store_catalog_recipe_matches(UUID, UUID[], TEXT[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION store_catalog_recipe_matches(UUID, UUID[], TEXT[]) TO granete_app;

CREATE TABLE store_catalog_copies (
    store_organization_id UUID NOT NULL REFERENCES organizations(id),
    module_id UUID NOT NULL REFERENCES modules(id) ON DELETE CASCADE,
    factory_organization_id UUID NOT NULL REFERENCES organizations(id),
    -- linked: it is this product of the factory. own: the store keeps it as a
    -- product of its own. pending: somebody took the decision back.
    decision TEXT NOT NULL CHECK (decision IN ('linked', 'own', 'pending')),
    product_id UUID,
    -- The version in use when the decision was taken.
    publication_id UUID NOT NULL REFERENCES catalog_publications(id),
    decided_by UUID REFERENCES users(id),
    decided_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    version BIGINT NOT NULL DEFAULT 1 CHECK (version >= 1),
    PRIMARY KEY (store_organization_id, factory_organization_id, module_id),
    CHECK ((decision = 'linked') = (product_id IS NOT NULL)),
    CHECK (store_organization_id <> factory_organization_id)
);
CREATE INDEX store_catalog_copies_module ON store_catalog_copies (module_id);
CREATE UNIQUE INDEX store_catalog_copies_product ON store_catalog_copies (store_organization_id, factory_organization_id, product_id)
    WHERE decision = 'linked';

CREATE FUNCTION guard_store_catalog_copy()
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
            RAISE EXCEPTION 'a decision about a copy starts at version 1 (#454)' USING ERRCODE = '23514';
        END IF;
    ELSE
        IF (NEW.store_organization_id, NEW.factory_organization_id, NEW.module_id)
           IS DISTINCT FROM (OLD.store_organization_id, OLD.factory_organization_id, OLD.module_id) THEN
            RAISE EXCEPTION 'a decision keeps its copy (#454)' USING ERRCODE = '42501';
        END IF;
        IF NEW.version <> OLD.version + 1 THEN
            RAISE EXCEPTION 'the version of a decision must advance by 1 (#454)' USING ERRCODE = '23514';
        END IF;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM modules WHERE id = NEW.module_id AND organization_id = NEW.store_organization_id) THEN
        RAISE EXCEPTION 'the store does not have this copy (#454)' USING ERRCODE = '23514';
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM store_catalog_subscriptions
         WHERE store_organization_id = NEW.store_organization_id AND factory_organization_id = NEW.factory_organization_id
           AND status = 'active' AND current_publication_id = NEW.publication_id) THEN
        RAISE EXCEPTION 'the store does not use this version (#454)' USING ERRCODE = '23514';
    END IF;
    IF NEW.decision = 'linked' AND NOT EXISTS (
        SELECT 1 FROM catalog_publication_items WHERE publication_id = NEW.publication_id AND product_id = NEW.product_id) THEN
        RAISE EXCEPTION 'this version does not have the product (#454)' USING ERRCODE = '23514';
    END IF;
    NEW.decided_by := app_current_user_id();
    NEW.decided_at := NOW();
    RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION guard_store_catalog_copy() FROM PUBLIC;
CREATE TRIGGER guard_store_catalog_copy
    BEFORE INSERT OR UPDATE ON store_catalog_copies
    FOR EACH ROW EXECUTE FUNCTION guard_store_catalog_copy();

ALTER TABLE store_catalog_copies ENABLE ROW LEVEL SECURITY;
ALTER TABLE store_catalog_copies FORCE ROW LEVEL SECURITY;
CREATE POLICY store_catalog_copies_read ON store_catalog_copies
    FOR SELECT TO granete_app USING (store_organization_id = app_current_organization_id());
CREATE POLICY store_catalog_copies_insert ON store_catalog_copies
    FOR INSERT TO granete_app
    WITH CHECK (store_organization_id = app_current_organization_id() AND app_can_write_organization(store_organization_id));
CREATE POLICY store_catalog_copies_update ON store_catalog_copies
    FOR UPDATE TO granete_app
    USING (store_organization_id = app_current_organization_id() AND app_can_write_organization(store_organization_id))
    WITH CHECK (store_organization_id = app_current_organization_id() AND app_can_write_organization(store_organization_id));

REVOKE ALL ON store_catalog_copies FROM granete_app;
GRANT SELECT ON store_catalog_copies TO granete_app;
GRANT INSERT (store_organization_id, module_id, factory_organization_id, decision, product_id, publication_id) ON store_catalog_copies TO granete_app;
GRANT UPDATE (decision, product_id, publication_id, version) ON store_catalog_copies TO granete_app;

INSERT INTO rls_policy_inventory (table_name, classification, read_scope, write_scope, rationale)
VALUES ('store_catalog_copies', 'tenant-owned', 'current-organization', 'current-organization',
    'Which copied furniture of a store is which product of its factory (#454): a decision of the store');
