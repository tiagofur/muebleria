-- 000214 down: styles that mount the wall cabinet's gola fall back to the
-- handle, and its profiles leave the catalog. Frozen projects keep their copy.
UPDATE grip_styles
   SET by_furniture_type = '{"superior":{"mode":"handle"}}'::jsonb,
       version = version + 1,
       updated_at = NOW()
 WHERE by_furniture_type #>> '{superior,mode}' = 'gola';

UPDATE opening_profiles
   SET positions = array_remove(positions, 'bottom'),
       active = FALSE,
       version = version + 1,
       updated_at = NOW()
 WHERE 'bottom' = ANY (positions);

ALTER TABLE opening_profiles DROP CONSTRAINT IF EXISTS opening_profiles_positions_check;
ALTER TABLE opening_profiles
    ADD CONSTRAINT opening_profiles_positions_check
        CHECK (positions <@ ARRAY['top', 'between']::TEXT[]);
