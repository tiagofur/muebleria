-- #454: these functions return one row at most. PostgreSQL assumed a thousand
-- each, took the list of subscriptions for a query of a million rows and
-- compiled it before running it, which took seconds on a fresh connection.
ALTER FUNCTION offered_catalog_publication(UUID) ROWS 1;
ALTER FUNCTION store_catalog_publication(UUID) ROWS 1;
ALTER FUNCTION subscribed_catalog_version(UUID) ROWS 1;
