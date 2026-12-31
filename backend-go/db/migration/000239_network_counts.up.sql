-- #1918: totals of the workshop network for the operator's private metrics.
-- The runtime role only sees one organization at a time (RLS), so it gets the
-- totals of every workshop and nothing that names any of them. Each branch
-- runs only for its own subject.

CREATE FUNCTION network_counts(p_subject TEXT)
RETURNS TABLE (status TEXT, total BIGINT)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
    -- An active relationship past its end lets nobody do anything.
    SELECT CASE WHEN r.status = 'active' AND r.valid_to <= NOW() THEN 'expired' ELSE r.status END, count(*)
      FROM public.organization_relationships r
     WHERE p_subject = 'relationships' GROUP BY 1
    UNION ALL
    -- As the store sees it: the relationship decides, not the subscription.
    SELECT CASE
               WHEN s.status = 'ended' OR r.status = 'terminated' THEN 'ended'
               WHEN NOT public.store_catalog_relationship_allows(s.relationship_id, s.store_organization_id, s.factory_organization_id, 'catalog:consume') THEN 'suspended'
               WHEN public.store_catalog_relationship_allows(s.relationship_id, s.store_organization_id, s.factory_organization_id, 'catalog:receive_updates')
                    AND EXISTS (SELECT 1 FROM public.catalog_publications newer
                                 WHERE newer.organization_id = s.factory_organization_id AND newer.status = 'published' AND newer.version > used.version) THEN 'behind'
               ELSE 'up_to_date' END, count(*)
      FROM public.store_catalog_subscriptions s
      JOIN public.organization_relationships r ON r.id = s.relationship_id
      JOIN public.catalog_publications used ON used.id = s.current_publication_id
     WHERE p_subject = 'catalog_subscriptions' GROUP BY 1
    UNION ALL
    -- Only what one workshop sells and another one makes.
    SELECT q.status, count(*)
      FROM public.quote_revisions q
      JOIN public.projects p ON p.id = q.project_id
     WHERE p_subject = 'store_quotes' AND p.sales_organization_id <> p.manufacturing_organization_id GROUP BY 1
    UNION ALL
    SELECT o.status, count(*) FROM public.manufacturing_orders o WHERE p_subject = 'manufacturing_orders' GROUP BY 1
    UNION ALL
    SELECT o.status, count(*) FROM public.installation_orders o WHERE p_subject = 'installation_orders' GROUP BY 1
    UNION ALL
    -- Seconds since the oldest order that waits for an answer last changed.
    SELECT w.waiting_for, GREATEST(0, EXTRACT(EPOCH FROM NOW() - min(w.since)))::bigint
      FROM (
        SELECT CASE o.status WHEN 'clarification_required' THEN 'store' ELSE 'factory' END AS waiting_for, o.updated_at AS since
          FROM public.manufacturing_orders o
         WHERE p_subject = 'oldest_order_wait' AND o.status IN ('submitted', 'factory_review', 'resubmitted', 'clarification_required')
        UNION ALL
        SELECT 'installer', o.updated_at FROM public.installation_orders o WHERE p_subject = 'oldest_order_wait' AND o.status = 'assigned'
      ) w GROUP BY 1;
$$;
REVOKE ALL ON FUNCTION network_counts(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION network_counts(TEXT) TO granete_app;

-- How long the accepted invitations took since they were first sent. `within`
-- has, for each limit in seconds, how many took that long or less.
CREATE FUNCTION invitation_acceptance_times(p_limits DOUBLE PRECISION[])
RETURNS TABLE (within BIGINT[], total BIGINT, seconds DOUBLE PRECISION)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
    WITH accepted AS (
        SELECT GREATEST(0, EXTRACT(EPOCH FROM i.accepted_at - i.created_at))::double precision AS took
          FROM public.invitations i WHERE i.status = 'accepted' AND i.accepted_at IS NOT NULL
    )
    SELECT ARRAY(SELECT (SELECT count(*) FROM accepted WHERE took <= l.value)
                   FROM unnest(p_limits) WITH ORDINALITY AS l(value, position) ORDER BY l.position),
           (SELECT count(*) FROM accepted), (SELECT COALESCE(sum(took), 0) FROM accepted);
$$;
REVOKE ALL ON FUNCTION invitation_acceptance_times(DOUBLE PRECISION[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION invitation_acceptance_times(DOUBLE PRECISION[]) TO granete_app;
