-- #461: how many workshops, memberships and invitations are in each state, for
-- the operator's private metrics. The runtime role only sees one organization
-- at a time (RLS), so it gets the totals and nothing that names anyone.

CREATE FUNCTION foundation_counts()
RETURNS TABLE (subject TEXT, status TEXT, total BIGINT)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
    SELECT 'organizations', o.status, count(*) FROM public.organizations o GROUP BY o.status
    UNION ALL
    SELECT 'memberships', m.status, count(*) FROM public.memberships m GROUP BY m.status
    UNION ALL
    SELECT 'invitations', i.status, count(*) FROM public.invitations i GROUP BY i.status;
$$;
REVOKE ALL ON FUNCTION foundation_counts() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION foundation_counts() TO granete_app;
