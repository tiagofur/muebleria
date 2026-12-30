-- #455 / #454: a store that a factory creates gets its catalog without what
-- it costs the factory. The mark says that the zeros of that copy are not
-- costs: without them only the retail prices of the store can price a project.
-- Stores created before keep their copy as it is.
ALTER TABLE workshop_settings ADD COLUMN catalog_costs_withheld BOOLEAN NOT NULL DEFAULT FALSE;

-- The costs are gone, so the mark has no way back.
CREATE FUNCTION guard_catalog_costs_withheld()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        IF app_session_is_runtime() THEN
            RAISE EXCEPTION 'the settings of a store without costs stay (#455)' USING ERRCODE = '42501';
        END IF;
        RETURN OLD;
    END IF;
    IF NOT NEW.catalog_costs_withheld OR NEW.organization_id IS DISTINCT FROM OLD.organization_id THEN
        RAISE EXCEPTION 'the copied catalog of this store has no costs (#455)' USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION guard_catalog_costs_withheld() FROM PUBLIC;

CREATE TRIGGER guard_catalog_costs_withheld
BEFORE UPDATE OR DELETE ON workshop_settings
FOR EACH ROW WHEN (OLD.catalog_costs_withheld) EXECUTE FUNCTION guard_catalog_costs_withheld();
