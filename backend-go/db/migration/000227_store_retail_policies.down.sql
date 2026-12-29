DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM store_retail_policies) THEN
        RAISE EXCEPTION 'cannot roll back 000227: there are retail prices (#455)';
    END IF;
END
$$;
DROP TABLE store_retail_policies;
DROP FUNCTION guard_store_retail_policy();
DELETE FROM rls_policy_inventory WHERE table_name = 'store_retail_policies';
