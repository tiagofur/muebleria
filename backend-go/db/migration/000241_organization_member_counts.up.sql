-- The platform console counts the people of every workshop without reading them:
-- memberships are only open to their own workshop. Anybody else gets the count
-- of the workshops the request already works with.
CREATE FUNCTION organization_member_counts(p_organization_id UUID DEFAULT NULL)
RETURNS TABLE (organization_id UUID, members BIGINT)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
    SELECT m.organization_id, count(*)
      FROM public.memberships m
     WHERE (p_organization_id IS NULL OR m.organization_id = p_organization_id)
       AND (public.app_has_organization_access(m.organization_id)
            OR (public.app_current_organization_id() IS NULL AND public.app_current_user_is_platform_admin()))
     GROUP BY m.organization_id
$$;
REVOKE ALL ON FUNCTION organization_member_counts(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION organization_member_counts(UUID) TO granete_app;
