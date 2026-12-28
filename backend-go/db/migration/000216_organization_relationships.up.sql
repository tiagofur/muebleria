-- #453: an explicit relationship between two workshops. It replaces
-- organizations.parent_organization_id as the source of authority: that column
-- stays only as the evidence this backfill reads.
--
-- The source proposes and the target accepts; `type` says what the target is
-- for the source. Nothing here opens the other workshop's data: a relationship
-- only names capabilities, and each command checks the one it needs.

CREATE TABLE organization_relationships (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    source_organization_id UUID NOT NULL REFERENCES organizations(id),
    target_organization_id UUID NOT NULL REFERENCES organizations(id),
    type TEXT NOT NULL CHECK (type IN (
        'sales_channel', 'manufacturer', 'installation_partner', 'service_partner'
    )),
    status TEXT NOT NULL CHECK (status IN (
        'draft', 'invited', 'active', 'suspended', 'terminated'
    )),
    capabilities TEXT[] NOT NULL,
    -- How the relationship came to exist.
    origin TEXT NOT NULL CHECK (origin IN ('proposal', 'provisioning', 'parent_backfill')),
    valid_from TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    valid_to TIMESTAMPTZ,
    terms_version INTEGER NOT NULL DEFAULT 1 CHECK (terms_version >= 1),
    status_reason TEXT CHECK (char_length(status_reason) <= 500),
    created_by UUID REFERENCES users(id),
    activated_by UUID REFERENCES users(id),
    activated_at TIMESTAMPTZ,
    suspended_by UUID REFERENCES users(id),
    -- Only the workshop that suspended may reactivate.
    suspended_by_organization_id UUID REFERENCES organizations(id),
    suspended_at TIMESTAMPTZ,
    terminated_by UUID REFERENCES users(id),
    terminated_by_organization_id UUID REFERENCES organizations(id),
    terminated_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    version BIGINT NOT NULL DEFAULT 1 CHECK (version >= 1),
    CONSTRAINT organization_relationship_two_workshops
        CHECK (source_organization_id <> target_organization_id),
    CONSTRAINT organization_relationship_period
        CHECK (valid_to IS NULL OR valid_to > valid_from),
    CONSTRAINT organization_relationship_capabilities_known
        CHECK (array_position(capabilities, NULL) IS NULL AND capabilities <@ CASE
            WHEN type IN ('sales_channel', 'manufacturer') THEN ARRAY[
                'catalog:consume', 'catalog:receive_updates', 'quote:submit', 'quote:view',
                'manufacturing_order:create', 'manufacturing_order:view_status',
                'manufacturing_order:review', 'commercial_status:share']
            WHEN type = 'installation_partner' THEN ARRAY[
                'installation_order:assign', 'installation_order:execute']
            ELSE ARRAY[]::TEXT[]
        END),
    CONSTRAINT organization_relationship_stop_needs_reason
        CHECK (status NOT IN ('suspended', 'terminated') OR btrim(COALESCE(status_reason, '')) <> '')
);

-- "B sells for A" and "A manufactures for B" are the same commercial link, so
-- at most one of the two is open. The other types depend on the direction.
CREATE UNIQUE INDEX organization_relationships_open_commercial
    ON organization_relationships (
        LEAST(source_organization_id, target_organization_id),
        GREATEST(source_organization_id, target_organization_id))
    WHERE status <> 'terminated' AND type IN ('sales_channel', 'manufacturer');
CREATE UNIQUE INDEX organization_relationships_open_partner
    ON organization_relationships (source_organization_id, target_organization_id, type)
    WHERE status <> 'terminated' AND type NOT IN ('sales_channel', 'manufacturer');
CREATE INDEX organization_relationships_source
    ON organization_relationships (source_organization_id, created_at DESC, id DESC);
CREATE INDEX organization_relationships_target
    ON organization_relationships (target_organization_id, created_at DESC, id DESC);

-- What is wrong with a parent link, or NULL when it is valid evidence of a
-- factory selling through a connected store. A cycle always contains a parent
-- that is not a factory or a child that is one, so it never passes.
CREATE FUNCTION organization_parent_link_problem(child organizations, parent organizations)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
SET search_path = pg_catalog, public, pg_temp
AS $$
    SELECT CASE
        WHEN child.id = parent.id THEN 'self_link'
        WHEN parent.type <> 'factory' THEN 'parent_is_not_a_factory'
        WHEN child.type NOT IN ('store', 'dealer') THEN 'child_is_not_a_store'
        WHEN child.status IN ('offboarding', 'terminated', 'provisioning_failed') THEN 'child_is_closed'
        WHEN parent.status IN ('offboarding', 'terminated', 'provisioning_failed') THEN 'parent_is_closed'
    END
$$;

-- A suspended workshop keeps its relationship: every use also checks that both
-- workshops are active, so it grants nothing until the workshop comes back.
INSERT INTO organization_relationships (
    source_organization_id, target_organization_id, type, status, capabilities,
    origin, valid_from, activated_at, created_at
)
SELECT parent.id, child.id, 'sales_channel', 'active',
       ARRAY['catalog:consume', 'quote:submit', 'quote:view', 'manufacturing_order:create',
             'manufacturing_order:view_status', 'manufacturing_order:review', 'commercial_status:share'],
       'parent_backfill', child.created_at, NOW(), NOW()
  FROM organizations child
  JOIN organizations parent ON parent.id = child.parent_organization_id
 WHERE organization_parent_link_problem(child, parent) IS NULL;

INSERT INTO security_audit_events (event_type, organization_id, details)
SELECT 'relationship_activated', party.organization_id, jsonb_build_object(
           'relationship_id', r.id, 'relationship_type', r.type,
           'source_organization', source.name, 'target_organization', target.name,
           'source_organization_id', r.source_organization_id,
           'target_organization_id', r.target_organization_id,
           'capabilities', to_jsonb(r.capabilities), 'terms_version', r.terms_version,
           'to_status', r.status, 'to_version', r.version, 'origin', r.origin)
  FROM organization_relationships r
  JOIN organizations source ON source.id = r.source_organization_id
  JOIN organizations target ON target.id = r.target_organization_id
 CROSS JOIN LATERAL (VALUES (r.source_organization_id), (r.target_organization_id)) AS party(organization_id);

DO $$
DECLARE
    link RECORD;
BEGIN
    FOR link IN
        SELECT child.id AS child_id, parent.id AS parent_id,
               organization_parent_link_problem(child, parent) AS problem
          FROM organizations child
          JOIN organizations parent ON parent.id = child.parent_organization_id
    LOOP
        IF link.problem IS NOT NULL THEN
            RAISE WARNING 'parent link not migrated: organization=% parent=% reason=%',
                link.child_id, link.parent_id, link.problem;
        END IF;
    END LOOP;
END
$$;

-- The rules of the lifecycle live next to the data: a statement written by hand
-- under the runtime role obeys them like the API does. It runs as definer only
-- to lock both workshops, which the runtime role cannot do.
CREATE FUNCTION guard_organization_relationship()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
    is_runtime BOOLEAN := app_session_is_runtime();
    acting UUID := app_current_organization_id();
    source organizations;
    target organizations;
BEGIN
    IF is_runtime AND (acting IS NULL OR app_current_user_id() IS NULL
        OR app_current_support_session_id() IS NOT NULL
        OR acting NOT IN (NEW.source_organization_id, NEW.target_organization_id)) THEN
        RAISE EXCEPTION 'relationship change is not authorized (#453)' USING ERRCODE = '42501';
    END IF;

    -- Always in the same order, so two commands cannot wait for each other.
    PERFORM 1 FROM organizations
      WHERE id IN (NEW.source_organization_id, NEW.target_organization_id)
      ORDER BY id FOR SHARE;
    SELECT * INTO source FROM organizations WHERE id = NEW.source_organization_id;
    SELECT * INTO target FROM organizations WHERE id = NEW.target_organization_id;

    IF TG_OP = 'INSERT' THEN
        IF (NEW.type = 'sales_channel' AND (source.type <> 'factory' OR target.type NOT IN ('store', 'dealer')))
           OR (NEW.type = 'manufacturer' AND target.type <> 'factory') THEN
            RAISE EXCEPTION 'these workshops cannot have this relationship (#453)' USING ERRCODE = '23514';
        END IF;
        IF NEW.version <> 1 OR NEW.terms_version <> 1 THEN
            RAISE EXCEPTION 'a relationship starts at version 1 (#453)' USING ERRCODE = '23514';
        END IF;
        IF is_runtime THEN
            IF acting <> NEW.source_organization_id THEN
                RAISE EXCEPTION 'only the source proposes a relationship (#453)' USING ERRCODE = '42501';
            END IF;
            NEW.created_by := app_current_user_id();
            NEW.created_at := NOW();
            NEW.updated_at := NOW();
            NEW.activated_by := NULL;
            NEW.activated_at := NULL;
            NEW.suspended_by := NULL;
            NEW.suspended_by_organization_id := NULL;
            NEW.suspended_at := NULL;
            NEW.terminated_by := NULL;
            NEW.terminated_by_organization_id := NULL;
            NEW.terminated_at := NULL;
            -- A workshop is born connected only to the factory that creates it.
            -- Afterwards the other side always has to accept.
            IF NEW.origin = 'provisioning' THEN
                IF NEW.status <> 'active' OR NEW.type <> 'sales_channel'
                   OR target.parent_organization_id IS DISTINCT FROM source.id
                   OR EXISTS (
                        SELECT 1 FROM organization_relationships earlier
                         WHERE NEW.target_organization_id IN (earlier.source_organization_id, earlier.target_organization_id)
                   ) THEN
                    RAISE EXCEPTION 'only a new connected workshop starts active (#453)' USING ERRCODE = '42501';
                END IF;
            ELSIF NEW.origin <> 'proposal' OR NEW.status NOT IN ('draft', 'invited') THEN
                RAISE EXCEPTION 'a proposal waits for the other workshop (#453)' USING ERRCODE = '42501';
            END IF;
        END IF;
    ELSE
        IF (NEW.id, NEW.source_organization_id, NEW.target_organization_id, NEW.type, NEW.capabilities,
            NEW.origin, NEW.valid_from, NEW.terms_version, NEW.created_at)
           IS DISTINCT FROM
           (OLD.id, OLD.source_organization_id, OLD.target_organization_id, OLD.type, OLD.capabilities,
            OLD.origin, OLD.valid_from, OLD.terms_version, OLD.created_at)
           OR NEW.valid_to IS DISTINCT FROM OLD.valid_to
           OR NEW.created_by IS DISTINCT FROM OLD.created_by THEN
            RAISE EXCEPTION 'what the workshops agreed does not change in place (#453)' USING ERRCODE = '42501';
        END IF;
        IF NEW.version <> OLD.version + 1 THEN
            RAISE EXCEPTION 'relationship version must advance by 1 (#453)' USING ERRCODE = '23514';
        END IF;
        IF (OLD.status, NEW.status) NOT IN (
            ('draft', 'invited'), ('draft', 'terminated'),
            ('invited', 'active'), ('invited', 'terminated'),
            ('active', 'suspended'), ('active', 'terminated'),
            ('suspended', 'active'), ('suspended', 'terminated')) THEN
            RAISE EXCEPTION 'invalid relationship transition (#453)' USING ERRCODE = '23514';
        END IF;
        IF is_runtime THEN
            IF OLD.status = 'draft' AND acting <> OLD.source_organization_id THEN
                RAISE EXCEPTION 'a draft belongs to its author (#453)' USING ERRCODE = '42501';
            END IF;
            IF OLD.status = 'invited' AND NEW.status = 'active' AND acting <> OLD.target_organization_id THEN
                RAISE EXCEPTION 'only the other workshop accepts (#453)' USING ERRCODE = '42501';
            END IF;
            IF OLD.status = 'suspended' AND NEW.status = 'active'
               AND acting IS DISTINCT FROM OLD.suspended_by_organization_id THEN
                RAISE EXCEPTION 'only the workshop that suspended reactivates (#453)' USING ERRCODE = '42501';
            END IF;
        END IF;
        NEW.updated_at := NOW();
        NEW.activated_by := OLD.activated_by;
        NEW.activated_at := OLD.activated_at;
        NEW.suspended_by := OLD.suspended_by;
        NEW.suspended_by_organization_id := OLD.suspended_by_organization_id;
        NEW.suspended_at := OLD.suspended_at;
        NEW.terminated_by := NULL;
        NEW.terminated_by_organization_id := NULL;
        NEW.terminated_at := NULL;
    END IF;

    IF NEW.status = 'active' AND (source.status <> 'active' OR target.status <> 'active') THEN
        RAISE EXCEPTION 'both workshops must be active (#453)' USING ERRCODE = '23514';
    END IF;
    IF NEW.status = 'active' AND NEW.valid_to <= NOW() THEN
        RAISE EXCEPTION 'the relationship period already ended (#453)' USING ERRCODE = '23514';
    END IF;

    IF NEW.status = 'active' THEN
        IF NEW.activated_at IS NULL THEN
            NEW.activated_by := app_current_user_id();
            NEW.activated_at := NOW();
        END IF;
        NEW.status_reason := NULL;
        NEW.suspended_by := NULL;
        NEW.suspended_by_organization_id := NULL;
        NEW.suspended_at := NULL;
    ELSIF NEW.status = 'suspended' THEN
        NEW.suspended_by := app_current_user_id();
        NEW.suspended_by_organization_id := acting;
        NEW.suspended_at := NOW();
    ELSIF NEW.status = 'terminated' THEN
        NEW.terminated_by := app_current_user_id();
        NEW.terminated_by_organization_id := acting;
        NEW.terminated_at := NOW();
    END IF;
    RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION guard_organization_relationship() FROM PUBLIC;
CREATE TRIGGER guard_organization_relationship
    BEFORE INSERT OR UPDATE ON organization_relationships
    FOR EACH ROW EXECUTE FUNCTION guard_organization_relationship();

ALTER TABLE organization_relationships ENABLE ROW LEVEL SECURITY;
ALTER TABLE organization_relationships FORCE ROW LEVEL SECURITY;

CREATE POLICY organization_relationships_read ON organization_relationships
    FOR SELECT TO granete_app
    USING (
        app_current_organization_id() = source_organization_id
        OR (app_current_organization_id() = target_organization_id AND status <> 'draft')
    );
CREATE POLICY organization_relationships_insert ON organization_relationships
    FOR INSERT TO granete_app
    WITH CHECK (
        app_current_organization_id() = source_organization_id
        AND app_can_write_organization(source_organization_id)
    );
CREATE POLICY organization_relationships_update ON organization_relationships
    FOR UPDATE TO granete_app
    USING (
        app_current_organization_id() IN (source_organization_id, target_organization_id)
        AND app_can_write_organization(app_current_organization_id())
    )
    WITH CHECK (
        app_current_organization_id() IN (source_organization_id, target_organization_id)
        AND app_can_write_organization(app_current_organization_id())
    );

REVOKE ALL ON organization_relationships FROM granete_app;
GRANT SELECT, INSERT ON organization_relationships TO granete_app;
GRANT UPDATE (status, status_reason, version) ON organization_relationships TO granete_app;

INSERT INTO rls_policy_inventory (table_name, classification, read_scope, write_scope, rationale)
VALUES ('organization_relationships', 'explicitly-shared', 'relationship-parties', 'relationship-party-lifecycle',
    'Relationship between two workshops (#453): only its two parties read it, a draft only its author; the trigger decides which party makes each transition');

-- Both workshops keep the evidence of each change. The one that acts writes its
-- own event; this writes the copy of the other one, without opening its tenant.
CREATE FUNCTION record_relationship_audit_for_counterparty(
    p_relationship_id UUID, p_event_type TEXT, p_request_id TEXT, p_details JSONB
) RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
    acting UUID := app_current_organization_id();
    counterparty UUID;
BEGIN
    SELECT CASE acting WHEN source_organization_id THEN target_organization_id ELSE source_organization_id END
      INTO counterparty
      FROM organization_relationships
     WHERE id = p_relationship_id
       AND acting IN (source_organization_id, target_organization_id)
       AND status <> 'draft';
    IF counterparty IS NULL OR app_current_user_id() IS NULL
       OR p_event_type !~ '^relationship_[a-z_]+$'
       OR p_details->>'relationship_id' IS DISTINCT FROM p_relationship_id::TEXT THEN
        RAISE EXCEPTION 'relationship audit is not authorized (#453)' USING ERRCODE = '42501';
    END IF;
    INSERT INTO security_audit_events (event_type, request_id, actor_user_id, organization_id, details)
    SELECT p_event_type, NULLIF(p_request_id, ''), app_current_user_id(), counterparty, p_details;
END
$$;
REVOKE ALL ON FUNCTION record_relationship_audit_for_counterparty(UUID, TEXT, TEXT, JSONB) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION record_relationship_audit_for_counterparty(UUID, TEXT, TEXT, JSONB) TO granete_app;

COMMENT ON COLUMN organizations.parent_organization_id IS
    'Deprecated by #453: who created a connected workshop. It authorizes nothing by itself; organization_relationships does.';
