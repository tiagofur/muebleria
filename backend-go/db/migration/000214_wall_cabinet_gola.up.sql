-- Wall cabinet gola (#1522, opening-front-system.md §17): a gola profile may
-- declare the `bottom` position, fitted to the front edge of the floor. Only
-- the vocabulary grows; no row changes and RLS is untouched.
ALTER TABLE opening_profiles DROP CONSTRAINT IF EXISTS opening_profiles_positions_check;
ALTER TABLE opening_profiles
    ADD CONSTRAINT opening_profiles_positions_check
        CHECK (positions <@ ARRAY['top', 'between', 'bottom']::TEXT[]);
