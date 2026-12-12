SET LOCAL search_path = pg_catalog, pos, pg_temp;

-- Cashier-wise sales report (Tier 2 reports pack) labels rows with the
-- cashier's name. The foundation users policy only exposes the caller's own
-- row, so a report join would drop every other cashier. Allow reading the
-- identity row of anyone who shares an active membership in the context
-- business; the definer helper avoids recursing into membership RLS.

CREATE FUNCTION pos.shares_context_business(target_user uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pos, pg_temp AS $$
    SELECT EXISTS (
        SELECT 1 FROM business_memberships
        WHERE business_id = context_business_id() AND user_id = target_user AND status = 'active'
    ) AND has_membership(context_business_id())
$$;

REVOKE ALL ON FUNCTION pos.shares_context_business(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION pos.shares_context_business(uuid) TO pos_runtime;

CREATE POLICY users_business_members ON users FOR SELECT TO pos_runtime
    USING (pos.shares_context_business(id));
