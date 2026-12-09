-- Vuelve a VARCHAR(50). Las elecciones por cajón (`<GRUPO>@<bahía>`) que no
-- caben se eliminan: ese cajón vuelve a seguir la elección del mueble.
DELETE FROM project_item_choices WHERE length(option_group_code) > 50;
ALTER TABLE project_item_choices
    ALTER COLUMN option_group_code TYPE VARCHAR(50);
