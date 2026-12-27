-- #741: durable suspend/resume/cancel decisions over the WORK of one exact
-- ProductionRelease. Absent rows = the work is active (version 1). Each
-- decision is one immutable row whose version follows the previous one, so
-- the last row is the current state and the table is its own history.
-- Suspending work is not a commercial cancellation (projects.commercial_status)
-- and cancelling work never revokes the release: production_releases keeps its
-- single 'active' status and stays readable.

CREATE TABLE production_release_work_decisions (
    release_id UUID NOT NULL REFERENCES production_releases(id),
    -- Version of the work state AFTER this decision; 1 is the undecided state.
    version INT NOT NULL CHECK (version >= 2),
    project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    organization_id UUID NOT NULL REFERENCES organizations(id),
    action TEXT NOT NULL CHECK (action IN ('suspend', 'resume', 'cancel')),
    reason TEXT NOT NULL DEFAULT '' CHECK (char_length(reason) <= 500),
    -- Commitments that were still open when the work was cancelled.
    commitments JSONB NOT NULL DEFAULT '[]'::jsonb,
    decided_by UUID NOT NULL REFERENCES users(id),
    decided_by_name TEXT NOT NULL DEFAULT '',
    decided_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (release_id, version),
    CONSTRAINT release_work_stop_needs_reason
        CHECK (action = 'resume' OR btrim(reason) <> '')
);
CREATE INDEX idx_release_work_decisions_org_project
    ON production_release_work_decisions(organization_id, project_id);

ALTER TABLE production_release_work_decisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE production_release_work_decisions FORCE ROW LEVEL SECURITY;

-- Every organization that works on the project must see that its work is
-- stopped; otherwise a shared workshop would read "active" and carry on.
CREATE POLICY release_work_decisions_read ON production_release_work_decisions
    FOR SELECT TO granete_app
    USING (app_can_access_project(project_id));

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

CREATE FUNCTION protect_release_work_decisions()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE
    previous_action TEXT;
    previous_version INT;
BEGIN
    IF TG_OP <> 'INSERT' THEN
        RAISE EXCEPTION 'release work decisions are durable history (#741)';
    END IF;
    SELECT action, version INTO previous_action, previous_version
      FROM production_release_work_decisions
     WHERE release_id = NEW.release_id
     ORDER BY version DESC
     LIMIT 1;
    IF NEW.version <> COALESCE(previous_version, 1) + 1 THEN
        RAISE EXCEPTION 'release work version must advance by 1 (#741)';
    END IF;
    IF previous_action = 'cancel' THEN
        RAISE EXCEPTION 'release work cancellation is final (#741)';
    END IF;
    IF (NEW.action = 'resume') <> (COALESCE(previous_action, 'resume') = 'suspend')
       AND NEW.action <> 'cancel' THEN
        RAISE EXCEPTION 'invalid release work transition (#741)';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER protect_release_work_decisions_trigger
    BEFORE INSERT OR UPDATE OR DELETE ON production_release_work_decisions
    FOR EACH ROW EXECUTE FUNCTION protect_release_work_decisions();

INSERT INTO rls_policy_inventory (table_name, classification, read_scope, write_scope, rationale)
VALUES ('production_release_work_decisions', 'explicitly-shared', 'project-organizations',
    'owner-organization-append-only', 'Suspend/resume/cancel decisions over the work of an exact release (#741); every project participant reads the stop, only the owner organization appends');

GRANT SELECT, INSERT ON production_release_work_decisions TO granete_app;
REVOKE UPDATE, DELETE, TRUNCATE ON production_release_work_decisions FROM granete_app;
