-- #1784 (ADR-0009 amendment 3): lower and upper grip are chosen separately.
-- A style belongs to one zone: lower (inferior, alto) or upper (superior).
-- Existing styles become lower ones; their handle/overhang wall recipes
-- originate upper styles and their wall golas are retired. The original
-- recipes stay in migration_report, which the down migration restores.
-- Project and furniture frozen copies are NOT rewritten (A7).

ALTER TABLE grip_styles
    ADD COLUMN IF NOT EXISTS zone TEXT NOT NULL DEFAULT 'lower'
        CHECK (zone IN ('lower', 'upper'));

ALTER TABLE grip_styles DROP CONSTRAINT IF EXISTS grip_styles_by_furniture_type_check;
ALTER TABLE grip_styles DROP CONSTRAINT IF EXISTS grip_styles_org_name_unique;
DROP INDEX IF EXISTS grip_styles_one_default_per_org;
ALTER TABLE grip_styles
    ADD CONSTRAINT grip_styles_org_zone_name_unique UNIQUE (organization_id, zone, name);

ALTER TABLE projects
    ADD COLUMN IF NOT EXISTS upper_grip_style_id UUID REFERENCES grip_styles(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_projects_upper_grip_style ON projects(upper_grip_style_id);

DO $$
DECLARE
    org RECORD;
    style RECORD;
    recipe JSONB;
    base_name TEXT;
    new_name TEXT;
    default_id UUID;
    suffix INTEGER;
BEGIN
    FOR org IN SELECT id FROM organizations LOOP
        -- The workshop's own default goes first, so its wall recipe wins.
        FOR style IN
            SELECT * FROM grip_styles
             WHERE organization_id = org.id AND zone = 'lower' AND by_furniture_type ? 'superior'
             ORDER BY is_default DESC, created_at, id
        LOOP
            recipe := style.by_furniture_type -> 'superior';
            IF recipe ->> 'mode' IN ('handle', 'bottom_overhang') THEN
                IF NOT EXISTS (SELECT 1 FROM grip_styles
                                WHERE organization_id = org.id AND zone = 'upper'
                                  AND by_furniture_type -> 'superior' = recipe) THEN
                    base_name := CASE WHEN recipe ->> 'mode' = 'handle' THEN 'Jaladera' ELSE 'Puerta rebasada' END;
                    new_name := base_name;
                    suffix := 1;
                    WHILE EXISTS (SELECT 1 FROM grip_styles
                                   WHERE organization_id = org.id AND zone = 'upper' AND name = new_name) LOOP
                        suffix := suffix + 1;
                        new_name := base_name || ' ' || suffix;
                    END LOOP;
                    INSERT INTO grip_styles (organization_id, name, zone, offered, is_default, by_furniture_type, migration_report)
                    VALUES (org.id, new_name, 'upper', style.offered, FALSE,
                            jsonb_build_object('superior', recipe),
                            jsonb_build_object('migration', '000198', 'issue', 1784, 'fromStyleId', style.id));
                ELSIF style.offered THEN
                    UPDATE grip_styles SET offered = TRUE
                     WHERE organization_id = org.id AND zone = 'upper'
                       AND by_furniture_type -> 'superior' = recipe;
                END IF;
            END IF;
        END LOOP;

        -- Every organization offers both upper choices. A hidden plain
        -- handle has no numbers to revive, so it is offered again.
        UPDATE grip_styles SET offered = TRUE
         WHERE id = (SELECT id FROM grip_styles
                      WHERE organization_id = org.id AND zone = 'upper'
                        AND by_furniture_type #>> '{superior,mode}' = 'handle'
                      ORDER BY offered DESC, created_at, name, id LIMIT 1);
        IF NOT EXISTS (SELECT 1 FROM grip_styles
                        WHERE organization_id = org.id AND zone = 'upper'
                          AND by_furniture_type #>> '{superior,mode}' = 'handle') THEN
            INSERT INTO grip_styles (organization_id, name, zone, offered, is_default, by_furniture_type, migration_report)
            VALUES (org.id, 'Jaladera', 'upper', TRUE, FALSE, '{"superior":{"mode":"handle"}}'::jsonb,
                    '{"migration":"000198","issue":1784}'::jsonb);
        END IF;
        -- An overhang the workshop had hidden stays hidden: only an offered
        -- one counts, otherwise the 20 mm one is offered.
        IF NOT EXISTS (SELECT 1 FROM grip_styles
                        WHERE organization_id = org.id AND zone = 'upper' AND offered
                          AND by_furniture_type #>> '{superior,mode}' = 'bottom_overhang') THEN
            UPDATE grip_styles SET offered = TRUE
             WHERE organization_id = org.id AND zone = 'upper'
               AND by_furniture_type = '{"superior":{"mode":"bottom_overhang","overhangMm":20}}'::jsonb;
            IF NOT FOUND THEN
                new_name := 'Puerta rebasada';
                suffix := 1;
                WHILE EXISTS (SELECT 1 FROM grip_styles
                               WHERE organization_id = org.id AND zone = 'upper' AND name = new_name) LOOP
                    suffix := suffix + 1;
                    new_name := 'Puerta rebasada ' || suffix;
                END LOOP;
                INSERT INTO grip_styles (organization_id, name, zone, offered, is_default, by_furniture_type, migration_report)
                VALUES (org.id, new_name, 'upper', TRUE, FALSE,
                        '{"superior":{"mode":"bottom_overhang","overhangMm":20}}'::jsonb,
                        '{"migration":"000198","issue":1784}'::jsonb);
            END IF;
        END IF;

        -- Upper default: the offered overhang style (the workshop's number
        -- when it offered one, 20 mm otherwise).
        SELECT id INTO default_id FROM grip_styles
         WHERE organization_id = org.id AND zone = 'upper' AND offered
           AND by_furniture_type #>> '{superior,mode}' = 'bottom_overhang'
         ORDER BY created_at, name, id
         LIMIT 1;
        UPDATE grip_styles SET is_default = TRUE WHERE id = default_id;
    END LOOP;
END $$;

UPDATE grip_styles
   SET migration_report = COALESCE(migration_report, '{}'::jsonb)
           || jsonb_build_object('zones000198', jsonb_build_object('byFurnitureType', by_furniture_type, 'offered', offered)),
       -- «Rebase (migrado)» only carried a wall overhang: it has nothing
       -- left to offer below.
       offered = offered AND NOT (name = 'Rebase (migrado)' AND NOT is_default
                                  AND by_furniture_type #>> '{inferior,mode}' = 'handle'
                                  AND by_furniture_type #>> '{alto,mode}' = 'handle'),
       by_furniture_type = by_furniture_type - 'superior',
       version = version + 1,
       updated_at = NOW()
 WHERE zone = 'lower' AND by_furniture_type ? 'superior';

ALTER TABLE grip_styles
    ADD CONSTRAINT grip_styles_by_furniture_type_check CHECK (
        jsonb_typeof(by_furniture_type) = 'object'
        AND CASE zone
                WHEN 'lower' THEN by_furniture_type ?& ARRAY['inferior', 'alto']
                                  AND NOT by_furniture_type ? 'superior'
                ELSE by_furniture_type ? 'superior'
                     AND NOT by_furniture_type ?| ARRAY['inferior', 'alto']
            END);

CREATE UNIQUE INDEX IF NOT EXISTS grip_styles_one_default_per_org_zone
    ON grip_styles(organization_id, zone) WHERE is_default;

-- New organizations: «Jaladera» below, «Puerta rebasada» (default) or
-- «Jaladera» above.
CREATE OR REPLACE FUNCTION initialize_organization_grip_styles()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
    INSERT INTO grip_styles (organization_id, name, zone, offered, is_default, by_furniture_type)
    VALUES
        (NEW.id, 'Jaladera', 'lower', TRUE, TRUE,
         '{"inferior":{"mode":"handle"},"alto":{"mode":"handle"}}'::jsonb),
        (NEW.id, 'Puerta rebasada', 'upper', TRUE, TRUE,
         '{"superior":{"mode":"bottom_overhang","overhangMm":20}}'::jsonb),
        (NEW.id, 'Jaladera', 'upper', TRUE, FALSE,
         '{"superior":{"mode":"handle"}}'::jsonb)
    ON CONFLICT (organization_id, zone, name) DO NOTHING;
    RETURN NULL;
END $$;
