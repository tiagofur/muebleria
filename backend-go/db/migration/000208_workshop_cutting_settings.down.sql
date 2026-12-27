ALTER TABLE workshop_settings DROP CONSTRAINT IF EXISTS chk_workshop_settings_cutting;
ALTER TABLE workshop_settings
    DROP COLUMN IF EXISTS default_saw_kerf_mm,
    DROP COLUMN IF EXISTS default_trim_top_mm,
    DROP COLUMN IF EXISTS default_trim_bottom_mm,
    DROP COLUMN IF EXISTS default_trim_left_mm,
    DROP COLUMN IF EXISTS default_trim_right_mm;
