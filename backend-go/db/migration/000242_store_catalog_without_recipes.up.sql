-- #454: a store that a factory creates sees the furniture of the factory in
-- 3D, not its recipe. The copy keeps the recipe, because the server prices,
-- draws and publishes with it; the mark says that no reading delivers it.
-- Stores created before keep reading their copy.
ALTER TABLE workshop_settings ADD COLUMN catalog_recipes_withheld BOOLEAN NOT NULL DEFAULT FALSE;

-- No request of the store takes the mark away.
CREATE FUNCTION guard_catalog_recipes_withheld()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        IF app_session_is_runtime() THEN
            RAISE EXCEPTION 'the settings of a store without recipes stay (#454)' USING ERRCODE = '42501';
        END IF;
        RETURN OLD;
    END IF;
    IF NOT NEW.catalog_recipes_withheld OR NEW.organization_id IS DISTINCT FROM OLD.organization_id THEN
        RAISE EXCEPTION 'the recipes of this store belong to its factory (#454)' USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION guard_catalog_recipes_withheld() FROM PUBLIC;

CREATE TRIGGER guard_catalog_recipes_withheld
BEFORE UPDATE OR DELETE ON workshop_settings
FOR EACH ROW WHEN (OLD.catalog_recipes_withheld) EXECUTE FUNCTION guard_catalog_recipes_withheld();
