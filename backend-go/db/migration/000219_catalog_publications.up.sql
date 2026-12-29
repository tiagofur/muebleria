-- #454: the versions of its catalog that a factory offers to its stores. A
-- draft only holds which furniture was chosen; publishing freezes what the
-- stores may see and numbers it. Nothing published changes afterwards.

CREATE TABLE catalog_publications (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    organization_id UUID NOT NULL REFERENCES organizations(id),
    status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'retired')),
    version BIGINT CHECK (version >= 1),
    -- Optimistic concurrency of the row; `version` is the published number.
    revision BIGINT NOT NULL DEFAULT 1 CHECK (revision >= 1),
    notes TEXT NOT NULL DEFAULT '' CHECK (char_length(notes) <= 1000),
    product_ids UUID[] NOT NULL DEFAULT '{}'
        CHECK (cardinality(product_ids) <= 2000 AND array_position(product_ids, NULL) IS NULL),
    -- What the products share: categories and options, without private data.
    manifest JSONB CHECK (jsonb_typeof(manifest) = 'object'),
    content_fingerprint TEXT,
    -- Also covers how the factory builds each product. Stores never read it.
    source_fingerprint TEXT,
    created_by UUID REFERENCES users(id),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    published_by UUID REFERENCES users(id),
    published_at TIMESTAMPTZ,
    retired_by UUID REFERENCES users(id),
    retired_at TIMESTAMPTZ,
    retire_reason TEXT CHECK (char_length(retire_reason) <= 500),
    UNIQUE (id, organization_id),
    CONSTRAINT catalog_publications_number UNIQUE (organization_id, version),
    CONSTRAINT catalog_publication_frozen CHECK (
        (status = 'draft' AND version IS NULL AND manifest IS NULL AND content_fingerprint IS NULL
            AND source_fingerprint IS NULL AND published_at IS NULL)
        OR (status <> 'draft' AND version IS NOT NULL AND manifest IS NOT NULL AND content_fingerprint IS NOT NULL
            AND source_fingerprint IS NOT NULL AND published_at IS NOT NULL AND cardinality(product_ids) > 0)),
    CONSTRAINT catalog_publication_retire_needs_reason CHECK (
        (status = 'retired') = (retired_at IS NOT NULL)
        AND (status = 'retired') = (btrim(COALESCE(retire_reason, '')) <> ''))
);
CREATE UNIQUE INDEX catalog_publications_one_draft ON catalog_publications (organization_id) WHERE status = 'draft';
CREATE INDEX catalog_publications_recent ON catalog_publications (organization_id, created_at DESC, id DESC);

CREATE TABLE catalog_publication_items (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    organization_id UUID NOT NULL REFERENCES organizations(id),
    publication_id UUID NOT NULL,
    position INTEGER NOT NULL CHECK (position >= 0),
    -- The furniture of the factory's catalog. It may be deleted later and the
    -- publication still resolves, so it is not a foreign key.
    product_id UUID NOT NULL,
    product JSONB NOT NULL CHECK (jsonb_typeof(product) = 'object'),
    checksum TEXT NOT NULL,
    source_version BIGINT NOT NULL CHECK (source_version >= 1),
    source_fingerprint TEXT NOT NULL,
    FOREIGN KEY (publication_id, organization_id) REFERENCES catalog_publications(id, organization_id),
    UNIQUE (publication_id, product_id),
    UNIQUE (publication_id, position)
);
CREATE INDEX catalog_publication_items_organization ON catalog_publication_items (organization_id);

CREATE FUNCTION guard_catalog_publication()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
    IF app_session_is_runtime() AND (app_current_user_id() IS NULL
        OR app_current_support_session_id() IS NOT NULL
        OR app_current_organization_id() IS DISTINCT FROM NEW.organization_id) THEN
        RAISE EXCEPTION 'catalog publication change is not authorized (#454)' USING ERRCODE = '42501';
    END IF;

    IF TG_OP = 'INSERT' THEN
        IF NOT EXISTS (SELECT 1 FROM organizations WHERE id = NEW.organization_id AND type = 'factory') THEN
            RAISE EXCEPTION 'only a factory publishes its catalog (#454)' USING ERRCODE = '23514';
        END IF;
        IF NEW.status <> 'draft' OR NEW.revision <> 1 THEN
            RAISE EXCEPTION 'a catalog publication starts as a draft (#454)' USING ERRCODE = '23514';
        END IF;
        NEW.created_by := app_current_user_id();
        NEW.created_at := NOW();
        NEW.updated_at := NOW();
        NEW.published_by := NULL;
        NEW.retired_by := NULL;
        RETURN NEW;
    END IF;

    IF NEW.revision <> OLD.revision + 1 THEN
        RAISE EXCEPTION 'catalog publication revision must advance by 1 (#454)' USING ERRCODE = '23514';
    END IF;
    IF (NEW.id, NEW.organization_id, NEW.created_at) IS DISTINCT FROM (OLD.id, OLD.organization_id, OLD.created_at)
       OR NEW.created_by IS DISTINCT FROM OLD.created_by THEN
        RAISE EXCEPTION 'a catalog publication keeps its origin (#454)' USING ERRCODE = '42501';
    END IF;
    IF (OLD.status, NEW.status) NOT IN (('draft', 'draft'), ('draft', 'published'), ('published', 'retired')) THEN
        RAISE EXCEPTION 'invalid catalog publication transition (#454)' USING ERRCODE = '23514';
    END IF;
    IF OLD.status = 'published' AND (NEW.version, NEW.notes, NEW.product_ids, NEW.manifest, NEW.content_fingerprint, NEW.source_fingerprint)
       IS DISTINCT FROM (OLD.version, OLD.notes, OLD.product_ids, OLD.manifest, OLD.content_fingerprint, OLD.source_fingerprint) THEN
        RAISE EXCEPTION 'a published catalog does not change (#454)' USING ERRCODE = '42501';
    END IF;
    NEW.updated_at := NOW();
    NEW.published_by := OLD.published_by;
    NEW.published_at := OLD.published_at;
    NEW.retired_by := NULL;
    NEW.retired_at := NULL;
    IF OLD.status = 'draft' AND NEW.status = 'published' THEN
        IF ARRAY(SELECT product_id FROM catalog_publication_items WHERE publication_id = NEW.id ORDER BY product_id)
           IS DISTINCT FROM ARRAY(SELECT DISTINCT unnest(NEW.product_ids) ORDER BY 1) THEN
            RAISE EXCEPTION 'a published catalog holds exactly the chosen products (#454)' USING ERRCODE = '23514';
        END IF;
        -- One publication of the factory at a time. Whoever read an older
        -- number runs into the unique constraint.
        PERFORM pg_advisory_xact_lock(hashtextextended('catalog_publications:' || NEW.organization_id::text, 0));
        SELECT COALESCE(MAX(version), 0) + 1 INTO NEW.version
          FROM catalog_publications WHERE organization_id = NEW.organization_id;
        NEW.published_by := app_current_user_id();
        NEW.published_at := NOW();
    ELSIF NEW.status = 'retired' THEN
        NEW.retired_by := app_current_user_id();
        NEW.retired_at := NOW();
    END IF;
    RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION guard_catalog_publication() FROM PUBLIC;
CREATE TRIGGER guard_catalog_publication
    BEFORE INSERT OR UPDATE ON catalog_publications
    FOR EACH ROW EXECUTE FUNCTION guard_catalog_publication();

-- The products enter with the draft that is being published and stay.
CREATE FUNCTION guard_catalog_publication_item()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
    IF TG_OP <> 'INSERT' THEN
        RAISE EXCEPTION 'a published catalog does not change (#454)' USING ERRCODE = '42501';
    END IF;
    PERFORM 1 FROM catalog_publications
      WHERE id = NEW.publication_id AND organization_id = NEW.organization_id AND status = 'draft'
      FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'a published catalog does not change (#454)' USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION guard_catalog_publication_item() FROM PUBLIC;
CREATE TRIGGER guard_catalog_publication_item
    BEFORE INSERT OR UPDATE OR DELETE ON catalog_publication_items
    FOR EACH ROW EXECUTE FUNCTION guard_catalog_publication_item();

ALTER TABLE catalog_publications ENABLE ROW LEVEL SECURITY;
ALTER TABLE catalog_publications FORCE ROW LEVEL SECURITY;
ALTER TABLE catalog_publication_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE catalog_publication_items FORCE ROW LEVEL SECURITY;

CREATE POLICY catalog_publications_read ON catalog_publications
    FOR SELECT TO granete_app USING (organization_id = app_current_organization_id());
CREATE POLICY catalog_publications_insert ON catalog_publications
    FOR INSERT TO granete_app
    WITH CHECK (organization_id = app_current_organization_id() AND app_can_write_organization(organization_id));
CREATE POLICY catalog_publications_update ON catalog_publications
    FOR UPDATE TO granete_app
    USING (organization_id = app_current_organization_id() AND app_can_write_organization(organization_id))
    WITH CHECK (organization_id = app_current_organization_id() AND app_can_write_organization(organization_id));
CREATE POLICY catalog_publication_items_read ON catalog_publication_items
    FOR SELECT TO granete_app USING (organization_id = app_current_organization_id());
CREATE POLICY catalog_publication_items_insert ON catalog_publication_items
    FOR INSERT TO granete_app
    WITH CHECK (organization_id = app_current_organization_id() AND app_can_write_organization(organization_id));

REVOKE ALL ON catalog_publications, catalog_publication_items FROM granete_app;
GRANT SELECT ON catalog_publications, catalog_publication_items TO granete_app;
GRANT INSERT (organization_id, notes, product_ids) ON catalog_publications TO granete_app;
GRANT UPDATE (status, revision, notes, product_ids, manifest, content_fingerprint, source_fingerprint, retire_reason)
    ON catalog_publications TO granete_app;
GRANT INSERT ON catalog_publication_items TO granete_app;

INSERT INTO rls_policy_inventory (table_name, classification, read_scope, write_scope, rationale)
VALUES
    ('catalog_publications', 'tenant-owned', 'current-organization', 'current-organization-lifecycle',
     'Versions of the catalog a factory offers (#454): only the factory reads them until a store subscribes; published rows are immutable'),
    ('catalog_publication_items', 'tenant-owned', 'current-organization', 'current-organization-insert-only',
     'Products of one catalog publication (#454): written once with the publication, without costs or recipes');
