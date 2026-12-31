DROP TRIGGER IF EXISTS guard_catalog_recipes_withheld ON workshop_settings;
DROP FUNCTION IF EXISTS guard_catalog_recipes_withheld();
ALTER TABLE workshop_settings DROP COLUMN IF EXISTS catalog_recipes_withheld;
