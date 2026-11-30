-- #1584 slice 3 (ADR-0009 Amendment 2, §15.4): the designer splits a gola run
-- by hand («Cortar la gola a la izquierda / a la derecha»). The break is a
-- placement fact of the design item, like room_id: authored in SketchUp,
-- carried by the design sync and frozen with the published revision.
-- '{}' = no break (every existing row).
ALTER TABLE design_working_items
    ADD COLUMN IF NOT EXISTS grip_run_breaks TEXT[] NOT NULL DEFAULT '{}'::text[];
ALTER TABLE design_working_items
    DROP CONSTRAINT IF EXISTS design_working_items_grip_run_breaks_check;
ALTER TABLE design_working_items
    ADD CONSTRAINT design_working_items_grip_run_breaks_check
    CHECK (grip_run_breaks <@ ARRAY['left', 'right']::text[]);

ALTER TABLE design_revision_items
    ADD COLUMN IF NOT EXISTS grip_run_breaks TEXT[] NOT NULL DEFAULT '{}'::text[];
ALTER TABLE design_revision_items
    DROP CONSTRAINT IF EXISTS design_revision_items_grip_run_breaks_check;
ALTER TABLE design_revision_items
    ADD CONSTRAINT design_revision_items_grip_run_breaks_check
    CHECK (grip_run_breaks <@ ARRAY['left', 'right']::text[]);
