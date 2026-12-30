-- #457: the workshop in charge of an installation works it. One from outside
-- the project cannot read the project, so it gets here what the work needs
-- (furniture, place and contact, the job) and nothing else.

-- Locks the project like every writer of the installation, and refuses who is
-- not in charge now.
CREATE FUNCTION installation_work_order(p_order_id UUID, p_write BOOLEAN)
RETURNS installation_orders
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
    acting UUID := app_current_organization_id();
    current installation_orders;
BEGIN
    IF p_write THEN
        acting := installation_order_actor();
        PERFORM 1 FROM projects p JOIN installation_orders o ON o.project_id = p.id WHERE o.id = p_order_id FOR UPDATE OF p;
    END IF;
    SELECT * INTO current FROM installation_orders WHERE id = p_order_id AND installer_organization_id = acting AND status = 'accepted';
    IF NOT FOUND THEN
        RAISE EXCEPTION 'this workshop is not in charge of the installation (#457)' USING ERRCODE = '42501', CONSTRAINT = 'installation_work_charge';
    END IF;
    RETURN current;
END
$$;
REVOKE ALL ON FUNCTION installation_work_order(UUID, BOOLEAN) FROM PUBLIC;

-- The units are the pieces of furniture: made one by one, or the lines of an
-- earlier project. The contact goes away when the project is closed.
CREATE FUNCTION open_installation_work(p_order_id UUID, p_write BOOLEAN)
RETURNS TABLE (project_id UUID, installation JSONB, physical BOOLEAN, units JSONB, started BOOLEAN, completed BOOLEAN,
    customer_name TEXT, customer_phone TEXT, site_address TEXT)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
    work projects;
    contact customers;
    pieces JSONB;
BEGIN
    SELECT * INTO work FROM projects p WHERE p.id = (installation_work_order(p_order_id, p_write)).project_id;
    pieces := CASE jsonb_typeof(work.module_units) WHEN 'array' THEN work.module_units ELSE '[]' END;
    IF work.installation #>> '{closeout,closed_at}' IS NULL THEN
        SELECT * INTO contact FROM customers c WHERE c.id = work.customer_id;
    END IF;
    RETURN QUERY SELECT work.id, work.installation, jsonb_array_length(pieces) > 0,
        CASE WHEN jsonb_array_length(pieces) > 0 THEN (
            SELECT jsonb_agg(jsonb_build_object('id', unit ->> 'id', 'name', COALESCE(m.name, ''), 'quantity', 1, 'status', unit ->> 'status') ORDER BY m.name, unit ->> 'id')
              FROM jsonb_array_elements(pieces) unit
              LEFT JOIN furniture_instances f ON f.project_id = work.id AND f.id::text = unit ->> 'project_item_id'
              LEFT JOIN project_items i ON i.project_id = work.id AND i.id::text = unit ->> 'project_item_id'
              LEFT JOIN modules m ON m.id = COALESCE(f.furniture_definition_id, i.module_id))
        ELSE (
            SELECT COALESCE(jsonb_agg(jsonb_build_object('id', i.id, 'name', COALESCE(m.name, ''), 'quantity', i.quantity, 'status', COALESCE(NULLIF(i.floor_status, ''), 'pending')) ORDER BY m.name, i.id), '[]')
              FROM project_items i LEFT JOIN modules m ON m.id = i.module_id WHERE i.project_id = work.id)
        END,
        EXISTS (SELECT 1 FROM project_events e WHERE e.project_id = work.id AND e.type = 'installation_started'),
        EXISTS (SELECT 1 FROM project_events e WHERE e.project_id = work.id AND e.type = 'installation_completed'),
        contact.name::text, contact.phone::text, contact.address::text;
END
$$;
REVOKE ALL ON FUNCTION open_installation_work(UUID, BOOLEAN) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION open_installation_work(UUID, BOOLEAN) TO granete_app;

-- Saves the job the server validated, with its events in the history of who
-- gave the work. It neither closes the project nor touches a closed one.
CREATE FUNCTION save_installation_work(p_order_id UUID, p_job JSONB, p_events JSONB)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
    charge installation_orders := installation_work_order(p_order_id, TRUE);
    stored JSONB;
BEGIN
    SELECT p.installation INTO stored FROM projects p WHERE p.id = charge.project_id;
    IF stored #>> '{closeout,closed_at}' IS NOT NULL OR p_job #>> '{closeout,closed_at}' IS NOT NULL
       OR (jsonb_typeof(stored) = 'object' AND stored ->> 'id' IS DISTINCT FROM p_job ->> 'id')
       OR EXISTS (SELECT 1 FROM jsonb_array_elements(p_events) e
                   WHERE e ->> 'type' NOT IN ('installation_started', 'installation_completed', 'punch_opened', 'punch_closed', 'client_signed_off')) THEN
        RAISE EXCEPTION 'the installation does not admit this (#457)' USING ERRCODE = '23514', CONSTRAINT = 'installation_work_closed';
    END IF;
    UPDATE projects SET installation = p_job, updated_at = NOW() WHERE id = charge.project_id;
    INSERT INTO project_events (id, project_id, type, at, by_user_id, source, note, payload, organization_id)
    SELECT e ->> 'id', charge.project_id, e ->> 'type', NOW(), app_current_user_id(), 'web', NULLIF(e ->> 'note', ''), e -> 'payload', charge.assigning_organization_id
      FROM jsonb_array_elements(p_events) e;
END
$$;
REVOKE ALL ON FUNCTION save_installation_work(UUID, JSONB, JSONB) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION save_installation_work(UUID, JSONB, JSONB) TO granete_app;

-- Marks as installed units that already left the factory. Nothing else of the
-- floor is reachable from here. Marking one again changes nothing.
CREATE FUNCTION install_installation_units(p_order_id UUID, p_unit_ids TEXT[])
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
    charge installation_orders := installation_work_order(p_order_id, TRUE);
    work projects;
    wanted INTEGER := (SELECT count(DISTINCT u) FROM unnest(p_unit_ids) u);
    ready INTEGER;
    physical BOOLEAN;
BEGIN
    SELECT * INTO work FROM projects p WHERE p.id = charge.project_id;
    physical := CASE jsonb_typeof(work.module_units) WHEN 'array' THEN jsonb_array_length(work.module_units) > 0 ELSE FALSE END;
    IF physical THEN
        SELECT count(*) INTO ready FROM jsonb_array_elements(work.module_units) unit
         WHERE unit ->> 'id' = ANY (p_unit_ids) AND unit ->> 'status' IN ('loaded', 'installed');
    ELSE
        PERFORM 1 FROM project_items i WHERE i.project_id = work.id ORDER BY i.id FOR UPDATE;
        SELECT count(*) INTO ready FROM project_items i WHERE i.project_id = work.id AND i.id::text = ANY (p_unit_ids) AND i.floor_status IN ('loaded', 'installed');
    END IF;
    IF wanted = 0 OR ready <> wanted OR work.installation #>> '{closeout,closed_at}' IS NOT NULL THEN
        RAISE EXCEPTION 'these units are not ready to be installed (#457)' USING ERRCODE = '23514', CONSTRAINT = 'installation_work_units';
    END IF;
    IF physical THEN
        INSERT INTO project_item_floor_events (project_id, item_id, from_status, to_status, by_user_id, source, note, organization_id)
        SELECT work.id, unit ->> 'project_item_id', 'loaded', 'installed', app_current_user_id(), 'api', 'instalado en obra', work.manufacturing_organization_id
          FROM jsonb_array_elements(work.module_units) unit WHERE unit ->> 'id' = ANY (p_unit_ids) AND unit ->> 'status' = 'loaded';
        UPDATE projects SET updated_at = NOW(), module_units = (
            SELECT jsonb_agg(CASE WHEN unit ->> 'id' = ANY (p_unit_ids) AND unit ->> 'status' = 'loaded'
                                  THEN unit || jsonb_build_object('status', 'installed', 'installed_at', to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')) ELSE unit END ORDER BY position)
              FROM jsonb_array_elements(work.module_units) WITH ORDINALITY AS u(unit, position))
         WHERE id = work.id;
    ELSE
        INSERT INTO project_item_floor_events (project_id, item_id, from_status, to_status, by_user_id, source, note, organization_id)
        SELECT work.id, i.id::text, 'loaded', 'installed', app_current_user_id(), 'api', 'instalado en obra', work.manufacturing_organization_id
          FROM project_items i WHERE i.project_id = work.id AND i.id::text = ANY (p_unit_ids) AND i.floor_status = 'loaded';
        UPDATE project_items SET floor_status = 'installed' WHERE project_id = work.id AND id::text = ANY (p_unit_ids) AND floor_status = 'loaded';
        UPDATE projects SET updated_at = NOW() WHERE id = work.id;
    END IF;
END
$$;
REVOKE ALL ON FUNCTION install_installation_units(UUID, TEXT[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION install_installation_units(UUID, TEXT[]) TO granete_app;
