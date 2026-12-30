DROP TRIGGER IF EXISTS guard_catalog_costs_withheld ON workshop_settings;
DROP FUNCTION IF EXISTS guard_catalog_costs_withheld();
ALTER TABLE workshop_settings DROP COLUMN IF EXISTS catalog_costs_withheld;
