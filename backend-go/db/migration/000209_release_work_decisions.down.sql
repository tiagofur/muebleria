DROP TRIGGER IF EXISTS protect_release_work_decisions_trigger ON production_release_work_decisions;
DROP TABLE IF EXISTS production_release_work_decisions;
DROP FUNCTION IF EXISTS protect_release_work_decisions();
DELETE FROM rls_policy_inventory WHERE table_name = 'production_release_work_decisions';
