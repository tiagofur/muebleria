-- #456: the factory releases to production the project of a store, only with
-- the order it accepted and for the exact quote of that order. The release and
-- its private manufacturing facts belong to the factory.

-- The live order of a project for who manufactures it, held until the end of
-- the transaction. Definer because no workshop writes, nor locks, an order.
CREATE FUNCTION lock_manufacturing_order_release(p_project_id UUID)
RETURNS TABLE (id UUID, status TEXT, submission_number INT, quote_revision_id UUID)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
    RETURN QUERY
        SELECT o.id, o.status::text, o.submission_number::int, s.quote_revision_id
          FROM public.manufacturing_orders o
          JOIN public.manufacturing_order_submissions s ON s.order_id = o.id AND s.number = o.submission_number
         WHERE o.project_id = p_project_id AND o.manufacturing_organization_id = public.app_current_organization_id()
           AND o.status NOT IN ('rejected', 'cancelled')
           FOR SHARE OF o;
END
$$;
REVOKE ALL ON FUNCTION lock_manufacturing_order_release(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION lock_manufacturing_order_release(UUID) TO granete_app;

-- Whether the acting factory accepted this exact quote. Same states as Go
-- ManufacturingOrderStatus.AllowsRelease.
CREATE FUNCTION manufacturing_order_allows_release(p_project_id UUID, p_quote_revision_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
    SELECT EXISTS (
        SELECT 1 FROM public.manufacturing_orders o
          JOIN public.manufacturing_order_submissions s ON s.order_id = o.id AND s.number = o.submission_number
         WHERE o.project_id = p_project_id AND s.quote_revision_id = p_quote_revision_id
           AND o.manufacturing_organization_id = public.app_current_organization_id()
           AND o.status IN ('accepted', 'scheduled', 'in_production')
    )
$$;
REVOKE ALL ON FUNCTION manufacturing_order_allows_release(UUID, UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION manufacturing_order_allows_release(UUID, UUID) TO granete_app;

DROP POLICY production_releases_insert ON production_releases;
CREATE POLICY production_releases_insert ON production_releases
    FOR INSERT TO granete_app
    WITH CHECK (
        app_can_access_project(project_id)
        AND organization_id = app_current_organization_id()
        AND (app_shared_child_matches_project(project_id, organization_id)
             OR (app_can_write_organization(organization_id) AND app_manufactures_project(project_id)
                 AND manufacturing_order_allows_release(project_id, quote_revision_id)))
        AND status = 'active'
        AND EXISTS (
            SELECT 1 FROM design_revisions dr
            WHERE dr.id = design_revision_id
              AND dr.project_id = production_releases.project_id
              AND dr.status = 'approved'
        )
    );

-- What follows a release belongs to whoever released it.
DROP POLICY release_manufacturing_snapshots_insert ON production_release_manufacturing_snapshots;
CREATE POLICY release_manufacturing_snapshots_insert ON production_release_manufacturing_snapshots
    FOR INSERT TO granete_app
    WITH CHECK (
        organization_id = app_current_organization_id()
        AND app_can_access_project(project_id)
        AND (app_shared_child_matches_project(project_id, organization_id) OR app_manufactures_project(project_id))
        AND EXISTS (
            SELECT 1 FROM production_releases pr
            WHERE pr.id = release_id
              AND pr.project_id = production_release_manufacturing_snapshots.project_id
              AND pr.organization_id = production_release_manufacturing_snapshots.organization_id
        )
    );

DROP POLICY release_engineering_insert ON production_release_engineering;
CREATE POLICY release_engineering_insert ON production_release_engineering
    FOR INSERT TO granete_app
    WITH CHECK (
        organization_id = app_current_organization_id()
        AND app_can_access_project(project_id)
        AND (app_shared_child_matches_project(project_id, organization_id) OR app_manufactures_project(project_id))
        AND EXISTS (
            SELECT 1 FROM production_releases pr
            WHERE pr.id = release_id
              AND pr.project_id = production_release_engineering.project_id
              AND pr.organization_id = production_release_engineering.organization_id
        )
    );

DROP POLICY release_work_decisions_insert ON production_release_work_decisions;
CREATE POLICY release_work_decisions_insert ON production_release_work_decisions
    FOR INSERT TO granete_app
    WITH CHECK (
        organization_id = app_current_organization_id()
        AND app_can_access_project(project_id)
        AND (app_shared_child_matches_project(project_id, organization_id) OR app_manufactures_project(project_id))
        AND EXISTS (
            SELECT 1 FROM production_releases pr
            WHERE pr.id = release_id
              AND pr.project_id = production_release_work_decisions.project_id
              AND pr.organization_id = production_release_work_decisions.organization_id
        )
    );

UPDATE rls_policy_inventory SET write_scope = 'releasing-organization-immutable-approved-only',
       rationale = 'Production releases follow project organizations; the owner organization inserts them, or the manufacturer with the order it accepted (#456), exclusively against an approved same-project DesignRevision, and rows are immutable history (#395 / I6 / §§17, 25.6)'
 WHERE table_name = 'production_releases';
