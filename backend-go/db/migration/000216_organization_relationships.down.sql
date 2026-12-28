-- Only what the backfill wrote can be rebuilt from parent_organization_id.
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM organization_relationships WHERE origin <> 'parent_backfill' OR version > 1) THEN
        RAISE EXCEPTION 'cannot roll back 000216: relationships have facts of their own (#453)';
    END IF;
END
$$;
COMMENT ON COLUMN organizations.parent_organization_id IS NULL;
DROP FUNCTION record_relationship_audit_for_counterparty(UUID, TEXT, TEXT, JSONB);
DROP TABLE organization_relationships;
DROP FUNCTION guard_organization_relationship();
DROP FUNCTION organization_parent_link_problem(organizations, organizations);
DELETE FROM rls_policy_inventory WHERE table_name = 'organization_relationships';
