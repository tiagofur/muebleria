-- Back to #395: only the owner of the project releases it. What a factory
-- already released stays, as history.
DROP POLICY production_releases_insert ON production_releases;
CREATE POLICY production_releases_insert ON production_releases
    FOR INSERT TO granete_app
    WITH CHECK (
        app_can_access_project(project_id)
        AND organization_id = app_current_organization_id()
        AND app_shared_child_matches_project(project_id, organization_id)
        AND status = 'active'
        AND EXISTS (
            SELECT 1 FROM design_revisions dr
            WHERE dr.id = design_revision_id
              AND dr.project_id = production_releases.project_id
              AND dr.status = 'approved'
        )
    );

DROP POLICY release_manufacturing_snapshots_insert ON production_release_manufacturing_snapshots;
CREATE POLICY release_manufacturing_snapshots_insert ON production_release_manufacturing_snapshots
    FOR INSERT TO granete_app
    WITH CHECK (
        organization_id = app_current_organization_id()
        AND app_can_access_project(project_id)
        AND app_shared_child_matches_project(project_id, organization_id)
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
        AND app_shared_child_matches_project(project_id, organization_id)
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
        AND app_shared_child_matches_project(project_id, organization_id)
        AND EXISTS (
            SELECT 1 FROM production_releases pr
            WHERE pr.id = release_id
              AND pr.project_id = production_release_work_decisions.project_id
              AND pr.organization_id = production_release_work_decisions.organization_id
        )
    );

UPDATE rls_policy_inventory SET write_scope = 'owner-organization-immutable-approved-only',
       rationale = 'Production releases follow project organizations; only the owner organization inserts them, exclusively against an approved same-project DesignRevision, and rows are immutable history (#395 / I6 / §§17, 25.6)'
 WHERE table_name = 'production_releases';
DROP FUNCTION manufacturing_order_allows_release(UUID, UUID);
DROP FUNCTION lock_manufacturing_order_release(UUID);
