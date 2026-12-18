-- #1832 (A4): optimistic concurrency for the project aggregate.
--
-- PUT /api/projects/{id} rewrites the whole quote aggregate (header, lines,
-- line choices, project-level choices, price snapshot). Without a version two
-- editors (two tabs, two people, SketchUp's design-quote command and the web
-- editor) silently overwrite each other: the last save wins.
--
-- aggregate_revision is the version of exactly the content that PUT writes.
-- It is bumped by the aggregate update itself and by every other writer that
-- adds or removes quote lines (AddProjectItem, the design-quote lifecycle).
-- Commands that own their own columns (commercial status, deposits, delivery
-- commitment, technical workflow, installation, floor scans of a released
-- project) do NOT bump it: the PUT restores those columns from the locked
-- stored row, so they can never be overwritten by a stale editor and must
-- not turn every later save into a false conflict.
--
-- A client that sends expected_aggregate_revision gets 412 when it is stale.
-- updated_at keeps its meaning ("anything about the project changed") for
-- lists and sorting; it is not a concurrency token.
--
-- Ownership/RLS: a column on the tenant-owned projects table; existing
-- policies and grants apply unchanged. Fresh and upgrade both start at 1.
ALTER TABLE projects
    ADD COLUMN IF NOT EXISTS aggregate_revision BIGINT NOT NULL DEFAULT 1;

ALTER TABLE projects DROP CONSTRAINT IF EXISTS projects_aggregate_revision_positive;
ALTER TABLE projects
    ADD CONSTRAINT projects_aggregate_revision_positive CHECK (aggregate_revision >= 1);
