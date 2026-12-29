DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM factory_price_books) THEN
        RAISE EXCEPTION 'cannot roll back 000225: there are factory price books (#455)';
    END IF;
END
$$;
DROP TABLE factory_price_book_bases;
DROP TABLE factory_price_books;
DROP FUNCTION guard_factory_price_book_basis();
DROP FUNCTION guard_factory_price_book();
DELETE FROM rls_policy_inventory WHERE table_name IN ('factory_price_books', 'factory_price_book_bases');
