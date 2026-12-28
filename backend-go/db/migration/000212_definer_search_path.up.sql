-- #461: every SECURITY DEFINER function looks for its tables in the schemas of
-- the application first and in the session's temporary one last. PostgreSQL
-- puts the temporary schema first when the path does not name it (see "Writing
-- SECURITY DEFINER Functions Safely" in its manual). 000146 already did this.
--
-- TestDefinerFunctionsSearchTemporaryObjectsLast covers the ones to come.

DO $$
DECLARE
    f RECORD;
    v_path TEXT;
BEGIN
    FOR f IN
        SELECT p.oid::regprocedure AS signature, p.proconfig
          FROM pg_proc p
         WHERE p.prosecdef AND p.pronamespace = 'public'::regnamespace
    LOOP
        SELECT substr(setting, length('search_path=') + 1) INTO v_path
          FROM unnest(f.proconfig) AS setting
         WHERE setting LIKE 'search_path=%';
        IF v_path IS NULL THEN
            v_path := 'pg_catalog, public';
        END IF;
        IF v_path !~ '\mpg_temp\M' THEN
            EXECUTE format('ALTER FUNCTION %s SET search_path = %s, pg_temp', f.signature, v_path);
        END IF;
    END LOOP;
END
$$;
