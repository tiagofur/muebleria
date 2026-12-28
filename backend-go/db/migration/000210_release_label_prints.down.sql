DROP TRIGGER IF EXISTS protect_release_label_prints_trigger ON production_release_label_prints;
DROP TABLE IF EXISTS production_release_label_prints;
DROP FUNCTION IF EXISTS protect_release_label_prints();
DELETE FROM rls_policy_inventory WHERE table_name = 'production_release_label_prints';
DROP FUNCTION IF EXISTS release_label_snapshot(uuid, uuid);
DROP FUNCTION IF EXISTS app_manufactures_project(uuid);
