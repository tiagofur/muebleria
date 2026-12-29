-- #454: a store uses one published version of its factory's catalog and moves
-- to a newer one when it decides to. Stores never read the tables of the
-- factory: two functions hand them what was published for them, without the
-- private fingerprints.

CREATE TABLE store_catalog_subscriptions (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    relationship_id UUID NOT NULL REFERENCES organization_relationships(id),
    store_organization_id UUID NOT NULL REFERENCES organizations(id),
    factory_organization_id UUID NOT NULL REFERENCES organizations(id),
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'ended')),
    current_publication_id UUID NOT NULL,
    created_by UUID REFERENCES users(id),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    ended_by UUID REFERENCES users(id),
    ended_at TIMESTAMPTZ,
    version BIGINT NOT NULL DEFAULT 1 CHECK (version >= 1),
    FOREIGN KEY (current_publication_id, factory_organization_id) REFERENCES catalog_publications(id, organization_id),
    CHECK (store_organization_id <> factory_organization_id),
    CHECK ((status = 'ended') = (ended_at IS NOT NULL))
);
CREATE UNIQUE INDEX store_catalog_subscriptions_open ON store_catalog_subscriptions (relationship_id) WHERE status = 'active';
CREATE INDEX store_catalog_subscriptions_store ON store_catalog_subscriptions (store_organization_id, created_at DESC, id DESC);
CREATE INDEX store_catalog_subscriptions_factory ON store_catalog_subscriptions (factory_organization_id, created_at DESC, id DESC);

-- Every version a store used. What it sold with one still resolves after it
-- moves on, the relationship stops or the factory retires the version.
CREATE TABLE store_catalog_applied_publications (
    subscription_id UUID NOT NULL REFERENCES store_catalog_subscriptions(id),
    publication_id UUID NOT NULL REFERENCES catalog_publications(id),
    store_organization_id UUID NOT NULL REFERENCES organizations(id),
    applied_by UUID REFERENCES users(id),
    applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (subscription_id, publication_id)
);
CREATE INDEX store_catalog_applied_publications_store ON store_catalog_applied_publications (store_organization_id, publication_id);

-- Whether the store may use this capability of the relationship now.
CREATE FUNCTION store_catalog_relationship_allows(p_relationship_id UUID, p_store_id UUID, p_factory_id UUID, p_capability TEXT)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
    SELECT EXISTS (
        SELECT 1
          FROM organization_relationships r
          JOIN organizations source ON source.id = r.source_organization_id
          JOIN organizations target ON target.id = r.target_organization_id
         WHERE r.id = p_relationship_id
           AND ((r.type = 'sales_channel' AND r.source_organization_id = p_factory_id AND r.target_organization_id = p_store_id)
             OR (r.type = 'manufacturer' AND r.source_organization_id = p_store_id AND r.target_organization_id = p_factory_id))
           AND r.status = 'active' AND r.valid_from <= NOW() AND (r.valid_to IS NULL OR r.valid_to > NOW())
           AND source.status = 'active' AND target.status = 'active'
           AND p_capability = ANY (r.capabilities))
$$;
REVOKE ALL ON FUNCTION store_catalog_relationship_allows(UUID, UUID, UUID, TEXT) FROM PUBLIC;

CREATE FUNCTION guard_store_catalog_subscription()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
    offered catalog_publications;
    used BIGINT;
BEGIN
    IF app_session_is_runtime() AND (app_current_user_id() IS NULL
        OR app_current_support_session_id() IS NOT NULL
        OR app_current_organization_id() IS DISTINCT FROM NEW.store_organization_id) THEN
        RAISE EXCEPTION 'catalog subscription change is not authorized (#454)' USING ERRCODE = '42501';
    END IF;
    NEW.updated_at := NOW();
    IF TG_OP = 'INSERT' THEN
        IF NEW.status <> 'active' OR NEW.version <> 1 THEN
            RAISE EXCEPTION 'a catalog subscription starts active (#454)' USING ERRCODE = '23514';
        END IF;
        NEW.created_by := app_current_user_id();
        NEW.created_at := NOW();
        NEW.ended_by := NULL;
    ELSE
        IF NEW.version <> OLD.version + 1 THEN
            RAISE EXCEPTION 'catalog subscription version must advance by 1 (#454)' USING ERRCODE = '23514';
        END IF;
        IF OLD.status = 'ended'
           OR (NEW.id, NEW.relationship_id, NEW.store_organization_id, NEW.factory_organization_id, NEW.created_at)
              IS DISTINCT FROM (OLD.id, OLD.relationship_id, OLD.store_organization_id, OLD.factory_organization_id, OLD.created_at)
           OR NEW.created_by IS DISTINCT FROM OLD.created_by THEN
            RAISE EXCEPTION 'a catalog subscription keeps its origin (#454)' USING ERRCODE = '42501';
        END IF;
        IF NEW.status = 'ended' THEN
            IF NEW.current_publication_id <> OLD.current_publication_id THEN
                RAISE EXCEPTION 'a catalog subscription ends with the version it used (#454)' USING ERRCODE = '42501';
            END IF;
            NEW.last_applied_at := OLD.last_applied_at;
            NEW.ended_by := app_current_user_id();
            NEW.ended_at := NOW();
            RETURN NEW;
        END IF;
        IF NEW.current_publication_id = OLD.current_publication_id THEN
            RAISE EXCEPTION 'the store already uses this version (#454)' USING ERRCODE = '23514';
        END IF;
    END IF;

    -- A suspension or a retirement either happened before or waits.
    PERFORM 1 FROM organization_relationships WHERE id = NEW.relationship_id FOR SHARE;
    IF NOT store_catalog_relationship_allows(NEW.relationship_id, NEW.store_organization_id, NEW.factory_organization_id, 'catalog:consume')
       OR (TG_OP = 'UPDATE' AND NOT store_catalog_relationship_allows(
            NEW.relationship_id, NEW.store_organization_id, NEW.factory_organization_id, 'catalog:receive_updates')) THEN
        RAISE EXCEPTION 'the relationship does not allow this catalog (#454)' USING ERRCODE = '42501';
    END IF;
    SELECT * INTO offered FROM catalog_publications
     WHERE id = NEW.current_publication_id AND organization_id = NEW.factory_organization_id FOR SHARE;
    IF TG_OP = 'UPDATE' THEN
        SELECT version INTO used FROM catalog_publications WHERE id = OLD.current_publication_id;
    END IF;
    IF offered.id IS NULL OR offered.status <> 'published' OR offered.version <= COALESCE(used, 0) THEN
        RAISE EXCEPTION 'this catalog version is not offered (#454)' USING ERRCODE = '23514', CONSTRAINT = 'store_catalog_version_offered';
    END IF;
    NEW.last_applied_at := NOW();
    NEW.ended_at := NULL;
    RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION guard_store_catalog_subscription() FROM PUBLIC;
CREATE TRIGGER guard_store_catalog_subscription
    BEFORE INSERT OR UPDATE ON store_catalog_subscriptions
    FOR EACH ROW EXECUTE FUNCTION guard_store_catalog_subscription();

CREATE FUNCTION record_store_catalog_application()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
    INSERT INTO store_catalog_applied_publications (subscription_id, publication_id, store_organization_id, applied_by)
    VALUES (NEW.id, NEW.current_publication_id, NEW.store_organization_id, app_current_user_id())
    ON CONFLICT DO NOTHING;
    RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION record_store_catalog_application() FROM PUBLIC;
CREATE TRIGGER record_store_catalog_application
    AFTER INSERT OR UPDATE ON store_catalog_subscriptions
    FOR EACH ROW EXECUTE FUNCTION record_store_catalog_application();

-- The version a relationship offers now, for either party: the last one that
-- is still published. No content travels here.
CREATE FUNCTION offered_catalog_publication(p_relationship_id UUID)
RETURNS TABLE (publication_id UUID, version BIGINT, published_at TIMESTAMPTZ, product_count INTEGER)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
    SELECT p.id, p.version, p.published_at, cardinality(p.product_ids)
      FROM organization_relationships r
     CROSS JOIN LATERAL (SELECT
            CASE r.type WHEN 'sales_channel' THEN r.source_organization_id ELSE r.target_organization_id END AS factory_id,
            CASE r.type WHEN 'sales_channel' THEN r.target_organization_id ELSE r.source_organization_id END AS store_id) party
      JOIN catalog_publications p ON p.organization_id = party.factory_id AND p.status = 'published'
     WHERE r.id = p_relationship_id
       AND app_current_organization_id() IN (party.factory_id, party.store_id)
       AND store_catalog_relationship_allows(r.id, party.store_id, party.factory_id, 'catalog:consume')
     ORDER BY p.version DESC LIMIT 1
$$;
REVOKE ALL ON FUNCTION offered_catalog_publication(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION offered_catalog_publication(UUID) TO granete_app;

-- A store reads the content of the versions it used, always, and of the newer
-- ones while its relationship brings updates. Knowing an id opens nothing.
CREATE FUNCTION store_can_read_catalog_publication(p_publication_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
    SELECT EXISTS (
        SELECT 1 FROM store_catalog_applied_publications a
         WHERE a.publication_id = p_publication_id AND a.store_organization_id = app_current_organization_id()
    ) OR EXISTS (
        SELECT 1
          FROM catalog_publications p
          JOIN store_catalog_subscriptions s ON s.factory_organization_id = p.organization_id
          JOIN catalog_publications used ON used.id = s.current_publication_id
         WHERE p.id = p_publication_id AND p.status = 'published' AND p.version > used.version
           AND s.status = 'active' AND s.store_organization_id = app_current_organization_id()
           AND store_catalog_relationship_allows(s.relationship_id, s.store_organization_id, s.factory_organization_id, 'catalog:consume')
           AND store_catalog_relationship_allows(s.relationship_id, s.store_organization_id, s.factory_organization_id, 'catalog:receive_updates'))
$$;
REVOKE ALL ON FUNCTION store_can_read_catalog_publication(UUID) FROM PUBLIC;

CREATE FUNCTION store_catalog_publication(p_publication_id UUID)
RETURNS TABLE (id UUID, factory_organization_id UUID, status TEXT, version BIGINT, manifest JSONB, content_fingerprint TEXT, published_at TIMESTAMPTZ)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
    SELECT p.id, p.organization_id, p.status, p.version, p.manifest, p.content_fingerprint, p.published_at
      FROM catalog_publications p
     WHERE p.id = p_publication_id AND p.status <> 'draft' AND store_can_read_catalog_publication(p.id)
$$;
REVOKE ALL ON FUNCTION store_catalog_publication(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION store_catalog_publication(UUID) TO granete_app;

CREATE FUNCTION store_catalog_publication_items(p_publication_id UUID)
RETURNS TABLE (item_position INTEGER, product JSONB, checksum TEXT, source_version BIGINT)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
    SELECT i.position, i.product, i.checksum, i.source_version
      FROM catalog_publication_items i
     WHERE i.publication_id = p_publication_id AND store_can_read_catalog_publication(p_publication_id)
     ORDER BY i.position
$$;
REVOKE ALL ON FUNCTION store_catalog_publication_items(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION store_catalog_publication_items(UUID) TO granete_app;

-- The number and state of the version in use, for the two parties.
CREATE FUNCTION subscribed_catalog_version(p_subscription_id UUID)
RETURNS TABLE (version BIGINT, status TEXT)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
    SELECT p.version, p.status
      FROM store_catalog_subscriptions s
      JOIN catalog_publications p ON p.id = s.current_publication_id
     WHERE s.id = p_subscription_id
       AND app_current_organization_id() IN (s.store_organization_id, s.factory_organization_id)
$$;
REVOKE ALL ON FUNCTION subscribed_catalog_version(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION subscribed_catalog_version(UUID) TO granete_app;

ALTER TABLE store_catalog_subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE store_catalog_subscriptions FORCE ROW LEVEL SECURITY;
ALTER TABLE store_catalog_applied_publications ENABLE ROW LEVEL SECURITY;
ALTER TABLE store_catalog_applied_publications FORCE ROW LEVEL SECURITY;
CREATE POLICY store_catalog_subscriptions_read ON store_catalog_subscriptions
    FOR SELECT TO granete_app USING (app_current_organization_id() IN (store_organization_id, factory_organization_id));
CREATE POLICY store_catalog_subscriptions_insert ON store_catalog_subscriptions
    FOR INSERT TO granete_app
    WITH CHECK (store_organization_id = app_current_organization_id() AND app_can_write_organization(store_organization_id));
CREATE POLICY store_catalog_subscriptions_update ON store_catalog_subscriptions
    FOR UPDATE TO granete_app
    USING (store_organization_id = app_current_organization_id() AND app_can_write_organization(store_organization_id))
    WITH CHECK (store_organization_id = app_current_organization_id() AND app_can_write_organization(store_organization_id));
CREATE POLICY store_catalog_applied_publications_read ON store_catalog_applied_publications
    FOR SELECT TO granete_app USING (store_organization_id = app_current_organization_id());

REVOKE ALL ON store_catalog_subscriptions, store_catalog_applied_publications FROM granete_app;
GRANT SELECT ON store_catalog_subscriptions, store_catalog_applied_publications TO granete_app;
GRANT INSERT (relationship_id, store_organization_id, factory_organization_id, current_publication_id) ON store_catalog_subscriptions TO granete_app;
GRANT UPDATE (status, current_publication_id, version) ON store_catalog_subscriptions TO granete_app;

INSERT INTO rls_policy_inventory (table_name, classification, read_scope, write_scope, rationale)
VALUES
    ('store_catalog_subscriptions', 'explicitly-shared', 'relationship-parties', 'store-organization',
     'Which version of the factory catalog a store uses (#454): both parties read it, only the store changes it; the trigger checks relationship and version'),
    ('store_catalog_applied_publications', 'append-only', 'store-organization', 'definer-only',
     'Every catalog version a store used (#454): what it may always resolve');
