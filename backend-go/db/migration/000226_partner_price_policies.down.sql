DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM partner_price_policies) THEN
        RAISE EXCEPTION 'cannot roll back 000226: there are partner prices (#455)';
    END IF;
END
$$;
DROP FUNCTION store_partner_prices();
DROP TABLE partner_price_policies;
DROP FUNCTION guard_partner_price_policy();
DELETE FROM rls_policy_inventory WHERE table_name = 'partner_price_policies';
