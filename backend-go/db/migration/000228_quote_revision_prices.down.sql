DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM quote_revision_prices) THEN
        RAISE EXCEPTION 'cannot roll back 000228: there are quotes with their prices (#455)';
    END IF;
END
$$;
DROP FUNCTION quote_purchase_terms(UUID);
DROP TABLE quote_revision_price_items;
DROP TABLE quote_revision_prices;
DROP FUNCTION guard_quote_revision_price_item();
DROP FUNCTION guard_quote_revision_price();
DROP FUNCTION protect_quote_revision_price();
DELETE FROM rls_policy_inventory WHERE table_name IN ('quote_revision_prices', 'quote_revision_price_items');
