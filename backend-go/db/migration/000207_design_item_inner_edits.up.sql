-- #1863 (delivery 1): what the designer edited INSIDE one furniture (movable
-- internals and manual hardware), and nothing else. Authored in SketchUp,
-- kept by the working copy and frozen with the published revision. A null
-- coordinate follows the definition; '{}' = no edits (every existing row).
--
-- Columns only: ownership, RLS policies and grants are inherited from both
-- tables. The full shape is validated by the domain; the CHECK keeps a direct
-- SQL writer from storing anything that is not this envelope.
ALTER TABLE design_working_items
    ADD COLUMN IF NOT EXISTS inner_edits JSONB NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE design_working_items
    DROP CONSTRAINT IF EXISTS design_working_items_inner_edits_check;
ALTER TABLE design_working_items
    ADD CONSTRAINT design_working_items_inner_edits_check
    CHECK (CASE WHEN jsonb_typeof(inner_edits) = 'object'
                THEN inner_edits - 'components' - 'hardware' = '{}'::jsonb
                     AND jsonb_typeof(COALESCE(inner_edits -> 'components', '{}'::jsonb)) = 'object'
                     AND jsonb_typeof(COALESCE(inner_edits -> 'hardware', '{}'::jsonb)) = 'object'
                ELSE FALSE END);

ALTER TABLE design_revision_items
    ADD COLUMN IF NOT EXISTS inner_edits JSONB NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE design_revision_items
    DROP CONSTRAINT IF EXISTS design_revision_items_inner_edits_check;
ALTER TABLE design_revision_items
    ADD CONSTRAINT design_revision_items_inner_edits_check
    CHECK (CASE WHEN jsonb_typeof(inner_edits) = 'object'
                THEN inner_edits - 'components' - 'hardware' = '{}'::jsonb
                     AND jsonb_typeof(COALESCE(inner_edits -> 'components', '{}'::jsonb)) = 'object'
                     AND jsonb_typeof(COALESCE(inner_edits -> 'hardware', '{}'::jsonb)) = 'object'
                ELSE FALSE END);
