-- #455: the price lists a factory keeps for its stores. A draft holds the
-- rules; activating it numbers the list, ties it to one exact version of the
-- catalog and freezes the costs it was calculated with. Nothing active changes
-- afterwards, so what was quoted with a list always gives the same price.

CREATE TABLE factory_price_books (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    organization_id UUID NOT NULL REFERENCES organizations(id),
    publication_id UUID NOT NULL,
    status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'retired')),
    version BIGINT CHECK (version >= 1),
    -- Optimistic concurrency of the row; `version` is the number of the list.
    revision BIGINT NOT NULL DEFAULT 1 CHECK (revision >= 1),
    name TEXT NOT NULL CHECK (btrim(name) <> '' AND char_length(name) <= 100),
    notes TEXT NOT NULL DEFAULT '' CHECK (char_length(notes) <= 1000),
    currency TEXT NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
    -- What multiplies the cost of the products without a line of their own.
    -- Without it, every product needs its line.
    factor NUMERIC(8, 4) CHECK (factor > 0 AND factor <= 100),
    -- [{product_id, factor} | {product_id, price}]
    lines JSONB NOT NULL DEFAULT '[]' CHECK (CASE jsonb_typeof(lines) WHEN 'array' THEN jsonb_array_length(lines) <= 2000 ELSE false END),
    -- NULL in a draft means "from the moment it is activated".
    effective_from TIMESTAMPTZ,
    effective_to TIMESTAMPTZ,
    basis_fingerprint TEXT,
    created_by UUID REFERENCES users(id),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    activated_by UUID REFERENCES users(id),
    activated_at TIMESTAMPTZ,
    retired_by UUID REFERENCES users(id),
    retired_at TIMESTAMPTZ,
    retire_reason TEXT CHECK (char_length(retire_reason) <= 500),
    FOREIGN KEY (publication_id, organization_id) REFERENCES catalog_publications(id, organization_id),
    UNIQUE (id, organization_id),
    CONSTRAINT factory_price_books_number UNIQUE (organization_id, version),
    CONSTRAINT factory_price_book_window CHECK (effective_to > effective_from),
    CONSTRAINT factory_price_book_frozen CHECK (
        (status = 'draft' AND version IS NULL AND basis_fingerprint IS NULL AND activated_at IS NULL)
        OR (status <> 'draft' AND version IS NOT NULL AND basis_fingerprint IS NOT NULL AND activated_at IS NOT NULL
            AND effective_from IS NOT NULL)),
    CONSTRAINT factory_price_book_retire_needs_reason CHECK (
        (status = 'retired') = (retired_at IS NOT NULL)
        AND (status = 'retired') = (btrim(COALESCE(retire_reason, '')) <> ''))
);
CREATE UNIQUE INDEX factory_price_books_one_draft ON factory_price_books (organization_id) WHERE status = 'draft';
CREATE INDEX factory_price_books_recent ON factory_price_books (organization_id, created_at DESC, id DESC);
CREATE INDEX factory_price_books_publication ON factory_price_books (publication_id);

-- The recipes and costs of the moment of activation. Factory-private: no store
-- has a way to this table, and no answer of the API carries it.
CREATE TABLE factory_price_book_bases (
    organization_id UUID NOT NULL REFERENCES organizations(id),
    price_book_id UUID NOT NULL,
    basis JSONB NOT NULL CHECK (jsonb_typeof(basis) = 'object'),
    PRIMARY KEY (organization_id, price_book_id),
    FOREIGN KEY (price_book_id, organization_id) REFERENCES factory_price_books(id, organization_id)
);

CREATE FUNCTION guard_factory_price_book()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
    IF app_session_is_runtime() AND (app_current_user_id() IS NULL
        OR app_current_support_session_id() IS NOT NULL
        OR app_current_organization_id() IS DISTINCT FROM NEW.organization_id) THEN
        RAISE EXCEPTION 'factory price book change is not authorized (#455)' USING ERRCODE = '42501';
    END IF;

    IF TG_OP = 'INSERT' THEN
        IF NOT EXISTS (SELECT 1 FROM organizations WHERE id = NEW.organization_id AND type = 'factory') THEN
            RAISE EXCEPTION 'only a factory keeps wholesale prices (#455)' USING ERRCODE = '23514';
        END IF;
        IF NEW.status <> 'draft' OR NEW.revision <> 1 THEN
            RAISE EXCEPTION 'a price book starts as a draft (#455)' USING ERRCODE = '23514';
        END IF;
        NEW.created_by := app_current_user_id();
        NEW.created_at := NOW();
        NEW.updated_at := NOW();
        NEW.activated_by := NULL;
        NEW.retired_by := NULL;
        RETURN NEW;
    END IF;

    IF NEW.revision <> OLD.revision + 1 THEN
        RAISE EXCEPTION 'price book revision must advance by 1 (#455)' USING ERRCODE = '23514';
    END IF;
    IF (NEW.id, NEW.organization_id, NEW.created_at) IS DISTINCT FROM (OLD.id, OLD.organization_id, OLD.created_at)
       OR NEW.created_by IS DISTINCT FROM OLD.created_by THEN
        RAISE EXCEPTION 'a price book keeps its origin (#455)' USING ERRCODE = '42501';
    END IF;
    IF (OLD.status, NEW.status) NOT IN (('draft', 'draft'), ('draft', 'active'), ('active', 'retired')) THEN
        RAISE EXCEPTION 'invalid price book transition (#455)' USING ERRCODE = '23514';
    END IF;
    IF OLD.status = 'active' AND (NEW.version, NEW.publication_id, NEW.name, NEW.notes, NEW.currency, NEW.factor, NEW.lines,
            NEW.effective_from, NEW.effective_to, NEW.basis_fingerprint)
       IS DISTINCT FROM (OLD.version, OLD.publication_id, OLD.name, OLD.notes, OLD.currency, OLD.factor, OLD.lines,
            OLD.effective_from, OLD.effective_to, OLD.basis_fingerprint) THEN
        RAISE EXCEPTION 'an active price book does not change (#455)' USING ERRCODE = '42501';
    END IF;
    NEW.updated_at := NOW();
    NEW.activated_by := OLD.activated_by;
    NEW.activated_at := OLD.activated_at;
    NEW.retired_by := NULL;
    NEW.retired_at := NULL;
    IF OLD.status = 'draft' AND NEW.status = 'active' THEN
        -- The lock keeps the version of the catalog from being retired meanwhile.
        PERFORM 1 FROM catalog_publications
          WHERE id = NEW.publication_id AND organization_id = NEW.organization_id AND status = 'published' FOR SHARE;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'a price book needs a version of the catalog on offer (#455)' USING ERRCODE = '23514';
        END IF;
        IF NOT EXISTS (SELECT 1 FROM factory_price_book_bases WHERE price_book_id = NEW.id AND organization_id = NEW.organization_id) THEN
            RAISE EXCEPTION 'a price book keeps the costs it was calculated with (#455)' USING ERRCODE = '23514';
        END IF;
        -- One valid rule for each published product, and none for another one.
        IF EXISTS (
            SELECT 1 FROM jsonb_to_recordset(NEW.lines) AS line(product_id UUID, factor NUMERIC, price NUMERIC)
              LEFT JOIN catalog_publication_items item ON item.publication_id = NEW.publication_id AND item.product_id = line.product_id
             GROUP BY line.product_id
            HAVING count(*) > 1 OR count(item.product_id) = 0
                OR bool_or(num_nonnulls(line.factor, line.price) <> 1 OR COALESCE(line.factor, line.price) <= 0)
        ) OR (NEW.factor IS NULL AND EXISTS (
            SELECT 1 FROM catalog_publication_items item
             WHERE item.publication_id = NEW.publication_id
               AND NOT EXISTS (SELECT 1 FROM jsonb_to_recordset(NEW.lines) AS line(product_id UUID) WHERE line.product_id = item.product_id)
        )) THEN
            RAISE EXCEPTION 'a price book has one rule for each published product (#455)' USING ERRCODE = '23514';
        END IF;
        -- Prices never apply to the past.
        NEW.effective_from := GREATEST(COALESCE(NEW.effective_from, NOW()), NOW());
        IF NEW.effective_to <= NEW.effective_from THEN
            RAISE EXCEPTION 'the validity of the price book is already over (#455)' USING ERRCODE = '23514';
        END IF;
        -- One activation of the factory at a time. Whoever read an older number
        -- runs into the unique constraint.
        PERFORM pg_advisory_xact_lock(hashtextextended('factory_price_books:' || NEW.organization_id::text, 0));
        SELECT COALESCE(MAX(version), 0) + 1 INTO NEW.version
          FROM factory_price_books WHERE organization_id = NEW.organization_id;
        NEW.activated_by := app_current_user_id();
        NEW.activated_at := NOW();
    ELSIF NEW.status = 'retired' THEN
        NEW.retired_by := app_current_user_id();
        NEW.retired_at := NOW();
    END IF;
    RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION guard_factory_price_book() FROM PUBLIC;
CREATE TRIGGER guard_factory_price_book
    BEFORE INSERT OR UPDATE ON factory_price_books
    FOR EACH ROW EXECUTE FUNCTION guard_factory_price_book();

-- The costs enter with the draft that is being activated and stay.
CREATE FUNCTION guard_factory_price_book_basis()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
    IF TG_OP <> 'INSERT' THEN
        RAISE EXCEPTION 'the costs of a price book do not change (#455)' USING ERRCODE = '42501';
    END IF;
    PERFORM 1 FROM factory_price_books
      WHERE id = NEW.price_book_id AND organization_id = NEW.organization_id AND status = 'draft'
      FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'the costs of a price book do not change (#455)' USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION guard_factory_price_book_basis() FROM PUBLIC;
CREATE TRIGGER guard_factory_price_book_basis
    BEFORE INSERT OR UPDATE OR DELETE ON factory_price_book_bases
    FOR EACH ROW EXECUTE FUNCTION guard_factory_price_book_basis();

ALTER TABLE factory_price_books ENABLE ROW LEVEL SECURITY;
ALTER TABLE factory_price_books FORCE ROW LEVEL SECURITY;
ALTER TABLE factory_price_book_bases ENABLE ROW LEVEL SECURITY;
ALTER TABLE factory_price_book_bases FORCE ROW LEVEL SECURITY;

CREATE POLICY factory_price_books_read ON factory_price_books
    FOR SELECT TO granete_app USING (organization_id = app_current_organization_id());
CREATE POLICY factory_price_books_insert ON factory_price_books
    FOR INSERT TO granete_app
    WITH CHECK (organization_id = app_current_organization_id() AND app_can_write_organization(organization_id));
CREATE POLICY factory_price_books_update ON factory_price_books
    FOR UPDATE TO granete_app
    USING (organization_id = app_current_organization_id() AND app_can_write_organization(organization_id))
    WITH CHECK (organization_id = app_current_organization_id() AND app_can_write_organization(organization_id));
CREATE POLICY factory_price_book_bases_read ON factory_price_book_bases
    FOR SELECT TO granete_app USING (organization_id = app_current_organization_id());
CREATE POLICY factory_price_book_bases_insert ON factory_price_book_bases
    FOR INSERT TO granete_app
    WITH CHECK (organization_id = app_current_organization_id() AND app_can_write_organization(organization_id));

REVOKE ALL ON factory_price_books, factory_price_book_bases FROM granete_app;
GRANT SELECT ON factory_price_books, factory_price_book_bases TO granete_app;
GRANT INSERT (organization_id, publication_id, name, notes, currency, factor, lines, effective_from, effective_to)
    ON factory_price_books TO granete_app;
GRANT UPDATE (publication_id, name, notes, currency, factor, lines, effective_from, effective_to,
    status, revision, basis_fingerprint, retire_reason) ON factory_price_books TO granete_app;
GRANT INSERT ON factory_price_book_bases TO granete_app;

INSERT INTO rls_policy_inventory (table_name, classification, read_scope, write_scope, rationale)
VALUES
    ('factory_price_books', 'tenant-owned', 'current-organization', 'current-organization-lifecycle',
     'Wholesale price lists of a factory (#455): only the factory reads them; active lists are immutable'),
    ('factory_price_book_bases', 'tenant-owned', 'current-organization', 'current-organization-insert-only',
     'Recipes and costs an active price list was calculated with (#455): factory-private, written once');
