-- The earlier rules cannot express terms that changed or wait for an answer.
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM organization_relationships WHERE terms_version > 1 OR pending_capabilities IS NOT NULL) THEN
        RAISE EXCEPTION 'cannot roll back 000218: relationships have changed terms (#453)';
    END IF;
END
$$;
CREATE OR REPLACE FUNCTION command_lock_child_organizations(p_parent_id UUID)
RETURNS SETOF UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
    IF app_session_is_runtime() AND NOT (
        app_current_user_is_platform_admin()
        AND app_current_organization_id() IS NULL
        AND app_has_organization_access(p_parent_id)
    ) THEN
        RAISE EXCEPTION 'child organization lock is not authorized' USING ERRCODE='42501';
    END IF;
    RETURN QUERY
    SELECT id FROM organizations
     WHERE parent_organization_id=p_parent_id AND status <> 'terminated'
     ORDER BY id
     FOR UPDATE;
END
$$;
CREATE OR REPLACE FUNCTION guard_organization_relationship()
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
REVOKE UPDATE (capabilities, valid_to, terms_version, pending_capabilities, pending_valid_to)
    ON organization_relationships FROM granete_app;
ALTER TABLE organization_relationships
    DROP CONSTRAINT organization_relationship_pending_capabilities_known,
    DROP CONSTRAINT organization_relationship_pending_terms,
    DROP COLUMN pending_capabilities,
    DROP COLUMN pending_valid_to,
    DROP COLUMN pending_by,
    DROP COLUMN pending_by_organization_id,
    DROP COLUMN pending_at;
