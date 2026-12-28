-- #453: the relationship under which a workshop asked another one to
-- manufacture a project. NULL when the workshop manufactures its own, and in
-- the shared projects created before relationships existed.

ALTER TABLE projects
    ADD COLUMN manufacturing_relationship_id UUID REFERENCES organization_relationships(id);
CREATE INDEX projects_manufacturing_relationship
    ON projects (manufacturing_relationship_id)
    WHERE manufacturing_relationship_id IS NOT NULL;

-- The application authorizes first and explains why not. This repeats the rule
-- next to the data and waits for a suspension in progress, so a project never
-- enters a relationship that has just been cut. Definer only to lock.
CREATE FUNCTION guard_project_manufacturer()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
    IF NOT app_session_is_runtime() THEN
        RETURN NEW;
    END IF;
    IF TG_OP = 'UPDATE' THEN
        IF NEW.manufacturing_relationship_id IS DISTINCT FROM OLD.manufacturing_relationship_id THEN
            RAISE EXCEPTION 'the relationship of a project does not change (#453)' USING ERRCODE = '42501';
        END IF;
        RETURN NEW;
    END IF;
    IF NEW.manufacturing_organization_id IS NULL OR NEW.manufacturing_organization_id = NEW.organization_id THEN
        IF NEW.manufacturing_relationship_id IS NOT NULL THEN
            RAISE EXCEPTION 'a workshop needs no relationship with itself (#453)' USING ERRCODE = '42501';
        END IF;
        RETURN NEW;
    END IF;
    PERFORM 1
       FROM organization_relationships r
       JOIN organizations factory ON factory.id = NEW.manufacturing_organization_id AND factory.status = 'active'
      WHERE r.id = NEW.manufacturing_relationship_id
        AND r.status = 'active'
        AND r.valid_from <= NOW() AND (r.valid_to IS NULL OR r.valid_to > NOW())
        AND 'manufacturing_order:create' = ANY (r.capabilities)
        AND ((r.type = 'sales_channel' AND r.source_organization_id = NEW.manufacturing_organization_id
                AND r.target_organization_id = NEW.organization_id)
          OR (r.type = 'manufacturer' AND r.target_organization_id = NEW.manufacturing_organization_id
                AND r.source_organization_id = NEW.organization_id))
        FOR SHARE OF r;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'this workshop cannot manufacture the project (#453)'
            USING ERRCODE = '42501', CONSTRAINT = 'project_manufacturer_authorized';
    END IF;
    RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION guard_project_manufacturer() FROM PUBLIC;
CREATE TRIGGER guard_project_manufacturer
    BEFORE INSERT OR UPDATE OF manufacturing_relationship_id ON projects
    FOR EACH ROW EXECUTE FUNCTION guard_project_manufacturer();
