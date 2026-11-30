ALTER TABLE design_revision_items DROP CONSTRAINT IF EXISTS design_revision_items_grip_run_breaks_check;
ALTER TABLE design_revision_items DROP COLUMN IF EXISTS grip_run_breaks;
ALTER TABLE design_working_items DROP CONSTRAINT IF EXISTS design_working_items_grip_run_breaks_check;
ALTER TABLE design_working_items DROP COLUMN IF EXISTS grip_run_breaks;
