-- #454: which version of the factory's catalog a quote of a store was made
-- with, and which published product each unit is. It is written with the
-- revision and never again: publishing, retiring or applying another version
-- changes nothing of what was quoted.

CREATE TABLE quote_revision_catalogs (
    quote_revision_id UUID PRIMARY KEY,
    project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    organization_id UUID NOT NULL REFERENCES organizations(id),
    factory_organization_id UUID NOT NULL REFERENCES organizations(id),
    relationship_id UUID NOT NULL REFERENCES organization_relationships(id),
    subscription_id UUID NOT NULL REFERENCES store_catalog_subscriptions(id),
    publication_id UUID NOT NULL,
    catalog_version BIGINT NOT NULL CHECK (catalog_version >= 1),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    FOREIGN KEY (quote_revision_id, project_id) REFERENCES quote_revisions(id, project_id) ON DELETE CASCADE,
    FOREIGN KEY (publication_id, factory_organization_id) REFERENCES catalog_publications(id, organization_id),
    UNIQUE (quote_revision_id, publication_id),
    CHECK (organization_id <> factory_organization_id)
);
CREATE INDEX quote_revision_catalogs_project ON quote_revision_catalogs (project_id);
CREATE INDEX quote_revision_catalogs_organization ON quote_revision_catalogs (organization_id, project_id);
CREATE INDEX quote_revision_catalogs_publication ON quote_revision_catalogs (publication_id);

CREATE TABLE quote_revision_catalog_items (
    quote_revision_id UUID NOT NULL,
    furniture_instance_id UUID NOT NULL,
    project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    organization_id UUID NOT NULL REFERENCES organizations(id),
    publication_id UUID NOT NULL,
    -- Why the unit is not a product of this version. NULL when it is one.
    unpinned_reason TEXT CHECK (unpinned_reason IN ('own_product', 'not_linked', 'copy_changed', 'product_not_published', 'option_not_published')),
    product_id UUID,
    source_version BIGINT,
    checksum TEXT,
    -- The published option of each choice, with the ids of the factory.
    options JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(options) = 'array'),
    PRIMARY KEY (quote_revision_id, furniture_instance_id),
    FOREIGN KEY (quote_revision_id, publication_id) REFERENCES quote_revision_catalogs(quote_revision_id, publication_id) ON DELETE CASCADE,
    FOREIGN KEY (quote_revision_id, furniture_instance_id) REFERENCES quote_revision_items(quote_revision_id, furniture_instance_id) ON DELETE CASCADE,
    FOREIGN KEY (publication_id, product_id) REFERENCES catalog_publication_items(publication_id, product_id),
    CHECK ((unpinned_reason IS NULL) = (product_id IS NOT NULL)),
    CHECK ((product_id IS NULL) = (source_version IS NULL) AND (product_id IS NULL) = (checksum IS NULL)),
    CHECK (product_id IS NOT NULL OR options = '[]'::jsonb)
);
CREATE INDEX quote_revision_catalog_items_project ON quote_revision_catalog_items (project_id);
CREATE INDEX quote_revision_catalog_items_organization ON quote_revision_catalog_items (organization_id, project_id);

-- The database reads the version and the product by itself. Definer because a
-- store does not read the tables of its factory.
CREATE FUNCTION guard_quote_revision_catalog()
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
REVOKE ALL ON FUNCTION guard_quote_revision_catalog() FROM PUBLIC;
CREATE TRIGGER guard_quote_revision_catalog
    BEFORE INSERT ON quote_revision_catalogs
    FOR EACH ROW EXECUTE FUNCTION guard_quote_revision_catalog();

CREATE FUNCTION guard_quote_revision_catalog_item()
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
REVOKE ALL ON FUNCTION guard_quote_revision_catalog_item() FROM PUBLIC;
CREATE TRIGGER guard_quote_revision_catalog_item
    BEFORE INSERT ON quote_revision_catalog_items
    FOR EACH ROW EXECUTE FUNCTION guard_quote_revision_catalog_item();

-- Only deleting the whole project removes them.
CREATE FUNCTION protect_quote_revision_catalog()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
    IF TG_OP = 'DELETE' AND current_setting('app.allow_project_cascade_delete', true) = 'on' THEN
        RETURN OLD;
    END IF;
    RAISE EXCEPTION 'the catalog of a quote is immutable (#454)' USING ERRCODE = '42501';
END
$$;
CREATE TRIGGER protect_quote_revision_catalog
    BEFORE UPDATE OR DELETE ON quote_revision_catalogs
    FOR EACH ROW EXECUTE FUNCTION protect_quote_revision_catalog();
CREATE TRIGGER protect_quote_revision_catalog
    BEFORE UPDATE OR DELETE ON quote_revision_catalog_items
    FOR EACH ROW EXECUTE FUNCTION protect_quote_revision_catalog();

ALTER TABLE quote_revision_catalogs ENABLE ROW LEVEL SECURITY;
ALTER TABLE quote_revision_catalogs FORCE ROW LEVEL SECURITY;
ALTER TABLE quote_revision_catalog_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE quote_revision_catalog_items FORCE ROW LEVEL SECURITY;
CREATE POLICY quote_revision_catalogs_read ON quote_revision_catalogs
    FOR SELECT TO granete_app USING (app_can_access_project(project_id));
CREATE POLICY quote_revision_catalogs_insert ON quote_revision_catalogs
    FOR INSERT TO granete_app
    WITH CHECK (app_can_access_project(project_id) AND app_shared_child_matches_project(project_id, organization_id)
        AND organization_id = app_current_organization_id());
CREATE POLICY quote_revision_catalog_items_read ON quote_revision_catalog_items
    FOR SELECT TO granete_app USING (app_can_access_project(project_id));
CREATE POLICY quote_revision_catalog_items_insert ON quote_revision_catalog_items
    FOR INSERT TO granete_app
    WITH CHECK (app_can_access_project(project_id) AND app_shared_child_matches_project(project_id, organization_id)
        AND organization_id = app_current_organization_id());

REVOKE ALL ON quote_revision_catalogs, quote_revision_catalog_items FROM granete_app;
GRANT SELECT ON quote_revision_catalogs, quote_revision_catalog_items TO granete_app;
GRANT INSERT (quote_revision_id, project_id, organization_id, factory_organization_id, relationship_id, subscription_id, publication_id) ON quote_revision_catalogs TO granete_app;
GRANT INSERT (quote_revision_id, furniture_instance_id, project_id, organization_id, publication_id, unpinned_reason, product_id, options) ON quote_revision_catalog_items TO granete_app;

INSERT INTO rls_policy_inventory (table_name, classification, read_scope, write_scope, rationale)
VALUES
    ('quote_revision_catalogs', 'explicitly-shared', 'project-organizations', 'owner-organization',
     'Version of the factory catalog a quote was made with (#454): written with the revision, never changed'),
    ('quote_revision_catalog_items', 'explicitly-shared', 'project-organizations', 'owner-organization',
     'Published product of each quoted unit (#454): written with the revision, never changed');
