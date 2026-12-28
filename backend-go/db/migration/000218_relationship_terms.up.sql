-- #453: the terms of an active relationship change with a new terms version. A
-- workshop gives up a capability or time on its own; anything wider is a
-- proposal that rules nothing until the other workshop accepts it.

ALTER TABLE organization_relationships
    ADD COLUMN pending_capabilities TEXT[],
    ADD COLUMN pending_valid_to TIMESTAMPTZ,
    ADD COLUMN pending_by UUID REFERENCES users(id),
    ADD COLUMN pending_by_organization_id UUID REFERENCES organizations(id),
    ADD COLUMN pending_at TIMESTAMPTZ,
    ADD CONSTRAINT organization_relationship_pending_terms CHECK (
        (pending_capabilities IS NULL AND pending_valid_to IS NULL AND pending_by IS NULL
            AND pending_by_organization_id IS NULL AND pending_at IS NULL)
        OR (pending_capabilities IS NOT NULL AND pending_at IS NOT NULL
            AND pending_by_organization_id IN (source_organization_id, target_organization_id)
            AND (pending_valid_to IS NULL OR pending_valid_to > valid_from))),
    ADD CONSTRAINT organization_relationship_pending_capabilities_known
        CHECK (array_position(pending_capabilities, NULL) IS NULL AND pending_capabilities <@ CASE
            WHEN type IN ('sales_channel', 'manufacturer') THEN ARRAY[
                'catalog:consume', 'catalog:receive_updates', 'quote:submit', 'quote:view',
                'manufacturing_order:create', 'manufacturing_order:view_status',
                'manufacturing_order:review', 'commercial_status:share']
            WHEN type = 'installation_partner' THEN ARRAY[
                'installation_order:assign', 'installation_order:execute']
            ELSE ARRAY[]::TEXT[]
        END);
GRANT UPDATE (capabilities, valid_to, terms_version, pending_capabilities, pending_valid_to)
    ON organization_relationships TO granete_app;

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
    terms_changed BOOLEAN := TRUE;
    proposal_changed BOOLEAN;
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
        IF NEW.pending_capabilities IS NOT NULL THEN
            RAISE EXCEPTION 'a new relationship has no proposal over its terms (#453)' USING ERRCODE = '23514';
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
        IF (NEW.id, NEW.source_organization_id, NEW.target_organization_id, NEW.type,
            NEW.origin, NEW.valid_from, NEW.created_at)
           IS DISTINCT FROM
           (OLD.id, OLD.source_organization_id, OLD.target_organization_id, OLD.type,
            OLD.origin, OLD.valid_from, OLD.created_at)
           OR NEW.created_by IS DISTINCT FROM OLD.created_by THEN
            RAISE EXCEPTION 'the identity of a relationship does not change (#453)' USING ERRCODE = '42501';
        END IF;
        IF NEW.version <> OLD.version + 1 THEN
            RAISE EXCEPTION 'relationship version must advance by 1 (#453)' USING ERRCODE = '23514';
        END IF;
        terms_changed := (NEW.capabilities, NEW.valid_to, NEW.terms_version)
            IS DISTINCT FROM (OLD.capabilities, OLD.valid_to, OLD.terms_version);
        proposal_changed := (NEW.pending_capabilities, NEW.pending_valid_to)
            IS DISTINCT FROM (OLD.pending_capabilities, OLD.pending_valid_to);
        IF NEW.status <> OLD.status THEN
            IF terms_changed OR proposal_changed THEN
                RAISE EXCEPTION 'state and terms change separately (#453)' USING ERRCODE = '42501';
            END IF;
            IF (OLD.status, NEW.status) NOT IN (
                ('draft', 'invited'), ('draft', 'terminated'),
                ('invited', 'active'), ('invited', 'terminated'),
                ('active', 'suspended'), ('active', 'terminated'),
                ('suspended', 'active'), ('suspended', 'terminated')) THEN
                RAISE EXCEPTION 'invalid relationship transition (#453)' USING ERRCODE = '23514';
            END IF;
            IF NEW.status = 'terminated' THEN
                NEW.pending_capabilities := NULL;
                NEW.pending_valid_to := NULL;
            END IF;
        ELSIF OLD.status <> 'active' OR NOT (terms_changed OR proposal_changed) THEN
            RAISE EXCEPTION 'invalid relationship transition (#453)' USING ERRCODE = '23514';
        ELSIF terms_changed THEN
            IF NEW.terms_version <> OLD.terms_version + 1 THEN
                RAISE EXCEPTION 'terms version must advance by 1 (#453)' USING ERRCODE = '23514';
            END IF;
            -- The other workshop accepted what was proposed, or this one gives
            -- up something. Nobody gains a capability or time on their own.
            IF is_runtime AND NOT (
                (OLD.pending_by_organization_id IS NOT NULL
                    AND acting <> OLD.pending_by_organization_id
                    AND NEW.capabilities = OLD.pending_capabilities
                    AND NEW.valid_to IS NOT DISTINCT FROM OLD.pending_valid_to)
                OR (COALESCE(OLD.pending_by_organization_id, acting) = acting
                    AND NEW.capabilities <@ OLD.capabilities
                    AND (OLD.valid_to IS NULL OR (NEW.valid_to IS NOT NULL AND NEW.valid_to <= OLD.valid_to)))
            ) THEN
                RAISE EXCEPTION 'wider terms wait for the other workshop (#453)' USING ERRCODE = '42501';
            END IF;
            NEW.pending_capabilities := NULL;
            NEW.pending_valid_to := NULL;
        ELSIF is_runtime AND NEW.pending_capabilities IS NOT NULL
              AND COALESCE(OLD.pending_by_organization_id, acting) <> acting THEN
            RAISE EXCEPTION 'the other proposal is answered first (#453)' USING ERRCODE = '42501';
        END IF;
        IF NEW.pending_capabilities IS NULL THEN
            NEW.pending_valid_to := NULL;
            NEW.pending_by := NULL;
            NEW.pending_by_organization_id := NULL;
            NEW.pending_at := NULL;
        ELSIF proposal_changed AND is_runtime THEN
            NEW.pending_by := app_current_user_id();
            NEW.pending_by_organization_id := acting;
            NEW.pending_at := NOW();
        ELSIF is_runtime THEN
            NEW.pending_by := OLD.pending_by;
            NEW.pending_by_organization_id := OLD.pending_by_organization_id;
            NEW.pending_at := OLD.pending_at;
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
    -- An ended period can still be extended, or its proposal answered.
    IF NEW.status = 'active' AND NEW.valid_to <= NOW()
       AND (terms_changed OR OLD.status <> 'active') THEN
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

-- Closing a factory waits for the stores it created and still sells through.
-- The relationship says which ones, not organizations.parent_organization_id.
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
    SELECT child.id
      FROM organization_relationships r
      JOIN organizations child ON child.id = r.target_organization_id AND child.status <> 'terminated'
     WHERE r.source_organization_id = p_parent_id
       AND r.type = 'sales_channel' AND r.origin <> 'proposal' AND r.status <> 'terminated'
     ORDER BY child.id
       FOR UPDATE OF child;
END
$$;
