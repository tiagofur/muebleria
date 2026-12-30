-- What the installers recorded stays in the project.
DROP FUNCTION install_installation_units(UUID, TEXT[]);
DROP FUNCTION save_installation_work(UUID, JSONB, JSONB);
DROP FUNCTION open_installation_work(UUID, BOOLEAN);
DROP FUNCTION installation_work_order(UUID, BOOLEAN);
