CREATE TABLE pos.kitchen_stations (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id uuid NOT NULL,
    branch_id uuid NOT NULL,
    name text NOT NULL CHECK (length(name) BETWEEN 1 AND 120 AND name = btrim(name)),
    created_by uuid NOT NULL REFERENCES pos.users(id),
    UNIQUE (business_id, branch_id, id),
    FOREIGN KEY (business_id, branch_id) REFERENCES pos.branches(business_id, id)
);
CREATE UNIQUE INDEX kitchen_station_name_idx ON pos.kitchen_stations (business_id, branch_id, lower(name));

CREATE TABLE pos.kitchen_tickets (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id uuid NOT NULL,
    branch_id uuid NOT NULL,
    station_id uuid NOT NULL,
    order_id uuid NOT NULL,
    order_version integer NOT NULL CHECK (order_version > 0),
    table_name text NOT NULL,
    items jsonb NOT NULL CHECK (jsonb_typeof(items) = 'array' AND jsonb_array_length(items) BETWEEN 1 AND 50),
    status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'preparing', 'ready', 'served', 'superseded', 'canceled')),
    created_by uuid NOT NULL REFERENCES pos.users(id),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (business_id, order_id, order_version),
    FOREIGN KEY (business_id, order_id) REFERENCES pos.restaurant_orders(business_id, id),
    FOREIGN KEY (business_id, branch_id, station_id) REFERENCES pos.kitchen_stations(business_id, branch_id, id)
);
CREATE INDEX kitchen_tickets_board_idx ON pos.kitchen_tickets (business_id, branch_id, updated_at DESC, id DESC);
CREATE UNIQUE INDEX kitchen_active_order_idx ON pos.kitchen_tickets (business_id, order_id)
    WHERE status IN ('queued', 'preparing', 'ready');

ALTER TABLE pos.kitchen_stations ENABLE ROW LEVEL SECURITY;
ALTER TABLE pos.kitchen_tickets ENABLE ROW LEVEL SECURITY;
CREATE POLICY kitchen_stations_read ON pos.kitchen_stations FOR SELECT TO pos_runtime USING (
    pos.is_restaurant_business(business_id) AND (pos.has_business_permission(business_id, 'sales.read')
        OR pos.has_business_permission(business_id, 'sales.write') OR pos.has_business_permission(business_id, 'settings.manage'))
);
CREATE POLICY kitchen_station_insert ON pos.kitchen_stations FOR INSERT TO pos_runtime WITH CHECK (
    pos.is_restaurant_business(business_id) AND pos.has_business_permission(business_id, 'settings.manage')
        AND created_by = pos.context_user_id()
);
CREATE POLICY kitchen_tickets_read ON pos.kitchen_tickets FOR SELECT TO pos_runtime USING (
    pos.is_restaurant_business(business_id) AND (pos.has_business_permission(business_id, 'sales.read')
        OR pos.has_business_permission(business_id, 'sales.write'))
);
GRANT SELECT, INSERT ON pos.kitchen_stations TO pos_runtime;
GRANT SELECT ON pos.kitchen_tickets TO pos_runtime;

CREATE FUNCTION pos.send_kitchen_ticket(target uuid, order_key uuid, expected_version integer, station_key uuid)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pos, pg_temp AS $$
DECLARE
    draft restaurant_orders%ROWTYPE;
    previous kitchen_tickets%ROWTYPE;
    sent uuid;
BEGIN
    IF has_business_permission(target, 'sales.write') IS NOT TRUE OR NOT is_restaurant_business(target) THEN
        RAISE EXCEPTION 'Kitchen dispatch is unavailable' USING ERRCODE = '42501';
    END IF;
    SELECT * INTO draft FROM restaurant_orders WHERE (business_id, id) = (target, order_key) FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Table order unavailable' USING ERRCODE = 'P0924';
    END IF;
    IF NOT EXISTS (
        SELECT FROM kitchen_stations WHERE (business_id, branch_id, id) = (target, draft.branch_id, station_key)
    ) THEN
        RAISE EXCEPTION 'Kitchen station unavailable' USING ERRCODE = 'P0924';
    END IF;
    SELECT * INTO previous FROM kitchen_tickets
    WHERE (business_id, order_id, order_version) = (target, order_key, expected_version);
    IF FOUND THEN
        IF previous.station_id IS DISTINCT FROM station_key THEN
            RAISE EXCEPTION 'Order already dispatched to another station' USING ERRCODE = 'P0928';
        END IF;
        RETURN previous.id;
    END IF;
    IF draft.status <> 'open' OR draft.version IS DISTINCT FROM expected_version THEN
        RAISE EXCEPTION 'The table order changed' USING ERRCODE = 'P0909';
    END IF;
    INSERT INTO kitchen_tickets (business_id, branch_id, station_id, order_id, order_version, table_name, items, created_by)
    SELECT target, draft.branch_id, station_key, draft.id, draft.version, t.name,
        jsonb_agg(jsonb_build_object('productId', p.id, 'name', p.name, 'quantity', i.quantity::text) ORDER BY p.name, p.id),
        context_user_id()
    FROM restaurant_tables t
    JOIN restaurant_order_items i ON (i.business_id, i.order_id) = (t.business_id, draft.id)
    JOIN products p ON (p.business_id, p.id) = (i.business_id, i.product_id)
    WHERE (t.business_id, t.branch_id, t.id) = (target, draft.branch_id, draft.table_id)
    GROUP BY t.name
    RETURNING id INTO sent;
    IF sent IS NULL THEN
        RAISE EXCEPTION 'The table order changed' USING ERRCODE = 'P0909';
    END IF;
    INSERT INTO audit_logs (business_id, actor_id, action, entity_type, entity_id, details)
    VALUES (target, context_user_id(), 'dispatch', 'kitchen_ticket', sent, jsonb_build_object('orderVersion', draft.version));
    RETURN sent;
END
$$;

CREATE FUNCTION pos.advance_kitchen_ticket(target uuid, ticket_key uuid, expected text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pos, pg_temp AS $$
DECLARE
    next_status text;
BEGIN
    IF has_business_permission(target, 'sales.write') IS NOT TRUE OR NOT is_restaurant_business(target) THEN
        RAISE EXCEPTION 'Kitchen update is unavailable' USING ERRCODE = '42501';
    END IF;
    next_status := CASE expected WHEN 'queued' THEN 'preparing' WHEN 'preparing' THEN 'ready' WHEN 'ready' THEN 'served' END;
    IF next_status IS NULL THEN
        RAISE EXCEPTION 'Invalid kitchen transition' USING ERRCODE = '22023';
    END IF;
    UPDATE kitchen_tickets SET status = next_status, updated_at = now()
    WHERE (business_id, id, status) = (target, ticket_key, expected);
    IF NOT FOUND THEN
        RAISE EXCEPTION 'The kitchen ticket changed' USING ERRCODE = 'P0929';
    END IF;
    INSERT INTO audit_logs (business_id, actor_id, action, entity_type, entity_id, details)
    VALUES (target, context_user_id(), next_status, 'kitchen_ticket', ticket_key, jsonb_build_object('previousStatus', expected));
END
$$;

CREATE FUNCTION pos.update_kitchen_after_order_change()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pos, pg_temp AS $$
BEGIN
    IF NEW.status IN ('open', 'canceled') AND NEW.version <> OLD.version THEN
        WITH changed AS (
            UPDATE kitchen_tickets SET status = CASE WHEN NEW.status = 'canceled' THEN 'canceled' ELSE 'superseded' END,
                updated_at = now()
            WHERE (business_id, order_id) = (NEW.business_id, NEW.id)
                AND status IN ('queued', 'preparing', 'ready')
            RETURNING id, status
        )
        INSERT INTO audit_logs (business_id, actor_id, action, entity_type, entity_id)
        SELECT NEW.business_id, NEW.changed_by, status, 'kitchen_ticket', id FROM changed;
    END IF;
    RETURN NULL;
END
$$;
CREATE TRIGGER kitchen_tracks_table_order AFTER UPDATE OF status, version ON pos.restaurant_orders
    FOR EACH ROW EXECUTE FUNCTION pos.update_kitchen_after_order_change();

CREATE FUNCTION pos.transfer_restaurant_order(target uuid, order_key uuid, expected_version integer, destination uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pos, pg_temp AS $$
DECLARE
    draft restaurant_orders%ROWTYPE;
BEGIN
    IF has_business_permission(target, 'sales.write') IS NOT TRUE OR NOT is_restaurant_business(target) THEN
        RAISE EXCEPTION 'Restaurant order transfer is unavailable' USING ERRCODE = '42501';
    END IF;
    SELECT * INTO draft FROM restaurant_orders WHERE (business_id, id) = (target, order_key) FOR UPDATE;
    IF NOT FOUND OR draft.status <> 'open' OR draft.version IS DISTINCT FROM expected_version THEN
        RAISE EXCEPTION 'The table order changed' USING ERRCODE = 'P0909';
    END IF;
    IF draft.table_id = destination OR NOT EXISTS (
        SELECT FROM restaurant_tables WHERE (business_id, branch_id, id) = (target, draft.branch_id, destination)
    ) THEN
        RAISE EXCEPTION 'Choose another table in the same branch' USING ERRCODE = '22023';
    END IF;
    BEGIN
        UPDATE restaurant_orders SET table_id = destination, version = version + 1,
            changed_by = context_user_id(), updated_at = now()
        WHERE (business_id, id) = (target, order_key);
    EXCEPTION WHEN unique_violation THEN
        RAISE EXCEPTION 'The destination table already has an order' USING ERRCODE = 'P0927';
    END;
    INSERT INTO audit_logs (business_id, actor_id, action, entity_type, entity_id, details)
    VALUES (target, context_user_id(), 'transfer', 'restaurant_order', order_key,
        jsonb_build_object('fromTableId', draft.table_id, 'toTableId', destination));
END
$$;

REVOKE ALL ON FUNCTION pos.send_kitchen_ticket(uuid, uuid, integer, uuid),
    pos.advance_kitchen_ticket(uuid, uuid, text), pos.update_kitchen_after_order_change(),
    pos.transfer_restaurant_order(uuid, uuid, integer, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION pos.send_kitchen_ticket(uuid, uuid, integer, uuid),
    pos.advance_kitchen_ticket(uuid, uuid, text), pos.transfer_restaurant_order(uuid, uuid, integer, uuid) TO pos_runtime;
