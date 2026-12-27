-- #682: durable receipt of every label print of one exact ProductionRelease.
-- A reprint is one more row over the same piece/unit identities: it never
-- creates business identities and never changes the release. content_sha256
-- fingerprints the frozen label content, so two receipts with the same value
-- printed the same facts.

CREATE TABLE production_release_label_prints (
    release_id UUID NOT NULL REFERENCES production_releases(id),
    print_number INT NOT NULL CHECK (print_number >= 1),
    project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    organization_id UUID NOT NULL REFERENCES organizations(id),
    kind TEXT NOT NULL CHECK (kind IN ('pieces', 'modules')),
    format TEXT NOT NULL CHECK (format IN ('pdf', 'zpl', 'thermal', 'pack')),
    label_ids TEXT[] NOT NULL CHECK (cardinality(label_ids) > 0),
    -- How many of those labels had already been printed.
    reprinted_count INT NOT NULL DEFAULT 0 CHECK (reprinted_count >= 0),
    label_schema_version INT NOT NULL CHECK (label_schema_version >= 1),
    content_sha256 TEXT NOT NULL CHECK (content_sha256 ~ '^[0-9a-f]{64}$'),
    -- Whether the release still governed the obra when it was printed.
    release_state TEXT NOT NULL CHECK (release_state IN ('current', 'superseded')),
    printed_by UUID NOT NULL REFERENCES users(id),
    printed_by_name TEXT NOT NULL DEFAULT '',
    printed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (release_id, print_number)
);
CREATE INDEX idx_release_label_prints_org_project
    ON production_release_label_prints(organization_id, project_id);

ALTER TABLE production_release_label_prints ENABLE ROW LEVEL SECURITY;
ALTER TABLE production_release_label_prints FORCE ROW LEVEL SECURITY;

CREATE POLICY release_label_prints_read ON production_release_label_prints
    FOR SELECT TO granete_app
    USING (organization_id = app_current_organization_id());

CREATE POLICY release_label_prints_insert ON production_release_label_prints
    FOR INSERT TO granete_app
    WITH CHECK (
        organization_id = app_current_organization_id()
        AND EXISTS (
            SELECT 1 FROM production_releases pr
            WHERE pr.id = release_id
              AND pr.project_id = production_release_label_prints.project_id
              AND pr.organization_id = production_release_label_prints.organization_id
        )
    );

CREATE FUNCTION protect_release_label_prints()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'release label prints are durable history (#682)';
END;
$$;
CREATE TRIGGER protect_release_label_prints_trigger
    BEFORE UPDATE OR DELETE ON production_release_label_prints
    FOR EACH ROW EXECUTE FUNCTION protect_release_label_prints();

INSERT INTO rls_policy_inventory (table_name, classification, read_scope, write_scope, rationale)
VALUES ('production_release_label_prints', 'tenant-owned', 'current-organization',
    'owner-organization-append-only', 'Print receipts of the labels of an exact release (#682); only the owner organization prints and reads them');

GRANT SELECT, INSERT ON production_release_label_prints TO granete_app;
REVOKE UPDATE, DELETE, TRUNCATE ON production_release_label_prints FROM granete_app;
