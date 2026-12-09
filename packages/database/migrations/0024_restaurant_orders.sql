CREATE FUNCTION pos.is_restaurant_business(target uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, pos, pg_temp AS $$
    SELECT EXISTS (SELECT 1 FROM businesses WHERE id = target AND lower(btrim(industry)) = 'restaurant')
$$;
REVOKE ALL ON FUNCTION pos.is_restaurant_business(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION pos.is_restaurant_business(uuid) TO pos_runtime;

CREATE TABLE pos.restaurant_tables (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id uuid NOT NULL,
    branch_id uuid NOT NULL,
    name text NOT NULL CHECK (length(name) BETWEEN 1 AND 120 AND name = btrim(name)),
    created_by uuid NOT NULL REFERENCES pos.users(id),
    UNIQUE (business_id, branch_id, id),
    FOREIGN KEY (business_id, branch_id) REFERENCES pos.branches(business_id, id)
);
CREATE UNIQUE INDEX restaurant_table_name_idx ON pos.restaurant_tables (business_id, branch_id, lower(name));

CREATE TABLE pos.restaurant_orders (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id uuid NOT NULL,
    branch_id uuid NOT NULL,
    warehouse_id uuid NOT NULL,
    table_id uuid NOT NULL,
    status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'paid', 'canceled')),
    version integer NOT NULL DEFAULT 1 CHECK (version > 0),
    created_by uuid NOT NULL REFERENCES pos.users(id),
    changed_by uuid NOT NULL REFERENCES pos.users(id),
    updated_at timestamptz NOT NULL DEFAULT now(),
    sale_id uuid,
    CHECK ((status = 'paid') = (sale_id IS NOT NULL)),
    UNIQUE (business_id, id),
    UNIQUE (business_id, sale_id),
    FOREIGN KEY (business_id, branch_id, table_id) REFERENCES pos.restaurant_tables(business_id, branch_id, id),
    FOREIGN KEY (business_id, branch_id, warehouse_id) REFERENCES pos.warehouses(business_id, branch_id, id),
    FOREIGN KEY (business_id, sale_id, warehouse_id) REFERENCES pos.sales(business_id, id, warehouse_id)
);
CREATE UNIQUE INDEX restaurant_open_order_idx ON pos.restaurant_orders (business_id, table_id) WHERE status = 'open';
CREATE INDEX restaurant_paid_order_idx ON pos.restaurant_orders (business_id, table_id, updated_at DESC, id DESC) WHERE status = 'paid';

CREATE TABLE pos.restaurant_order_items (
    business_id uuid NOT NULL,
    order_id uuid NOT NULL,
    product_id uuid NOT NULL,
    quantity numeric(18,3) NOT NULL CHECK (quantity > 0),
    PRIMARY KEY (business_id, order_id, product_id),
    FOREIGN KEY (business_id, order_id) REFERENCES pos.restaurant_orders(business_id, id),
    FOREIGN KEY (business_id, product_id) REFERENCES pos.products(business_id, id)
);

ALTER TABLE pos.restaurant_tables ENABLE ROW LEVEL SECURITY;
ALTER TABLE pos.restaurant_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE pos.restaurant_order_items ENABLE ROW LEVEL SECURITY;

CREATE POLICY restaurant_tables_read ON pos.restaurant_tables FOR SELECT TO pos_runtime USING (
    pos.is_restaurant_business(business_id) AND (
        pos.has_business_permission(business_id, 'sales.read') OR pos.has_business_permission(business_id, 'sales.write')
        OR pos.has_business_permission(business_id, 'settings.manage')
    )
);
CREATE POLICY restaurant_tables_insert ON pos.restaurant_tables FOR INSERT TO pos_runtime WITH CHECK (
    pos.is_restaurant_business(business_id) AND pos.has_business_permission(business_id, 'settings.manage')
    AND created_by = pos.context_user_id()
);
CREATE POLICY restaurant_orders_read ON pos.restaurant_orders FOR SELECT TO pos_runtime USING (
    pos.is_restaurant_business(business_id) AND (
        pos.has_business_permission(business_id, 'sales.read') OR pos.has_business_permission(business_id, 'sales.write')
    )
);
CREATE POLICY restaurant_order_items_read ON pos.restaurant_order_items FOR SELECT TO pos_runtime USING (
    pos.is_restaurant_business(business_id) AND (
        pos.has_business_permission(business_id, 'sales.read') OR pos.has_business_permission(business_id, 'sales.write')
    )
);
GRANT SELECT, INSERT ON pos.restaurant_tables TO pos_runtime;
GRANT SELECT ON pos.restaurant_orders, pos.restaurant_order_items TO pos_runtime;

CREATE FUNCTION pos.save_restaurant_order(
    target uuid, site uuid, warehouse uuid, table_key uuid, order_key uuid, expected_version integer,
    product_keys uuid[], quantities numeric[]
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pos, pg_temp AS $$
DECLARE
    actor uuid := context_user_id();
    saved uuid;
    inserted integer;
BEGIN
    IF has_business_permission(target, 'sales.write') IS NOT TRUE OR NOT is_restaurant_business(target) THEN
        RAISE EXCEPTION 'Restaurant order write is unavailable' USING ERRCODE = '42501';
    END IF;
    IF coalesce(cardinality(product_keys), 0) NOT BETWEEN 1 AND 50
       OR cardinality(product_keys) IS DISTINCT FROM cardinality(quantities)
       OR EXISTS (SELECT FROM unnest(quantities) AS q(amount) WHERE amount IS NULL OR
           amount <= 0 OR amount >= 1000000000 OR amount <> round(amount, 3)) THEN
        RAISE EXCEPTION 'Invalid order quantities' USING ERRCODE = '22023';
    END IF;
    IF order_key IS NULL AND expected_version IS NULL THEN
        INSERT INTO restaurant_orders (business_id, branch_id, warehouse_id, table_id, created_by, changed_by)
        VALUES (target, site, warehouse, table_key, actor, actor)
        ON CONFLICT (business_id, table_id) WHERE status = 'open' DO NOTHING
        RETURNING id INTO saved;
    ELSE
        UPDATE restaurant_orders SET version = version + 1, changed_by = actor, updated_at = now()
        WHERE (business_id, branch_id, warehouse_id, table_id, id, version) =
              (target, site, warehouse, table_key, order_key, expected_version) AND status = 'open'
        RETURNING id INTO saved;
    END IF;
    IF saved IS NULL THEN
        RAISE EXCEPTION 'The table order changed' USING ERRCODE = 'P0909';
    END IF;
    DELETE FROM restaurant_order_items WHERE (business_id, order_id) = (target, saved);
    INSERT INTO restaurant_order_items (business_id, order_id, product_id, quantity)
    SELECT target, saved, p.id, draft.amount
    FROM unnest(product_keys, quantities) AS draft(product_id, amount)
    JOIN products p ON (p.business_id, p.id) = (target, draft.product_id)
    WHERE p.status = 'active';
    GET DIAGNOSTICS inserted = ROW_COUNT;
    IF inserted <> cardinality(product_keys) THEN
        RAISE EXCEPTION 'An order product is unavailable' USING ERRCODE = 'P0903';
    END IF;
    INSERT INTO audit_logs (business_id, actor_id, action, entity_type, entity_id)
    VALUES (target, actor, 'hold', 'restaurant_order', saved);
    RETURN saved;
END
$$;

CREATE FUNCTION pos.cancel_restaurant_order(target uuid, order_key uuid, expected_version integer)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pos, pg_temp AS $$
BEGIN
    IF has_business_permission(target, 'sales.write') IS NOT TRUE OR NOT is_restaurant_business(target) THEN
        RAISE EXCEPTION 'Restaurant order write is unavailable' USING ERRCODE = '42501';
    END IF;
    UPDATE restaurant_orders SET status = 'canceled', version = version + 1,
        changed_by = context_user_id(), updated_at = now()
    WHERE (business_id, id, version) = (target, order_key, expected_version) AND status = 'open';
    IF NOT FOUND THEN
        RAISE EXCEPTION 'The table order changed' USING ERRCODE = 'P0909';
    END IF;
    INSERT INTO audit_logs (business_id, actor_id, action, entity_type, entity_id)
    VALUES (target, context_user_id(), 'cancel', 'restaurant_order', order_key);
END
$$;

ALTER TABLE pos.sales
    ADD COLUMN restaurant_order_id uuid,
    ADD COLUMN restaurant_order_version integer,
    ADD CHECK ((restaurant_order_id IS NULL AND restaurant_order_version IS NULL) OR
        (restaurant_order_id IS NOT NULL AND restaurant_order_version IS NOT NULL AND restaurant_order_version > 0));

CREATE FUNCTION pos.settle_restaurant_order()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pos, pg_temp AS $$
BEGIN
    IF has_business_permission(NEW.business_id, 'sales.write') IS NOT TRUE OR NOT is_restaurant_business(NEW.business_id)
       OR NEW.cashier_id IS DISTINCT FROM context_user_id() THEN
        RAISE EXCEPTION 'Restaurant order write is unavailable' USING ERRCODE = '42501';
    END IF;
    UPDATE restaurant_orders o SET status = 'paid', version = version + 1, sale_id = NEW.id,
        changed_by = context_user_id(), updated_at = now()
    WHERE (o.business_id, o.branch_id, o.warehouse_id, o.id, o.version) =
          (NEW.business_id, NEW.branch_id, NEW.warehouse_id, NEW.restaurant_order_id, NEW.restaurant_order_version)
      AND o.status = 'open';
    IF NOT FOUND THEN
        RAISE EXCEPTION 'The table order changed' USING ERRCODE = 'P0909';
    END IF;
    IF EXISTS (
        WITH draft AS (
            SELECT product_id, quantity FROM restaurant_order_items
            WHERE (business_id, order_id) = (NEW.business_id, NEW.restaurant_order_id)
        ), paid AS (
            SELECT product_id, sum(quantity) AS quantity FROM sale_items
            WHERE (business_id, sale_id) = (NEW.business_id, NEW.id) GROUP BY product_id
        )
        SELECT FROM draft FULL JOIN paid USING (product_id) WHERE draft.quantity IS DISTINCT FROM paid.quantity
    ) THEN
        RAISE EXCEPTION 'The receipt differs from the table order' USING ERRCODE = 'P0908';
    END IF;
    INSERT INTO audit_logs (business_id, actor_id, action, entity_type, entity_id, details)
    VALUES (NEW.business_id, context_user_id(), 'settle', 'restaurant_order', NEW.restaurant_order_id,
        jsonb_build_object('saleId', NEW.id));
    RETURN NULL;
END
$$;

CREATE CONSTRAINT TRIGGER restaurant_sale_settlement AFTER INSERT ON pos.sales
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.restaurant_order_id IS NOT NULL)
    EXECUTE FUNCTION pos.settle_restaurant_order();

REVOKE ALL ON FUNCTION pos.save_restaurant_order(uuid, uuid, uuid, uuid, uuid, integer, uuid[], numeric[]),
    pos.cancel_restaurant_order(uuid, uuid, integer), pos.settle_restaurant_order() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION pos.save_restaurant_order(uuid, uuid, uuid, uuid, uuid, integer, uuid[], numeric[]),
    pos.cancel_restaurant_order(uuid, uuid, integer) TO pos_runtime;
