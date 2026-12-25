ALTER TABLE design_revision_items DROP CONSTRAINT IF EXISTS design_revision_items_inner_edits_check;
ALTER TABLE design_revision_items DROP COLUMN IF EXISTS inner_edits;
ALTER TABLE design_working_items DROP CONSTRAINT IF EXISTS design_working_items_inner_edits_check;
ALTER TABLE design_working_items DROP COLUMN IF EXISTS inner_edits;
