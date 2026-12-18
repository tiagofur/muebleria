ALTER TABLE projects DROP CONSTRAINT IF EXISTS projects_aggregate_revision_positive;
ALTER TABLE projects DROP COLUMN IF EXISTS aggregate_revision;
