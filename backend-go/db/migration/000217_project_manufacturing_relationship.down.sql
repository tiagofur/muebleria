-- Which relationship covered a project cannot be rebuilt afterwards.
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM projects WHERE manufacturing_relationship_id IS NOT NULL) THEN
        RAISE EXCEPTION 'cannot roll back 000217: projects already record their relationship (#453)';
    END IF;
END
$$;
DROP TRIGGER guard_project_manufacturer ON projects;
DROP FUNCTION guard_project_manufacturer();
ALTER TABLE projects DROP COLUMN manufacturing_relationship_id;
