-- #456: the order a store gives its factory. It pins the accepted quote, the
-- version of the catalog and what the store pays; nothing that happens later
-- changes it. Both workshops read it and none writes the tables: the two
-- functions below are the only way in. It is not the state of the project nor
-- of the workshop floor, and accepting it releases nothing to production.

CREATE TABLE manufacturing_orders (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    -- A project with an order is not deleted: it has an accepted quote, and the
    -- guard below refuses the cascade too.
    project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    sales_organization_id UUID NOT NULL REFERENCES organizations(id),
    manufacturing_organization_id UUID NOT NULL REFERENCES organizations(id),
    relationship_id UUID NOT NULL REFERENCES organization_relationships(id),
    status TEXT NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted', 'factory_review', 'clarification_required', 'resubmitted',
        'accepted', 'rejected', 'cancelled', 'scheduled', 'in_production', 'ready_to_ship', 'completed')),
    submission_number INTEGER NOT NULL DEFAULT 1 CHECK (submission_number >= 1),
    version BIGINT NOT NULL DEFAULT 1 CHECK (version >= 1),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (id, project_id, sales_organization_id, manufacturing_organization_id),
    CHECK (sales_organization_id <> manufacturing_organization_id)
);
CREATE UNIQUE INDEX manufacturing_orders_one_live ON manufacturing_orders (project_id) WHERE status NOT IN ('rejected', 'cancelled');
CREATE INDEX manufacturing_orders_project ON manufacturing_orders (project_id);
CREATE INDEX manufacturing_orders_sales ON manufacturing_orders (sales_organization_id, created_at DESC, id DESC);
CREATE INDEX manufacturing_orders_manufacturing ON manufacturing_orders (manufacturing_organization_id, created_at DESC, id DESC);
CREATE INDEX manufacturing_orders_relationship ON manufacturing_orders (relationship_id);

-- What was sent each time. Answering a question of the factory adds one.
CREATE TABLE manufacturing_order_submissions (
    order_id UUID NOT NULL,
    number INTEGER NOT NULL CHECK (number >= 1),
    project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    sales_organization_id UUID NOT NULL REFERENCES organizations(id),
    manufacturing_organization_id UUID NOT NULL REFERENCES organizations(id),
    quote_revision_id UUID NOT NULL,
    catalog_publication_id UUID NOT NULL REFERENCES catalog_publications(id),
    catalog_version BIGINT NOT NULL,
    price_policy_id UUID NOT NULL REFERENCES partner_price_policies(id),
    price_version BIGINT NOT NULL,
    currency TEXT NOT NULL,
    tax_included BOOLEAN NOT NULL,
    visible_to_sellers BOOLEAN NOT NULL,
    total NUMERIC(14, 2) NOT NULL CHECK (total > 0),
    requested_date DATE,
    note TEXT CHECK (char_length(note) BETWEEN 1 AND 1000),
    submitted_by UUID NOT NULL REFERENCES users(id),
    -- The factory does not read the people of the store.
    submitted_by_name TEXT NOT NULL,
    submitted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (order_id, number),
    FOREIGN KEY (order_id, project_id, sales_organization_id, manufacturing_organization_id)
        REFERENCES manufacturing_orders(id, project_id, sales_organization_id, manufacturing_organization_id),
    FOREIGN KEY (quote_revision_id, project_id) REFERENCES quote_revisions(id, project_id)
);
CREATE INDEX manufacturing_order_submissions_project ON manufacturing_order_submissions (project_id);
CREATE INDEX manufacturing_order_submissions_quote ON manufacturing_order_submissions (quote_revision_id);
CREATE INDEX manufacturing_order_submissions_publication ON manufacturing_order_submissions (catalog_publication_id);
CREATE INDEX manufacturing_order_submissions_prices ON manufacturing_order_submissions (price_policy_id);
CREATE INDEX manufacturing_order_submissions_sales ON manufacturing_order_submissions (sales_organization_id);
CREATE INDEX manufacturing_order_submissions_manufacturing ON manufacturing_order_submissions (manufacturing_organization_id);

CREATE TABLE manufacturing_order_items (
    order_id UUID NOT NULL,
    submission_number INTEGER NOT NULL,
    furniture_instance_id UUID NOT NULL,
    sales_organization_id UUID NOT NULL REFERENCES organizations(id),
    manufacturing_organization_id UUID NOT NULL REFERENCES organizations(id),
    product_id UUID NOT NULL,
    product_code TEXT NOT NULL,
    product_name TEXT NOT NULL,
    source_version BIGINT NOT NULL,
    checksum TEXT NOT NULL,
    price NUMERIC(14, 2) NOT NULL CHECK (price > 0),
    PRIMARY KEY (order_id, submission_number, furniture_instance_id),
    FOREIGN KEY (order_id, submission_number) REFERENCES manufacturing_order_submissions(order_id, number)
);
CREATE INDEX manufacturing_order_items_sales ON manufacturing_order_items (sales_organization_id);
CREATE INDEX manufacturing_order_items_manufacturing ON manufacturing_order_items (manufacturing_organization_id);
CREATE INDEX manufacturing_order_items_instance ON manufacturing_order_items (furniture_instance_id);

-- What both workshops told each other, in order.
CREATE TABLE manufacturing_order_events (
    order_id UUID NOT NULL,
    -- The version of the order this event left.
    version BIGINT NOT NULL CHECK (version >= 1),
    project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    sales_organization_id UUID NOT NULL REFERENCES organizations(id),
    manufacturing_organization_id UUID NOT NULL REFERENCES organizations(id),
    submission_number INTEGER NOT NULL,
    from_status TEXT,
    to_status TEXT NOT NULL,
    note TEXT CHECK (char_length(note) BETWEEN 1 AND 1000),
    acting_organization_id UUID NOT NULL REFERENCES organizations(id),
    actor_user_id UUID NOT NULL REFERENCES users(id),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (order_id, version),
    FOREIGN KEY (order_id, project_id, sales_organization_id, manufacturing_organization_id)
        REFERENCES manufacturing_orders(id, project_id, sales_organization_id, manufacturing_organization_id),
    FOREIGN KEY (order_id, submission_number) REFERENCES manufacturing_order_submissions(order_id, number)
);
CREATE INDEX manufacturing_order_events_project ON manufacturing_order_events (project_id);
CREATE INDEX manufacturing_order_events_sales ON manufacturing_order_events (sales_organization_id);
CREATE INDEX manufacturing_order_events_manufacturing ON manufacturing_order_events (manufacturing_organization_id);

-- Which side moves an order from one state to another. The state machine of the
-- server (internal/domain/manufacturing_order.go) is the same list.
CREATE FUNCTION manufacturing_order_mover(p_from TEXT, p_to TEXT)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
SET search_path = pg_catalog, pg_temp
AS $$
    SELECT CASE
        WHEN p_from IN ('submitted', 'resubmitted') AND p_to = 'factory_review' THEN 'factory'
        WHEN p_from = 'factory_review' AND p_to IN ('clarification_required', 'accepted', 'rejected') THEN 'factory'
        WHEN p_from = 'clarification_required' AND p_to = 'resubmitted' THEN 'store'
        WHEN p_from IN ('submitted', 'factory_review', 'clarification_required', 'resubmitted') AND p_to = 'cancelled' THEN 'store'
    END
$$;

CREATE FUNCTION guard_manufacturing_order()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
    IF TG_OP = 'DELETE' OR TG_TABLE_NAME <> 'manufacturing_orders' THEN
        RAISE EXCEPTION 'the history of a manufacturing order is kept (#456)' USING ERRCODE = '42501';
    END IF;
    IF (NEW.id, NEW.project_id, NEW.sales_organization_id, NEW.manufacturing_organization_id, NEW.relationship_id, NEW.created_at)
       IS DISTINCT FROM (OLD.id, OLD.project_id, OLD.sales_organization_id, OLD.manufacturing_organization_id, OLD.relationship_id, OLD.created_at)
       OR NEW.version <> OLD.version + 1
       OR manufacturing_order_mover(OLD.status, NEW.status) IS NULL
       OR NEW.submission_number <> OLD.submission_number + (NEW.status = 'resubmitted')::int THEN
        RAISE EXCEPTION 'a manufacturing order does not change this way (#456)' USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION guard_manufacturing_order() FROM PUBLIC;
CREATE TRIGGER guard_manufacturing_order BEFORE UPDATE OR DELETE ON manufacturing_orders
    FOR EACH ROW EXECUTE FUNCTION guard_manufacturing_order();
CREATE TRIGGER guard_manufacturing_order BEFORE UPDATE OR DELETE ON manufacturing_order_submissions
    FOR EACH ROW EXECUTE FUNCTION guard_manufacturing_order();
CREATE TRIGGER guard_manufacturing_order BEFORE UPDATE OR DELETE ON manufacturing_order_items
    FOR EACH ROW EXECUTE FUNCTION guard_manufacturing_order();
CREATE TRIGGER guard_manufacturing_order BEFORE UPDATE OR DELETE ON manufacturing_order_events
    FOR EACH ROW EXECUTE FUNCTION guard_manufacturing_order();

-- Who acts, in a workshop that may write now.
CREATE FUNCTION manufacturing_order_actor()
RETURNS UUID
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
    IF app_current_user_id() IS NULL OR app_current_organization_id() IS NULL OR app_current_support_session_id() IS NOT NULL
        OR NOT app_can_write_organization(app_current_organization_id()) THEN
        RAISE EXCEPTION 'the manufacturing order is not authorized (#456)' USING ERRCODE = '42501', CONSTRAINT = 'manufacturing_orders_actor';
    END IF;
    RETURN app_current_organization_id();
END
$$;
REVOKE ALL ON FUNCTION manufacturing_order_actor() FROM PUBLIC;

-- Pins an accepted quote as the next submission of an order.
CREATE FUNCTION pin_manufacturing_order_submission(p_order manufacturing_orders, p_quote_revision_id UUID, p_requested_date DATE, p_note TEXT)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
    pinned BIGINT;
BEGIN
    -- The quote the customer accepted, and not another.
    PERFORM 1 FROM quote_revisions q
      WHERE q.id = p_quote_revision_id AND q.project_id = p_order.project_id AND q.organization_id = p_order.sales_organization_id AND q.status = 'accepted';
    IF NOT FOUND THEN
        RAISE EXCEPTION 'this is not the accepted quote of the project (#456)' USING ERRCODE = '23514', CONSTRAINT = 'manufacturing_orders_quote';
    END IF;
    INSERT INTO manufacturing_order_submissions (order_id, number, project_id, sales_organization_id, manufacturing_organization_id, quote_revision_id,
        catalog_publication_id, catalog_version, price_policy_id, price_version, currency, tax_included, visible_to_sellers, total,
        requested_date, note, submitted_by, submitted_by_name)
    SELECT p_order.id, p_order.submission_number, p_order.project_id, p_order.sales_organization_id, p_order.manufacturing_organization_id, c.quote_revision_id,
           c.publication_id, c.catalog_version, p.purchase_policy_id, p.purchase_version, p.purchase_currency, p.purchase_tax_included, p.purchase_visible_to_sellers,
           (SELECT sum(i.purchase_price) FROM quote_revision_price_items i JOIN quote_revision_items unit USING (quote_revision_id, furniture_instance_id)
             WHERE i.quote_revision_id = c.quote_revision_id AND unit.lifecycle_status = 'active' HAVING sum(i.purchase_price) > 0),
           p_requested_date, NULLIF(btrim(p_note), ''), person.id, person.name
      FROM quote_revision_catalogs c
      JOIN quote_revision_prices p ON p.quote_revision_id = c.quote_revision_id AND p.relationship_id = c.relationship_id
      JOIN users person ON person.id = app_current_user_id()
     WHERE c.quote_revision_id = p_quote_revision_id AND c.relationship_id = p_order.relationship_id
       AND c.factory_organization_id = p_order.manufacturing_organization_id AND p.purchase_policy_id IS NOT NULL
       AND EXISTS (SELECT 1 FROM quote_revision_price_items i JOIN quote_revision_items unit USING (quote_revision_id, furniture_instance_id)
                    WHERE i.quote_revision_id = c.quote_revision_id AND unit.lifecycle_status = 'active' AND i.purchase_price IS NOT NULL);
    IF NOT FOUND THEN
        RAISE EXCEPTION 'the quote has no catalog or prices of the factory (#456)' USING ERRCODE = '23514', CONSTRAINT = 'manufacturing_orders_units';
    END IF;
    INSERT INTO manufacturing_order_items (order_id, submission_number, furniture_instance_id, sales_organization_id, manufacturing_organization_id,
        product_id, product_code, product_name, source_version, checksum, price)
    SELECT p_order.id, p_order.submission_number, unit.furniture_instance_id, p_order.sales_organization_id, p_order.manufacturing_organization_id,
           used.product_id, COALESCE(offered.product ->> 'code', ''), COALESCE(offered.product ->> 'name', ''), used.source_version, used.checksum, i.purchase_price
      FROM quote_revision_items unit
      JOIN quote_revision_catalog_items used USING (quote_revision_id, furniture_instance_id)
      JOIN quote_revision_price_items i USING (quote_revision_id, furniture_instance_id)
      JOIN catalog_publication_items offered ON offered.publication_id = used.publication_id AND offered.product_id = used.product_id
     WHERE unit.quote_revision_id = p_quote_revision_id AND unit.lifecycle_status = 'active' AND i.purchase_price IS NOT NULL;
    GET DIAGNOSTICS pinned = ROW_COUNT;
    -- Every unit, or no order.
    IF pinned <> (SELECT count(*) FROM quote_revision_items WHERE quote_revision_id = p_quote_revision_id AND lifecycle_status = 'active') THEN
        RAISE EXCEPTION 'a unit is not a priced product of the factory (#456)' USING ERRCODE = '23514', CONSTRAINT = 'manufacturing_orders_units';
    END IF;
END
$$;
REVOKE ALL ON FUNCTION pin_manufacturing_order_submission(manufacturing_orders, UUID, DATE, TEXT) FROM PUBLIC;

CREATE FUNCTION submit_manufacturing_order(p_relationship_id UUID, p_quote_revision_id UUID, p_requested_date DATE, p_note TEXT)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
    acting UUID := manufacturing_order_actor();
    work RECORD;
    created manufacturing_orders;
BEGIN
    -- A suspension either happened before or waits.
    PERFORM 1 FROM organization_relationships WHERE id = p_relationship_id FOR SHARE;
    SELECT p.id, p.manufacturing_organization_id AS factory_id INTO work
      FROM quote_revisions q JOIN projects p ON p.id = q.project_id
     WHERE q.id = p_quote_revision_id AND q.organization_id = acting AND p.sales_organization_id = acting AND p.manufacturing_organization_id <> acting;
    IF NOT FOUND
       OR NOT store_catalog_relationship_allows(p_relationship_id, acting, work.factory_id, 'quote:submit')
       OR NOT store_catalog_relationship_allows(p_relationship_id, acting, work.factory_id, 'manufacturing_order:create') THEN
        RAISE EXCEPTION 'this factory does not take orders of the project (#456)' USING ERRCODE = '42501', CONSTRAINT = 'manufacturing_orders_factory';
    END IF;
    -- The same lock as accepting a quote: the accepted one stays the accepted one.
    PERFORM pg_advisory_xact_lock(hashtextextended(work.id::text, 0));
    INSERT INTO manufacturing_orders (project_id, sales_organization_id, manufacturing_organization_id, relationship_id)
    VALUES (work.id, acting, work.factory_id, p_relationship_id) RETURNING * INTO created;
    PERFORM pin_manufacturing_order_submission(created, p_quote_revision_id, p_requested_date, p_note);
    INSERT INTO manufacturing_order_events (order_id, version, project_id, sales_organization_id, manufacturing_organization_id, submission_number,
        from_status, to_status, note, acting_organization_id, actor_user_id)
    VALUES (created.id, 1, created.project_id, acting, created.manufacturing_organization_id, 1, NULL, 'submitted', NULLIF(btrim(p_note), ''), acting, app_current_user_id());
    RETURN created.id;
END
$$;
REVOKE ALL ON FUNCTION submit_manufacturing_order(UUID, UUID, DATE, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION submit_manufacturing_order(UUID, UUID, DATE, TEXT) TO granete_app;

-- Moves an order. The quote and the date are only for answering a question.
CREATE FUNCTION move_manufacturing_order(p_order_id UUID, p_expected_version BIGINT, p_to TEXT, p_note TEXT, p_quote_revision_id UUID, p_requested_date DATE)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
    acting UUID := manufacturing_order_actor();
    current manufacturing_orders;
    mover TEXT;
    said TEXT := NULLIF(btrim(p_note), '');
BEGIN
    PERFORM 1 FROM organization_relationships r JOIN manufacturing_orders o ON o.relationship_id = r.id WHERE o.id = p_order_id FOR SHARE OF r;
    -- The same order as submitting: first the project, then the order.
    PERFORM pg_advisory_xact_lock(hashtextextended(project_id::text, 0)) FROM manufacturing_orders WHERE id = p_order_id;
    SELECT * INTO current FROM manufacturing_orders
     WHERE id = p_order_id AND acting IN (sales_organization_id, manufacturing_organization_id) FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'the manufacturing order is not authorized (#456)' USING ERRCODE = '42501', CONSTRAINT = 'manufacturing_orders_actor';
    END IF;
    IF current.version IS DISTINCT FROM p_expected_version THEN
        RAISE EXCEPTION 'the manufacturing order changed (#456)' USING ERRCODE = '23514', CONSTRAINT = 'manufacturing_orders_version';
    END IF;
    mover := manufacturing_order_mover(current.status, p_to);
    IF mover IS DISTINCT FROM (CASE acting WHEN current.manufacturing_organization_id THEN 'factory' ELSE 'store' END) THEN
        RAISE EXCEPTION 'the manufacturing order does not admit this now (#456)' USING ERRCODE = '23514', CONSTRAINT = 'manufacturing_orders_status';
    END IF;
    IF said IS NULL AND p_to IN ('clarification_required', 'rejected', 'cancelled') THEN
        RAISE EXCEPTION 'say why (#456)' USING ERRCODE = '23514', CONSTRAINT = 'manufacturing_orders_note';
    END IF;
    -- Closing an order needs nothing of the relationship; going on with it does.
    IF p_to NOT IN ('rejected', 'cancelled') AND NOT store_catalog_relationship_allows(current.relationship_id, current.sales_organization_id,
        current.manufacturing_organization_id, CASE mover WHEN 'factory' THEN 'manufacturing_order:review' ELSE 'quote:submit' END) THEN
        RAISE EXCEPTION 'the relationship does not allow it (#456)' USING ERRCODE = '42501', CONSTRAINT = 'manufacturing_orders_factory';
    END IF;
    -- The customer accepted another quote: the factory asks for it first.
    IF p_to = 'accepted' AND NOT EXISTS (
        SELECT 1 FROM manufacturing_order_submissions s JOIN quote_revisions q ON q.id = s.quote_revision_id
         WHERE s.order_id = current.id AND s.number = current.submission_number AND q.status = 'accepted') THEN
        RAISE EXCEPTION 'the quote of the order was replaced (#456)' USING ERRCODE = '23514', CONSTRAINT = 'manufacturing_orders_quote';
    END IF;
    IF (p_to = 'resubmitted') <> (p_quote_revision_id IS NOT NULL) THEN
        RAISE EXCEPTION 'an answer comes with its quote (#456)' USING ERRCODE = '23514', CONSTRAINT = 'manufacturing_orders_quote';
    END IF;
    IF p_to = 'resubmitted' THEN
        current.submission_number := current.submission_number + 1;
        PERFORM pin_manufacturing_order_submission(current, p_quote_revision_id, p_requested_date, said);
    END IF;
    UPDATE manufacturing_orders SET status = p_to, submission_number = current.submission_number, version = version + 1, updated_at = NOW() WHERE id = current.id;
    INSERT INTO manufacturing_order_events (order_id, version, project_id, sales_organization_id, manufacturing_organization_id, submission_number,
        from_status, to_status, note, acting_organization_id, actor_user_id)
    VALUES (current.id, current.version + 1, current.project_id, current.sales_organization_id, current.manufacturing_organization_id, current.submission_number,
        current.status, p_to, said, acting, app_current_user_id());
END
$$;
REVOKE ALL ON FUNCTION move_manufacturing_order(UUID, BIGINT, TEXT, TEXT, UUID, DATE) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION move_manufacturing_order(UUID, BIGINT, TEXT, TEXT, UUID, DATE) TO granete_app;

DO $$
DECLARE
    name TEXT;
BEGIN
    FOREACH name IN ARRAY ARRAY['manufacturing_orders', 'manufacturing_order_submissions', 'manufacturing_order_items', 'manufacturing_order_events'] LOOP
        EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', name);
        EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', name);
        EXECUTE format('CREATE POLICY %I ON %I FOR SELECT TO granete_app USING (app_current_organization_id() IN (sales_organization_id, manufacturing_organization_id))', name || '_read', name);
        EXECUTE format('REVOKE ALL ON %I FROM granete_app', name);
        EXECUTE format('GRANT SELECT ON %I TO granete_app', name);
    END LOOP;
END
$$;

INSERT INTO rls_policy_inventory (table_name, classification, read_scope, write_scope, rationale)
VALUES
    ('manufacturing_orders', 'explicitly-shared', 'sales-or-manufacturing-organization', 'definer-functions',
     'Orders of a store to its factory (#456): both parties read, submit_/move_manufacturing_order write'),
    ('manufacturing_order_submissions', 'explicitly-shared', 'sales-or-manufacturing-organization', 'definer-functions',
     'What the store sent, with the exact quote, catalog and purchase prices (#456); never what the store charges'),
    ('manufacturing_order_items', 'explicitly-shared', 'sales-or-manufacturing-organization', 'definer-functions',
     'Units of each submission with the published product and the purchase price (#456)'),
    ('manufacturing_order_events', 'explicitly-shared', 'sales-or-manufacturing-organization', 'definer-functions',
     'What both parties told each other about an order (#456)');
