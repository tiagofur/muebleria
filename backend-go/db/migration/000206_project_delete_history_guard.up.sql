-- #1834 M16: a project is deleted only when it has no history, and only by
-- the organization that owns it. History is an accepted quote, a production
-- release, shop-floor execution (floor events, part instances, module units)
-- or payments; such a project answers 409 and is cancelled instead. The rest
-- of delete_project_tree is unchanged from 000204.
CREATE OR REPLACE FUNCTION delete_project_tree(project_to_delete uuid)
RETURNS TABLE(owner_organization_id uuid, project_media_url text, project_storage_key text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
SET row_security = off
AS $$
DECLARE
    actor_organization uuid;
    project_owner uuid;
    project_parts jsonb;
    project_units jsonb;
BEGIN
    actor_organization := public.app_current_organization_id();
    IF actor_organization IS NULL OR NOT public.app_can_write_organization(actor_organization) THEN
        RAISE EXCEPTION 'project delete requires a writable organization scope';
    END IF;

    -- The GUC tuple is only a transport mechanism. Bind it back to a live,
    -- active membership before using SECURITY DEFINER privileges so a forged
    -- user_id/membership_id/organization_id combination cannot authorize a tree.
    PERFORM 1
      FROM public.memberships membership
     WHERE membership.id = public.app_current_membership_id()
       AND membership.user_id = public.app_current_user_id()
       AND membership.organization_id = actor_organization
       AND membership.status = 'active';
    IF NOT FOUND THEN
        RAISE EXCEPTION 'project delete requires an active actor membership';
    END IF;

    SELECT p.organization_id, p.part_instances, p.module_units
      INTO project_owner, project_parts, project_units
      FROM public.projects p
     WHERE p.id = project_to_delete
       AND (p.organization_id = actor_organization OR p.sales_organization_id = actor_organization);
    IF NOT FOUND THEN
        RAISE EXCEPTION 'project not found';
    END IF;

    -- #1834 M16: only the organization that owns the project deletes it. A
    -- sales partner sees it but cancels instead of erasing someone else's work.
    IF project_owner <> actor_organization THEN
        RAISE EXCEPTION 'project delete requires the owner organization' USING ERRCODE = 'restrict_violation';
    END IF;

    -- #1649: the payment ledger is append-only money history. A project that
    -- received payments is never deleted (its rows would cascade away).
    IF EXISTS (SELECT 1 FROM public.project_payments WHERE project_id = project_to_delete) THEN
        RAISE EXCEPTION 'project has recorded payments' USING ERRCODE = 'restrict_violation';
    END IF;

    -- #1834 M16: a project with history is cancelled, never deleted. An
    -- accepted quote is a commercial commitment, a production release pins
    -- manufacturing, and shop-floor execution is physical history.
    IF EXISTS (SELECT 1 FROM public.quote_revisions WHERE project_id = project_to_delete AND status = 'accepted') THEN
        RAISE EXCEPTION 'project has an accepted quote' USING ERRCODE = 'restrict_violation';
    END IF;
    IF EXISTS (SELECT 1 FROM public.production_releases WHERE project_id = project_to_delete) THEN
        RAISE EXCEPTION 'project has a production release' USING ERRCODE = 'restrict_violation';
    END IF;
    IF EXISTS (SELECT 1 FROM public.project_item_floor_events WHERE project_id = project_to_delete)
       OR (jsonb_typeof(project_parts) = 'array' AND jsonb_array_length(project_parts) > 0)
       OR (jsonb_typeof(project_units) = 'array' AND jsonb_array_length(project_units) > 0) THEN
        RAISE EXCEPTION 'project has production execution' USING ERRCODE = 'restrict_violation';
    END IF;

    -- Materialize project-owned physical references before metadata disappears.
    RETURN QUERY
      SELECT p.organization_id::uuid, ('/api/media/' || p.media_file)::text, NULL::text
        FROM public.project_photos p
       WHERE p.project_id = project_to_delete
         AND p.media_file IS NOT NULL
      UNION ALL
      SELECT wp.organization_id::uuid, ('/api/media/' || wp.media_file)::text, NULL::text
        FROM public.warranty_ticket_photos wp
        JOIN public.warranty_tickets wt ON wt.id = wp.ticket_id
       WHERE wt.project_id = project_to_delete
         AND wp.media_file IS NOT NULL
      UNION ALL
      SELECT a.organization_id::uuid, NULL::text, a.storage_key::text
        FROM public.design_publish_artifacts a
       WHERE a.project_id = project_to_delete
      UNION ALL
      SELECT a.organization_id::uuid, NULL::text, a.storage_key::text
        FROM public.design_revision_artifacts a
       WHERE a.project_id = project_to_delete;

    PERFORM set_config('app.allow_project_cascade_delete', 'on', true);

    -- These are the only grandchildren with NO ACTION edges into the cascade.
    DELETE FROM public.design_publish_sessions WHERE project_id = project_to_delete;
    DELETE FROM public.production_release_manufacturing_snapshots WHERE project_id = project_to_delete;
    DELETE FROM public.production_release_engineering WHERE project_id = project_to_delete;
    DELETE FROM public.production_releases WHERE project_id = project_to_delete;
    DELETE FROM public.projects WHERE id = project_to_delete;
END;
$$;

REVOKE ALL ON FUNCTION delete_project_tree(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION delete_project_tree(uuid) TO granete_app;
