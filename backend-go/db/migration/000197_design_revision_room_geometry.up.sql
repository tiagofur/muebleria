-- #1669 PS-6 (ADR-0011): the room geometry SketchUp publishes travels in a
-- separate channel of the publish request (never inside the manifest) and is
-- frozen with the DesignRevision. Presentation/site data only: never an input
-- of BOM, pricing, machining or the manufacturing fingerprint. NULL = the
-- revision was published without walls (every existing row).
ALTER TABLE design_publish_sessions
    ADD COLUMN IF NOT EXISTS room_geometry JSONB NULL;
ALTER TABLE design_publish_sessions
    DROP CONSTRAINT IF EXISTS design_publish_sessions_room_geometry_object;
ALTER TABLE design_publish_sessions
    ADD CONSTRAINT design_publish_sessions_room_geometry_object
    CHECK (room_geometry IS NULL OR jsonb_typeof(room_geometry) = 'object');

ALTER TABLE design_revisions
    ADD COLUMN IF NOT EXISTS room_geometry JSONB NULL;
ALTER TABLE design_revisions
    DROP CONSTRAINT IF EXISTS design_revisions_room_geometry_object;
ALTER TABLE design_revisions
    ADD CONSTRAINT design_revisions_room_geometry_object
    CHECK (room_geometry IS NULL OR jsonb_typeof(room_geometry) = 'object');

-- The published revision's geometry is part of its immutable snapshot: no
-- update (the approval transition included) may change it.
CREATE OR REPLACE FUNCTION protect_design_revision_immutability()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        IF current_setting('app.allow_project_cascade_delete', true) IS DISTINCT FROM 'on' THEN
            RAISE EXCEPTION 'design_revisions cannot be deleted once published';
        END IF;
        RETURN OLD;
    END IF;
    IF NEW.id <> OLD.id OR NEW.project_id <> OLD.project_id OR NEW.organization_id <> OLD.organization_id
       OR NEW.design_id <> OLD.design_id OR NEW.revision_number <> OLD.revision_number
       OR NEW.parent_revision_id IS DISTINCT FROM OLD.parent_revision_id OR NEW.source_type <> OLD.source_type
       OR NEW.created_by IS DISTINCT FROM OLD.created_by OR NEW.created_at <> OLD.created_at
       OR NEW.created_by_display_name IS DISTINCT FROM OLD.created_by_display_name
       OR NEW.authoring_defaults_snapshot IS DISTINCT FROM OLD.authoring_defaults_snapshot
       OR NEW.effective_library_release_id IS DISTINCT FROM OLD.effective_library_release_id
       OR NEW.room_geometry IS DISTINCT FROM OLD.room_geometry THEN
        RAISE EXCEPTION 'design_revision snapshot fields are immutable';
    END IF;
    IF NOT (
        OLD.status = 'published' AND NEW.status = 'approved'
        AND OLD.approved_by IS NULL AND OLD.approved_at IS NULL
        AND OLD.approved_by_display_name IS NULL
        AND NEW.approved_by IS NOT NULL AND NEW.approved_at IS NOT NULL
        AND NEW.approved_by_display_name IS NOT NULL
    ) THEN
        RAISE EXCEPTION 'design_revisions is immutable except the published→approved approval transition';
    END IF;
    RETURN NEW;
END;
$$;
