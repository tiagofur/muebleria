-- #457: who installs a project, which may be neither who sold it nor who made
-- it. The work itself (visits, issues, punch and closeout) stays where it is,
-- in projects.installation: this only says which workshop is responsible for
-- it. Without a live order the manufacturer installs, as before.

CREATE TABLE installation_orders (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    sales_organization_id UUID NOT NULL REFERENCES organizations(id),
    manufacturing_organization_id UUID NOT NULL REFERENCES organizations(id),
    -- Who decides who installs: today, who sold the project.
    assigning_organization_id UUID NOT NULL REFERENCES organizations(id),
    -- The order the furniture was made under; none in a project of one workshop.
    manufacturing_order_id UUID REFERENCES manufacturing_orders(id),
    installer_organization_id UUID REFERENCES organizations(id),
    -- What lets the installer in; none when who decides installs.
    relationship_id UUID REFERENCES organization_relationships(id),
    status TEXT NOT NULL CHECK (status IN ('planning', 'assigned', 'accepted', 'cancelled')),
    service_scope TEXT CHECK (char_length(service_scope) BETWEEN 1 AND 1000),
    scheduled_from DATE,
    scheduled_to DATE,
    origin TEXT NOT NULL DEFAULT 'command' CHECK (origin IN ('command', 'job_backfill')),
    version BIGINT NOT NULL DEFAULT 1 CHECK (version >= 1),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (assigning_organization_id IN (sales_organization_id, manufacturing_organization_id)),
    CHECK (status = 'cancelled' OR (installer_organization_id IS NULL) = (status = 'planning')),
    CHECK (scheduled_to IS NULL OR (scheduled_from IS NOT NULL AND scheduled_to >= scheduled_from))
);
CREATE UNIQUE INDEX installation_orders_one_live ON installation_orders (project_id) WHERE status <> 'cancelled';
CREATE INDEX installation_orders_project ON installation_orders (project_id);
CREATE INDEX installation_orders_sales ON installation_orders (sales_organization_id, created_at DESC, id DESC);
CREATE INDEX installation_orders_manufacturing ON installation_orders (manufacturing_organization_id, created_at DESC, id DESC);
CREATE INDEX installation_orders_assigning ON installation_orders (assigning_organization_id);
CREATE INDEX installation_orders_installer ON installation_orders (installer_organization_id, created_at DESC, id DESC);
CREATE INDEX installation_orders_manufacturing_order ON installation_orders (manufacturing_order_id);
CREATE INDEX installation_orders_relationship ON installation_orders (relationship_id);

CREATE TABLE installation_order_events (
    order_id UUID NOT NULL REFERENCES installation_orders(id) ON DELETE CASCADE,
    -- The version of the order this event left.
    version BIGINT NOT NULL CHECK (version >= 1),
    sales_organization_id UUID NOT NULL REFERENCES organizations(id),
    manufacturing_organization_id UUID NOT NULL REFERENCES organizations(id),
    action TEXT NOT NULL CHECK (action IN ('create', 'assign', 'accept', 'decline', 'plan', 'cancel', 'backfill')),
    from_status TEXT,
    to_status TEXT NOT NULL,
    -- The workshop the step was about: it reads its own steps and no others.
    installer_organization_id UUID REFERENCES organizations(id),
    note TEXT CHECK (char_length(note) BETWEEN 1 AND 1000),
    -- Nobody did what the migration recorded.
    acting_organization_id UUID REFERENCES organizations(id),
    actor_user_id UUID REFERENCES users(id),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (order_id, version),
    CHECK ((action = 'backfill') = (actor_user_id IS NULL) AND (actor_user_id IS NULL) = (acting_organization_id IS NULL))
);
CREATE INDEX installation_order_events_sales ON installation_order_events (sales_organization_id);
CREATE INDEX installation_order_events_manufacturing ON installation_order_events (manufacturing_organization_id);
CREATE INDEX installation_order_events_installer ON installation_order_events (installer_organization_id);

-- Every job that exists was worked by the manufacturer: it was the only one
-- the server let in.
INSERT INTO installation_orders (project_id, sales_organization_id, manufacturing_organization_id, assigning_organization_id,
    manufacturing_order_id, installer_organization_id, status, origin)
SELECT p.id, party.seller, party.manufacturer, party.seller,
       (SELECT o.id FROM manufacturing_orders o WHERE o.project_id = p.id AND o.status NOT IN ('rejected', 'cancelled')),
       party.manufacturer, 'accepted', 'job_backfill'
  FROM projects p
 CROSS JOIN LATERAL (SELECT COALESCE(p.sales_organization_id, p.organization_id) AS seller, COALESCE(p.manufacturing_organization_id, p.organization_id) AS manufacturer) party
 WHERE jsonb_typeof(p.installation) = 'object' AND party.seller IS NOT NULL AND party.manufacturer IS NOT NULL
ON CONFLICT DO NOTHING;
INSERT INTO installation_order_events (order_id, version, sales_organization_id, manufacturing_organization_id, action, to_status, installer_organization_id)
SELECT id, 1, sales_organization_id, manufacturing_organization_id, 'backfill', status, installer_organization_id
  FROM installation_orders WHERE origin = 'job_backfill'
ON CONFLICT DO NOTHING;

CREATE FUNCTION guard_installation_order()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
    IF TG_TABLE_NAME <> 'installation_orders' THEN
        RAISE EXCEPTION 'the history of an installation order is kept (#457)' USING ERRCODE = '42501';
    END IF;
    IF (NEW.id, NEW.project_id, NEW.sales_organization_id, NEW.manufacturing_organization_id, NEW.assigning_organization_id, NEW.origin, NEW.created_at)
       IS DISTINCT FROM (OLD.id, OLD.project_id, OLD.sales_organization_id, OLD.manufacturing_organization_id, OLD.assigning_organization_id, OLD.origin, OLD.created_at)
       OR NEW.manufacturing_order_id IS DISTINCT FROM OLD.manufacturing_order_id
       OR NEW.version <> OLD.version + 1 OR OLD.status = 'cancelled' THEN
        RAISE EXCEPTION 'an installation order does not change this way (#457)' USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION guard_installation_order() FROM PUBLIC;
CREATE TRIGGER guard_installation_order BEFORE UPDATE ON installation_orders
    FOR EACH ROW EXECUTE FUNCTION guard_installation_order();
CREATE TRIGGER guard_installation_order BEFORE UPDATE ON installation_order_events
    FOR EACH ROW EXECUTE FUNCTION guard_installation_order();

-- Who acts, in a workshop that may write now.
CREATE FUNCTION installation_order_actor()
RETURNS UUID
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
    IF app_current_user_id() IS NULL OR app_current_organization_id() IS NULL OR app_current_support_session_id() IS NOT NULL
        OR NOT app_can_write_organization(app_current_organization_id()) THEN
        RAISE EXCEPTION 'the installation order is not authorized (#457)' USING ERRCODE = '42501', CONSTRAINT = 'installation_orders_actor';
    END IF;
    RETURN app_current_organization_id();
END
$$;
REVOKE ALL ON FUNCTION installation_order_actor() FROM PUBLIC;

-- Whether this relationship lets the installer take work of who assigns now: an
-- installation partner of theirs, or the other workshop of the same project.
CREATE FUNCTION installation_relationship_allows(p_relationship_id UUID, p_assigning_id UUID, p_installer_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
    SELECT EXISTS (
        SELECT 1
          FROM organization_relationships r
          JOIN organizations source ON source.id = r.source_organization_id
          JOIN organizations target ON target.id = r.target_organization_id
         WHERE r.id = p_relationship_id
           AND r.status = 'active' AND r.valid_from <= NOW() AND (r.valid_to IS NULL OR r.valid_to > NOW())
           AND source.status = 'active' AND target.status = 'active'
           AND CASE WHEN r.type = 'installation_partner'
                    THEN r.source_organization_id = p_assigning_id AND r.target_organization_id = p_installer_id
                         AND r.capabilities @> ARRAY['installation_order:assign', 'installation_order:execute']
                    WHEN r.type IN ('sales_channel', 'manufacturer')
                    THEN p_assigning_id <> p_installer_id AND p_assigning_id IN (r.source_organization_id, r.target_organization_id)
                         AND p_installer_id IN (r.source_organization_id, r.target_organization_id)
                    ELSE FALSE END)
$$;
REVOKE ALL ON FUNCTION installation_relationship_allows(UUID, UUID, UUID) FROM PUBLIC;

-- Puts an installer in the order. p_installer says which workshop, and only a
-- partner comes from the request, by its relationship.
CREATE FUNCTION set_installation_installer(p_order installation_orders, p_installer TEXT, p_relationship_id UUID)
RETURNS installation_orders
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
    chosen UUID;
    link UUID;
BEGIN
    IF p_installer IN ('seller', 'manufacturer') AND p_relationship_id IS NULL THEN
        chosen := CASE p_installer WHEN 'seller' THEN p_order.sales_organization_id ELSE p_order.manufacturing_organization_id END;
        IF chosen <> p_order.assigning_organization_id THEN
            SELECT r.id INTO link FROM organization_relationships r
             WHERE r.type IN ('sales_channel', 'manufacturer') AND installation_relationship_allows(r.id, p_order.assigning_organization_id, chosen);
        END IF;
    ELSIF p_installer = 'partner' THEN
        SELECT r.id, r.target_organization_id INTO link, chosen FROM organization_relationships r
         WHERE r.id = p_relationship_id AND r.type = 'installation_partner'
           AND installation_relationship_allows(r.id, p_order.assigning_organization_id, r.target_organization_id);
    END IF;
    IF chosen IS NULL OR (link IS NULL AND chosen <> p_order.assigning_organization_id) THEN
        RAISE EXCEPTION 'this workshop cannot install the project (#457)' USING ERRCODE = '42501', CONSTRAINT = 'installation_orders_installer';
    END IF;
    IF chosen = p_order.installer_organization_id THEN
        RAISE EXCEPTION 'this workshop already installs the project (#457)' USING ERRCODE = '23514', CONSTRAINT = 'installation_orders_status';
    END IF;
    p_order.installer_organization_id := chosen;
    p_order.relationship_id := link;
    -- Who decides does not wait for itself.
    p_order.status := CASE WHEN chosen = p_order.assigning_organization_id THEN 'accepted' ELSE 'assigned' END;
    RETURN p_order;
END
$$;
REVOKE ALL ON FUNCTION set_installation_installer(installation_orders, TEXT, UUID) FROM PUBLIC;

CREATE FUNCTION create_installation_order(p_project_id UUID, p_installer TEXT, p_relationship_id UUID, p_scope TEXT, p_from DATE, p_to DATE, p_note TEXT)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
    acting UUID := installation_order_actor();
    work projects;
    created installation_orders;
BEGIN
    PERFORM 1 FROM organization_relationships WHERE id = p_relationship_id FOR SHARE;
    SELECT * INTO work FROM projects WHERE id = p_project_id AND COALESCE(sales_organization_id, organization_id) = acting FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'the installation order is not authorized (#457)' USING ERRCODE = '42501', CONSTRAINT = 'installation_orders_project';
    END IF;
    work.sales_organization_id := acting;
    work.manufacturing_organization_id := COALESCE(work.manufacturing_organization_id, work.organization_id);
    created.manufacturing_order_id := (SELECT id FROM manufacturing_orders WHERE project_id = work.id
        AND status IN ('accepted', 'scheduled', 'in_production', 'ready_to_ship', 'completed'));
    -- What another workshop makes is installed once it accepted to make it. A
    -- project that is lost, cancelled or closed is not installed.
    IF (work.manufacturing_organization_id <> work.sales_organization_id AND created.manufacturing_order_id IS NULL)
       OR COALESCE(work.commercial_status, '') IN ('lost', 'cancelled')
       OR work.installation #>> '{closeout,closed_at}' IS NOT NULL THEN
        RAISE EXCEPTION 'the project is not ready to be installed (#457)' USING ERRCODE = '23514', CONSTRAINT = 'installation_orders_not_ready';
    END IF;
    created.project_id := work.id;
    created.sales_organization_id := work.sales_organization_id;
    created.manufacturing_organization_id := work.manufacturing_organization_id;
    created.assigning_organization_id := acting;
    created := set_installation_installer(created, p_installer, p_relationship_id);
    -- The manufacturer was in charge until now: another one does not walk in on
    -- its open visits.
    IF created.installer_organization_id <> work.manufacturing_organization_id AND EXISTS (
        SELECT 1 FROM jsonb_array_elements(CASE jsonb_typeof(work.installation -> 'visits') WHEN 'array' THEN work.installation -> 'visits' ELSE '[]' END) visit
         WHERE visit ->> 'status' IN ('scheduled', 'in_progress')) THEN
        RAISE EXCEPTION 'there are open visits (#457)' USING ERRCODE = '23514', CONSTRAINT = 'installation_orders_open_visits';
    END IF;
    INSERT INTO installation_orders (project_id, sales_organization_id, manufacturing_organization_id, assigning_organization_id, manufacturing_order_id,
        installer_organization_id, relationship_id, status, service_scope, scheduled_from, scheduled_to)
    VALUES (created.project_id, created.sales_organization_id, created.manufacturing_organization_id, acting, created.manufacturing_order_id,
        created.installer_organization_id, created.relationship_id, created.status, NULLIF(btrim(p_scope), ''), p_from, p_to)
    RETURNING * INTO created;
    INSERT INTO installation_order_events (order_id, version, sales_organization_id, manufacturing_organization_id, action, to_status,
        installer_organization_id, note, acting_organization_id, actor_user_id)
    VALUES (created.id, 1, created.sales_organization_id, created.manufacturing_organization_id, 'create', created.status,
        created.installer_organization_id, NULLIF(btrim(p_note), ''), acting, app_current_user_id());
    RETURN created.id;
END
$$;
REVOKE ALL ON FUNCTION create_installation_order(UUID, TEXT, UUID, TEXT, DATE, DATE, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION create_installation_order(UUID, TEXT, UUID, TEXT, DATE, DATE, TEXT) TO granete_app;

-- One step of an order. The installer is only for `assign`; the scope and the
-- dates, only for `plan`, which replaces them. The list of steps is the same in
-- internal/domain/installation_order.go.
CREATE FUNCTION move_installation_order(p_order_id UUID, p_expected_version BIGINT, p_action TEXT, p_installer TEXT, p_relationship_id UUID,
    p_scope TEXT, p_from DATE, p_to DATE, p_note TEXT)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
    acting UUID := installation_order_actor();
    current installation_orders;
    next installation_orders;
    job JSONB;
    about UUID;
    said TEXT := NULLIF(btrim(p_note), '');
BEGIN
    PERFORM 1 FROM organization_relationships
      WHERE id = p_relationship_id OR id = (SELECT relationship_id FROM installation_orders WHERE id = p_order_id) ORDER BY id FOR SHARE;
    -- First the project, like the visits do: they do not change meanwhile.
    SELECT p.installation INTO job FROM projects p JOIN installation_orders o ON o.project_id = p.id WHERE o.id = p_order_id FOR UPDATE OF p;
    SELECT * INTO current FROM installation_orders
     WHERE id = p_order_id AND acting IN (sales_organization_id, manufacturing_organization_id, installer_organization_id) FOR UPDATE;
    IF NOT FOUND OR acting IS DISTINCT FROM (CASE WHEN p_action IN ('accept', 'decline') THEN current.installer_organization_id ELSE current.assigning_organization_id END) THEN
        RAISE EXCEPTION 'the installation order is not authorized (#457)' USING ERRCODE = '42501', CONSTRAINT = 'installation_orders_actor';
    END IF;
    IF current.version IS DISTINCT FROM p_expected_version THEN
        RAISE EXCEPTION 'the installation order changed (#457)' USING ERRCODE = '23514', CONSTRAINT = 'installation_orders_version';
    END IF;
    IF NOT (CASE p_action WHEN 'accept' THEN current.status = 'assigned' WHEN 'decline' THEN current.status IN ('assigned', 'accepted')
                          WHEN 'assign' THEN current.status <> 'cancelled' WHEN 'plan' THEN current.status <> 'cancelled'
                          WHEN 'cancel' THEN current.status <> 'cancelled' ELSE FALSE END)
       OR job #>> '{closeout,closed_at}' IS NOT NULL THEN
        RAISE EXCEPTION 'the installation order does not admit this now (#457)' USING ERRCODE = '23514', CONSTRAINT = 'installation_orders_status';
    END IF;
    -- Taking the work from somebody, or giving it back, says why.
    IF said IS NULL AND (p_action IN ('decline', 'cancel') OR (p_action = 'assign' AND current.status <> 'planning')) THEN
        RAISE EXCEPTION 'say why (#457)' USING ERRCODE = '23514', CONSTRAINT = 'installation_orders_note';
    END IF;
    IF p_action IN ('assign', 'decline', 'cancel') AND EXISTS (
        SELECT 1 FROM jsonb_array_elements(CASE jsonb_typeof(job -> 'visits') WHEN 'array' THEN job -> 'visits' ELSE '[]' END) visit
         WHERE visit ->> 'status' IN ('scheduled', 'in_progress')) THEN
        RAISE EXCEPTION 'there are open visits (#457)' USING ERRCODE = '23514', CONSTRAINT = 'installation_orders_open_visits';
    END IF;
    next := current;
    CASE p_action
        WHEN 'assign' THEN
            next := set_installation_installer(current, p_installer, p_relationship_id);
        WHEN 'accept' THEN
            IF NOT installation_relationship_allows(current.relationship_id, current.assigning_organization_id, acting) THEN
                RAISE EXCEPTION 'the relationship does not allow it (#457)' USING ERRCODE = '42501', CONSTRAINT = 'installation_orders_installer';
            END IF;
            next.status := 'accepted';
        WHEN 'decline' THEN
            next.status := 'planning';
            next.installer_organization_id := NULL;
            next.relationship_id := NULL;
        WHEN 'plan' THEN
            next.service_scope := NULLIF(btrim(p_scope), '');
            next.scheduled_from := p_from;
            next.scheduled_to := p_to;
        WHEN 'cancel' THEN
            next.status := 'cancelled';
    END CASE;
    -- Who gives the work back keeps reading that it did.
    about := COALESCE(next.installer_organization_id, current.installer_organization_id);
    UPDATE installation_orders SET installer_organization_id = next.installer_organization_id, relationship_id = next.relationship_id, status = next.status,
        service_scope = next.service_scope, scheduled_from = next.scheduled_from, scheduled_to = next.scheduled_to, version = version + 1, updated_at = NOW()
     WHERE id = current.id;
    INSERT INTO installation_order_events (order_id, version, sales_organization_id, manufacturing_organization_id, action, from_status, to_status,
        installer_organization_id, note, acting_organization_id, actor_user_id)
    VALUES (current.id, current.version + 1, current.sales_organization_id, current.manufacturing_organization_id, p_action, current.status, next.status,
        about, said, acting, app_current_user_id());
END
$$;
REVOKE ALL ON FUNCTION move_installation_order(UUID, BIGINT, TEXT, TEXT, UUID, TEXT, DATE, DATE, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION move_installation_order(UUID, BIGINT, TEXT, TEXT, UUID, TEXT, DATE, DATE, TEXT) TO granete_app;

-- The names around the orders this workshop reads. An outside installer cannot
-- read the project nor the other workshops, and learns only who gave it the work.
CREATE FUNCTION installation_order_names(p_order_ids UUID[])
RETURNS TABLE (order_id UUID, project_name TEXT, seller_name TEXT, manufacturer_id UUID, manufacturer_name TEXT, installer_name TEXT)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
    SELECT o.id, p.name, seller.name, manufacturer.id, manufacturer.name, installer.name
      FROM installation_orders o
      JOIN projects p ON p.id = o.project_id
      JOIN organizations seller ON seller.id = o.sales_organization_id
      LEFT JOIN organizations manufacturer ON manufacturer.id = o.manufacturing_organization_id
           AND app_current_organization_id() IN (o.sales_organization_id, o.manufacturing_organization_id)
      LEFT JOIN organizations installer ON installer.id = o.installer_organization_id
     WHERE o.id = ANY (p_order_ids)
       AND app_current_organization_id() IN (o.sales_organization_id, o.manufacturing_organization_id, o.installer_organization_id)
$$;
REVOKE ALL ON FUNCTION installation_order_names(UUID[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION installation_order_names(UUID[]) TO granete_app;

-- The same evidence in every workshop the last step was about, except the one
-- that acts, which writes its own.
CREATE FUNCTION record_installation_audit(p_order_id UUID, p_event_type TEXT, p_request_id TEXT, p_details JSONB)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
    acting UUID := installation_order_actor();
BEGIN
    IF p_event_type !~ '^installation_order_[a-z_]+$' OR p_details ->> 'installation_order_id' IS DISTINCT FROM p_order_id::text
       OR NOT EXISTS (SELECT 1 FROM installation_orders o JOIN installation_order_events e ON e.order_id = o.id AND e.version = o.version
                       WHERE o.id = p_order_id AND e.acting_organization_id = acting AND e.actor_user_id = app_current_user_id()) THEN
        RAISE EXCEPTION 'installation audit is not authorized (#457)' USING ERRCODE = '42501';
    END IF;
    INSERT INTO security_audit_events (event_type, request_id, actor_user_id, organization_id, details)
    SELECT p_event_type, NULLIF(p_request_id, ''), app_current_user_id(), party.id, p_details
      FROM installation_orders o
     CROSS JOIN LATERAL (SELECT o.sales_organization_id AS id UNION SELECT o.manufacturing_organization_id UNION SELECT o.installer_organization_id) party
     WHERE o.id = p_order_id AND party.id IS NOT NULL AND party.id <> acting;
    -- Who had the work learns that it was taken away, and not who has it now.
    INSERT INTO security_audit_events (event_type, request_id, actor_user_id, organization_id, details)
    SELECT 'installation_order_withdrawn', NULLIF(p_request_id, ''), app_current_user_id(), previous.installer_organization_id,
           p_details - 'installer_organization' - 'installer_organization_id' - 'reason'
      FROM installation_orders o
      JOIN installation_order_events last ON last.order_id = o.id AND last.version = o.version AND last.action = 'assign' AND last.from_status IN ('assigned', 'accepted')
      JOIN installation_order_events previous ON previous.order_id = o.id AND previous.version = o.version - 1
     WHERE o.id = p_order_id AND previous.installer_organization_id NOT IN (acting, o.sales_organization_id, o.manufacturing_organization_id);
END
$$;
REVOKE ALL ON FUNCTION record_installation_audit(UUID, TEXT, TEXT, JSONB) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION record_installation_audit(UUID, TEXT, TEXT, JSONB) TO granete_app;

ALTER TABLE installation_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE installation_orders FORCE ROW LEVEL SECURITY;
CREATE POLICY installation_orders_read ON installation_orders FOR SELECT TO granete_app
    USING (app_current_organization_id() IN (sales_organization_id, manufacturing_organization_id, installer_organization_id));
REVOKE ALL ON installation_orders FROM granete_app;
GRANT SELECT ON installation_orders TO granete_app;

ALTER TABLE installation_order_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE installation_order_events FORCE ROW LEVEL SECURITY;
CREATE POLICY installation_order_events_read ON installation_order_events FOR SELECT TO granete_app
    USING (app_current_organization_id() IN (sales_organization_id, manufacturing_organization_id)
        OR (installer_organization_id = app_current_organization_id()
            AND EXISTS (SELECT 1 FROM installation_orders o WHERE o.id = order_id)));
REVOKE ALL ON installation_order_events FROM granete_app;
GRANT SELECT ON installation_order_events TO granete_app;

INSERT INTO rls_policy_inventory (table_name, classification, read_scope, write_scope, rationale)
VALUES
    ('installation_orders', 'explicitly-shared', 'sales-manufacturing-or-assigned-installer', 'definer-functions',
     'Which workshop installs a project (#457): its two workshops and the current installer read, create_/move_installation_order write'),
    ('installation_order_events', 'explicitly-shared', 'sales-manufacturing-or-assigned-installer', 'definer-functions',
     'Steps of an installation order (#457); the installer reads only its own, while it has the order');
