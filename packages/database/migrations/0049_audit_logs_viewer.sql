SET LOCAL search_path = pg_catalog, pos, pg_temp;

-- Activity/Audit Logs viewer (Retail v1 T1.2). audit_logs has existed since
-- the foundation migration and is written by sales, returns, journals,
-- settings saves and other workflows; this adds the read path. Reading the
-- trail is an administration function, so the row policy tightens from any
-- member to settings.manage, and the list function enforces the same
-- permission in the database (it also joins users for actor names, which
-- row security would otherwise hide).
ALTER POLICY tenant_read ON audit_logs
    USING (pos.has_business_permission(business_id, 'settings.manage'));

CREATE FUNCTION pos.list_audit_logs(scope_id uuid, from_date date, through_date date,
    actor uuid, action_filter text, entity_filter text,
    page_size integer, rows_to_skip integer) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pos, pg_temp AS $$
DECLARE
    business_zone text;
    period tstzrange;
BEGIN
    IF pos.has_business_permission(scope_id, 'settings.manage') IS DISTINCT FROM true THEN
        RAISE EXCEPTION 'Audit log access requires the settings permission' USING ERRCODE = '42501';
    END IF;
    IF from_date IS NULL OR through_date IS NULL OR NOT isfinite(from_date) OR NOT isfinite(through_date)
        OR through_date - from_date NOT BETWEEN 0 AND 365
        OR page_size IS NULL OR page_size NOT BETWEEN 1 AND 100
        OR rows_to_skip IS NULL OR rows_to_skip NOT BETWEEN 0 AND 9999900
        OR length(COALESCE(action_filter, '')) > 80 OR length(COALESCE(entity_filter, '')) > 80 THEN
        RAISE EXCEPTION 'Invalid audit log filters' USING ERRCODE = '22023';
    END IF;
    SELECT time_zone INTO STRICT business_zone FROM businesses WHERE id = scope_id;
    period := tstzrange(from_date::timestamp AT TIME ZONE business_zone,
        (through_date + 1)::timestamp AT TIME ZONE business_zone);
    RETURN (
        WITH selected AS (
            SELECT log.id, log.actor_id, actor_user.full_name AS actor_name, actor_user.email AS actor_email,
                log.action, log.entity_type, log.entity_id, log.details, log.created_at
            FROM audit_logs log
            JOIN users actor_user ON actor_user.id = log.actor_id
            WHERE log.business_id = scope_id AND period @> log.created_at
                AND (actor IS NULL OR log.actor_id = actor)
                AND (action_filter IS NULL OR log.action = action_filter)
                AND (entity_filter IS NULL OR log.entity_type = entity_filter)
        )
        SELECT jsonb_build_object(
            'total', (SELECT count(*) FROM selected),
            'items', COALESCE((
                SELECT jsonb_agg(jsonb_build_object(
                    'id', item.id, 'actorId', item.actor_id, 'actorName', item.actor_name,
                    'actorEmail', item.actor_email, 'action', item.action,
                    'entityType', item.entity_type, 'entityId', item.entity_id,
                    'details', item.details, 'createdAt', item.created_at)
                    ORDER BY item.created_at DESC, item.id DESC)
                FROM (SELECT * FROM selected ORDER BY created_at DESC, id DESC
                      LIMIT page_size OFFSET rows_to_skip) item
            ), '[]'::jsonb),
            'actors', COALESCE((
                SELECT jsonb_agg(jsonb_build_object('id', actor_row.id, 'name', actor_row.full_name,
                    'email', actor_row.email) ORDER BY actor_row.email)
                FROM (SELECT DISTINCT actor_user.id, actor_user.full_name, actor_user.email
                      FROM audit_logs log JOIN users actor_user ON actor_user.id = log.actor_id
                      WHERE log.business_id = scope_id) actor_row
            ), '[]'::jsonb),
            'actions', COALESCE((
                SELECT jsonb_agg(action ORDER BY action)
                FROM (SELECT DISTINCT action FROM audit_logs WHERE business_id = scope_id) distinct_action
            ), '[]'::jsonb),
            'entityTypes', COALESCE((
                SELECT jsonb_agg(entity_type ORDER BY entity_type)
                FROM (SELECT DISTINCT entity_type FROM audit_logs WHERE business_id = scope_id) distinct_entity
            ), '[]'::jsonb)
        )
    );
END;
$$;
REVOKE ALL ON FUNCTION list_audit_logs(uuid, date, date, uuid, text, text, integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION list_audit_logs(uuid, date, date, uuid, text, text, integer, integer) TO pos_runtime;
