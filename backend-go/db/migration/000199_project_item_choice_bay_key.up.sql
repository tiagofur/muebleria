-- #1583: la elección propia de un cajón se guarda con la clave
-- `<GRUPO>@<bahía>`, y una bahía real lleva un UUID: pasa de los 50
-- caracteres de option_group_code y la cotización fallaba al guardarla.
ALTER TABLE project_item_choices
    ALTER COLUMN option_group_code TYPE VARCHAR(255);
