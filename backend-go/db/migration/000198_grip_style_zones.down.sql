-- #1784 down: lower styles recover their original three recipes, upper
-- styles disappear (their ids only live in projects.upper_grip_style_id and
-- in self-sufficient frozen copies).
ALTER TABLE grip_styles DROP CONSTRAINT IF EXISTS grip_styles_by_furniture_type_check;
ALTER TABLE grip_styles DROP CONSTRAINT IF EXISTS grip_styles_org_zone_name_unique;
DROP INDEX IF EXISTS grip_styles_one_default_per_org_zone;

DROP INDEX IF EXISTS idx_projects_upper_grip_style;
ALTER TABLE projects DROP COLUMN IF EXISTS upper_grip_style_id;

DELETE FROM grip_styles WHERE zone = 'upper';

UPDATE grip_styles
   SET by_furniture_type = COALESCE(
           migration_report #> '{zones000198,byFurnitureType}',
           by_furniture_type || jsonb_build_object('superior', by_furniture_type -> 'inferior')),
       -- A style made default after the upgrade must stay offered.
       offered = is_default OR COALESCE((migration_report #>> '{zones000198,offered}')::boolean, offered),
       migration_report = NULLIF(migration_report - 'zones000198', '{}'::jsonb);

ALTER TABLE grip_styles DROP COLUMN IF EXISTS zone;

ALTER TABLE grip_styles
    ADD CONSTRAINT grip_styles_by_furniture_type_check CHECK (
        jsonb_typeof(by_furniture_type) = 'object'
        AND by_furniture_type ?& ARRAY['inferior', 'superior', 'alto']);
ALTER TABLE grip_styles
    ADD CONSTRAINT grip_styles_org_name_unique UNIQUE (organization_id, name);
CREATE UNIQUE INDEX IF NOT EXISTS grip_styles_one_default_per_org
    ON grip_styles(organization_id) WHERE is_default;

CREATE OR REPLACE FUNCTION initialize_organization_grip_styles()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
    INSERT INTO grip_styles (organization_id, name, offered, is_default, by_furniture_type)
    VALUES (NEW.id, 'Jaladera', TRUE, TRUE,
            '{"inferior":{"mode":"handle"},"superior":{"mode":"handle"},"alto":{"mode":"handle"}}'::jsonb)
    ON CONFLICT (organization_id, name) DO NOTHING;
    RETURN NULL;
END $$;
