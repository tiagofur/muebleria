-- #456: the project another workshop manufactures is released only by that
-- workshop. What its owner released before stays, as history.
DROP POLICY production_releases_insert ON production_releases;
CREATE POLICY production_releases_insert ON production_releases
    FOR INSERT TO granete_app
    WITH CHECK (
        app_can_access_project(project_id)
        AND organization_id = app_current_organization_id()
        AND ((app_shared_child_matches_project(project_id, organization_id) AND app_manufactures_project(project_id))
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

UPDATE rls_policy_inventory SET write_scope = 'releasing-organization-immutable-approved-only',
       rationale = 'Production releases follow project organizations; the owner organization inserts them when it manufactures the project, or else the manufacturer with the order it accepted (#456), exclusively against an approved same-project DesignRevision, and rows are immutable history (#395 / I6 / §§17, 25.6)'
 WHERE table_name = 'production_releases';
