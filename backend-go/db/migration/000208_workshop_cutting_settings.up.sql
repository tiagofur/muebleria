-- #1818: the cutting machine's mounted disc (kerf) and board trims, per factory.
-- Ajustes already showed these fields but the server dropped them on save.
-- New cut plans start with them wherever the selected machine output pins
-- nothing; the defaults are the ones the screen was already showing.

ALTER TABLE workshop_settings
    ADD COLUMN IF NOT EXISTS default_saw_kerf_mm DOUBLE PRECISION NOT NULL DEFAULT 4.4,
    ADD COLUMN IF NOT EXISTS default_trim_top_mm DOUBLE PRECISION NOT NULL DEFAULT 10,
    ADD COLUMN IF NOT EXISTS default_trim_bottom_mm DOUBLE PRECISION NOT NULL DEFAULT 10,
    ADD COLUMN IF NOT EXISTS default_trim_left_mm DOUBLE PRECISION NOT NULL DEFAULT 10,
    ADD COLUMN IF NOT EXISTS default_trim_right_mm DOUBLE PRECISION NOT NULL DEFAULT 10;

ALTER TABLE workshop_settings
    DROP CONSTRAINT IF EXISTS chk_workshop_settings_cutting;
ALTER TABLE workshop_settings
    ADD CONSTRAINT chk_workshop_settings_cutting CHECK (
        default_saw_kerf_mm BETWEEN 0 AND 20
        AND default_trim_top_mm BETWEEN 0 AND 100
        AND default_trim_bottom_mm BETWEEN 0 AND 100
        AND default_trim_left_mm BETWEEN 0 AND 100
        AND default_trim_right_mm BETWEEN 0 AND 100
    );
