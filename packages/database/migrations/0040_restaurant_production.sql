SET LOCAL search_path = pg_catalog, pos, pg_temp;

CREATE TABLE pos.restaurant_production_orders (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id uuid NOT NULL,
    warehouse_id uuid NOT NULL,
    product_id uuid NOT NULL,
    recipe_version integer NOT NULL CHECK (recipe_version > 0),
    client_id uuid NOT NULL,
    scheduled_date date NOT NULL,
    planned_quantity numeric(18,3) NOT NULL CHECK (planned_quantity BETWEEN 1 AND 999999999 AND planned_quantity = trunc(planned_quantity)),
    actual_quantity numeric(18,3) CHECK (actual_quantity BETWEEN 1 AND 999999999 AND actual_quantity = trunc(actual_quantity)),
    status text NOT NULL DEFAULT 'planned' CHECK (status IN ('planned', 'posted', 'canceled')),
    created_by uuid NOT NULL REFERENCES users(id),
    created_at timestamptz NOT NULL DEFAULT now(),
    resolved_by uuid REFERENCES users(id),
    resolved_at timestamptz,
    UNIQUE (business_id, id, warehouse_id),
    UNIQUE (business_id, client_id),
    FOREIGN KEY (business_id, warehouse_id) REFERENCES warehouses(business_id, id),
    FOREIGN KEY (business_id, product_id) REFERENCES restaurant_recipes(business_id, product_id),
    CHECK ((status = 'posted') = (actual_quantity IS NOT NULL)),
    CHECK ((status = 'planned' AND num_nonnulls(resolved_by, resolved_at) = 0)
        OR (status <> 'planned' AND num_nonnulls(resolved_by, resolved_at) = 2))
);

CREATE INDEX restaurant_production_order_listing ON restaurant_production_orders (business_id, warehouse_id, scheduled_date DESC, id DESC);
CREATE INDEX restaurant_production_open ON restaurant_production_orders (business_id) WHERE status = 'planned';

ALTER TABLE restaurant_production_orders ENABLE ROW LEVEL SECURITY;
CREATE POLICY restaurant_production_read ON restaurant_production_orders FOR SELECT TO pos_runtime
    USING (pos.has_business_permission(business_id, 'inventory.read'));
GRANT SELECT ON restaurant_production_orders TO pos_runtime;

ALTER POLICY restaurant_recipe_read ON restaurant_recipes USING (pos.is_restaurant_business(business_id)
    AND (pos.has_business_permission(business_id, 'products.read') OR pos.has_business_permission(business_id, 'sales.read')
         OR pos.has_business_permission(business_id, 'sales.write') OR pos.has_business_permission(business_id, 'inventory.read')));

ALTER TABLE restaurant_recipe_batches ALTER COLUMN sale_command DROP NOT NULL,
    ADD COLUMN production_order_id uuid,
    ADD CHECK (num_nonnulls(sale_command, production_order_id) = 1),
    ADD UNIQUE (business_id, production_order_id),
    ADD FOREIGN KEY (business_id, production_order_id, warehouse_id)
        REFERENCES restaurant_production_orders(business_id, id, warehouse_id);

CREATE TRIGGER industry_production_orders BEFORE INSERT ON restaurant_production_orders
    FOR EACH ROW EXECUTE FUNCTION require_industry_dependency('restaurant');

CREATE FUNCTION pos.preserve_restaurant_production_access() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pos, pg_temp AS $$
BEGIN
    IF 'restaurant' = ANY(coalesce(business_enabled_modules(OLD.id), '{}'::text[]))
        AND NOT EXISTS (SELECT FROM industry_presets p WHERE p.code = industry_preset_key(NEW.industry) AND p.module_code = 'restaurant')
        AND NOT ('restaurant' = ANY(coalesce(NEW.industry_modules, '{}'::text[])))
        AND EXISTS (SELECT FROM restaurant_production_orders WHERE business_id = OLD.id AND status = 'planned') THEN
        RAISE EXCEPTION 'Finish or cancel planned production orders first' USING ERRCODE = 'P0503';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER industry_production_access BEFORE UPDATE OF industry, industry_modules ON businesses
    FOR EACH ROW EXECUTE FUNCTION preserve_restaurant_production_access();

CREATE OR REPLACE FUNCTION pos.check_restaurant_recipe_batch() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pos, pg_temp AS $$
BEGIN
    IF (NEW.sale_command IS NOT NULL AND NOT EXISTS (
        SELECT FROM sales s JOIN sale_items i ON (i.business_id, i.sale_id) = (s.business_id, s.id)
        WHERE (s.business_id, s.client_id, s.warehouse_id, s.cashier_id, i.product_id) =
              (NEW.business_id, NEW.sale_command, NEW.warehouse_id, NEW.created_by, NEW.product_id)
          AND i.quantity >= NEW.quantity
    )) OR (NEW.production_order_id IS NOT NULL AND NOT EXISTS (
        SELECT FROM restaurant_production_orders o
        WHERE (o.business_id, o.id, o.warehouse_id, o.product_id, o.recipe_version, o.resolved_by, o.actual_quantity) =
            (NEW.business_id, NEW.production_order_id, NEW.warehouse_id, NEW.product_id, NEW.recipe_version, NEW.created_by, NEW.quantity)
            AND o.status = 'posted'
    )) OR NOT EXISTS (
        SELECT FROM inventory_movements m
        WHERE (m.business_id, m.recipe_batch_id, m.product_id) = (NEW.business_id, NEW.id, NEW.product_id)
            AND m.movement_type = 'recipe_prepare' AND m.quantity_delta = NEW.quantity
    ) OR (SELECT sum(m.value_delta_minor) FROM inventory_movements m WHERE (m.business_id, m.recipe_batch_id) = (NEW.business_id, NEW.id))
            IS DISTINCT FROM 0::numeric THEN
        RAISE EXCEPTION 'Recipe preparation must balance and belong to a sale or posted production order' USING ERRCODE = '23514';
    END IF;
    RETURN NULL;
END;
$$;

CREATE FUNCTION pos.check_restaurant_production_posting() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pos, pg_temp AS $$
BEGIN
    IF NOT EXISTS (SELECT FROM restaurant_recipe_batches b
        WHERE (b.business_id, b.production_order_id) = (NEW.business_id, NEW.id)) THEN
        RAISE EXCEPTION 'Posted production order requires its preparation batch' USING ERRCODE = '23514';
    END IF;
    RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER restaurant_production_posting AFTER UPDATE ON restaurant_production_orders
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.status = 'posted')
    EXECUTE FUNCTION check_restaurant_production_posting();

CREATE FUNCTION pos.lock_recipe_stock_products(scope_id uuid, targets uuid[]) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, pos, pg_temp AS $$
DECLARE product_lock uuid;
BEGIN
    FOR product_lock IN
        SELECT unnest(targets) UNION
        SELECT l.ingredient_id FROM restaurant_recipe_lines l WHERE l.business_id = scope_id AND l.product_id = ANY(targets)
        ORDER BY 1
    LOOP
        PERFORM pg_advisory_xact_lock(hashtextextended('pos:' || scope_id || ':product:' || product_lock, 0));
    END LOOP;
END;
$$;

-- Both callers hold the recipe lock and ordered product locks before posting.
CREATE FUNCTION pos.post_recipe_stock(scope_id uuid, warehouse uuid, batch uuid, output_id uuid,
    planned_quantity numeric, prepared_quantity numeric) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, pos, pg_temp AS $$
DECLARE
    actor uuid := context_user_id();
    ingredient record;
    prior inventory_balances%ROWTYPE;
    movement uuid;
    needed numeric;
    cost bigint;
    batch_value bigint;
BEGIN
    batch_value := 0;

    FOR ingredient IN
        SELECT l.ingredient_id, l.quantity, p.name, p.status FROM restaurant_recipe_lines l
        JOIN products p ON (p.business_id, p.id) = (l.business_id, l.ingredient_id)
        WHERE (l.business_id, l.product_id) = (scope_id, output_id) ORDER BY l.ingredient_id
    LOOP
        needed := planned_quantity * ingredient.quantity;
        SELECT * INTO prior FROM inventory_balances b
        WHERE (b.business_id, b.warehouse_id, b.product_id) = (scope_id, warehouse, ingredient.ingredient_id) FOR UPDATE;
        IF ingredient.status <> 'active' OR prior.quantity IS NULL
            OR needed > recipe_usable_stock(scope_id, warehouse, ingredient.ingredient_id, true) THEN
            RAISE EXCEPTION 'Insufficient eligible ingredient stock for %', ingredient.name USING ERRCODE = 'P0493';
        END IF;
        cost := div(2 * prior.value_minor::numeric * needed + prior.quantity, 2 * prior.quantity);
        batch_value := batch_value + cost;
        UPDATE inventory_balances b SET quantity = quantity - needed, value_minor = value_minor - cost, updated_at = now()
        WHERE (b.business_id, b.warehouse_id, b.product_id) = (scope_id, warehouse, ingredient.ingredient_id);
        INSERT INTO inventory_movements (business_id, warehouse_id, product_id, movement_type, quantity_delta,
            unit_cost_minor, value_delta_minor, created_by, recipe_batch_id)
        VALUES (scope_id, warehouse, ingredient.ingredient_id, 'recipe_consume', -needed,
            round(prior.value_minor::numeric / prior.quantity), -cost, actor, batch) RETURNING id INTO movement;
        INSERT INTO stock_tag_movements (business_id, movement_id, product_id, tag_id, quantity_delta)
        SELECT scope_id, movement, ingredient.ingredient_id, tag_id, -least(quantity, needed - allocated)
        FROM (
            SELECT t.id AS tag_id, b.quantity,
                coalesce(sum(b.quantity) OVER (ORDER BY t.expires_on NULLS LAST, t.id ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0) AS allocated
            FROM stock_tag_balances b JOIN stock_tags t ON (t.business_id, t.product_id, t.id) = (b.business_id, b.product_id, b.tag_id)
            JOIN businesses tenant ON tenant.id = b.business_id
            WHERE (b.business_id, b.warehouse_id, b.product_id) = (scope_id, warehouse, ingredient.ingredient_id)
                AND b.quantity > 0 AND t.kind = 'batch'
                AND (t.expires_on IS NULL OR t.expires_on >= (now() AT TIME ZONE tenant.time_zone)::date)
        ) eligible WHERE allocated < needed;
    END LOOP;

    INSERT INTO inventory_balances AS b (business_id, warehouse_id, product_id, quantity, value_minor)
    VALUES (scope_id, warehouse, output_id, prepared_quantity, batch_value)
    ON CONFLICT (business_id, warehouse_id, product_id) DO UPDATE
        SET quantity = b.quantity + EXCLUDED.quantity, value_minor = b.value_minor + EXCLUDED.value_minor, updated_at = now();
    INSERT INTO inventory_movements (business_id, warehouse_id, product_id, movement_type, quantity_delta,
        unit_cost_minor, value_delta_minor, created_by, recipe_batch_id)
    VALUES (scope_id, warehouse, output_id, 'recipe_prepare', prepared_quantity,
        round(batch_value::numeric / prepared_quantity), batch_value, actor, batch);
END;
$$;

CREATE OR REPLACE FUNCTION pos.prepare_sale_recipe_stock(scope_id uuid, warehouse uuid, command uuid,
    targets uuid[], amounts numeric[], offline boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pos, pg_temp AS $$
DECLARE
    actor uuid := context_user_id();
    output record;
    batch uuid;
    prep_quantity numeric;
BEGIN
    IF pos.has_business_permission(scope_id, 'sales.write') IS NOT TRUE THEN
        RAISE EXCEPTION 'Sales write permission required' USING ERRCODE = '42501';
    END IF;
    IF NOT pos.is_restaurant_business(scope_id) THEN RETURN; END IF;
    PERFORM pg_advisory_xact_lock_shared(hashtextextended('pos:' || scope_id || ':recipes', 0));
    IF NOT EXISTS (SELECT FROM restaurant_recipes WHERE business_id = scope_id AND product_id = ANY(targets) AND active) THEN
        RETURN;
    END IF;
    IF offline IS DISTINCT FROM false THEN
        RAISE EXCEPTION 'Recipe checkout needs a connection' USING ERRCODE = 'P0494';
    END IF;
    IF command IS NULL OR cardinality(targets) IS DISTINCT FROM cardinality(amounts)
        OR cardinality(targets) NOT BETWEEN 1 AND 100 OR array_position(targets, NULL) IS NOT NULL
        OR (SELECT count(DISTINCT target) FROM unnest(targets) target) <> cardinality(targets)
        OR EXISTS (SELECT FROM unnest(amounts) q WHERE q IS NULL OR q NOT BETWEEN 0.001 AND 999999999.999)
        OR EXISTS (SELECT FROM sales s WHERE (s.business_id, s.client_id) = (scope_id, command))
        OR NOT EXISTS (SELECT FROM warehouses w WHERE (w.business_id, w.id) = (scope_id, warehouse)) THEN
        RAISE EXCEPTION 'Invalid recipe preparation command' USING ERRCODE = '22023';
    END IF;

    PERFORM lock_recipe_stock_products(scope_id, targets);

    FOR output IN
        SELECT r.product_id, r.version, t.quantity, p.status
        FROM unnest(targets, amounts) AS t(id, quantity) JOIN restaurant_recipes r ON (r.business_id, r.product_id) = (scope_id, t.id)
        JOIN products p ON (p.business_id, p.id) = (r.business_id, r.product_id)
        WHERE r.active ORDER BY r.product_id
    LOOP
        IF output.status <> 'active' OR output.quantity <> trunc(output.quantity) THEN
            RAISE EXCEPTION 'Recipe items require whole quantities' USING ERRCODE = 'P0492';
        END IF;
        prep_quantity := output.quantity - trunc(recipe_usable_stock(scope_id, warehouse, output.product_id, false));
        IF prep_quantity <= 0 THEN CONTINUE; END IF;

        INSERT INTO restaurant_recipe_batches (business_id, warehouse_id, product_id, recipe_version, sale_command, quantity, created_by)
        VALUES (scope_id, warehouse, output.product_id, output.version, command, prep_quantity, actor) RETURNING id INTO batch;
        PERFORM post_recipe_stock(scope_id, warehouse, batch, output.product_id, prep_quantity, prep_quantity);
    END LOOP;
END;
$$;

CREATE FUNCTION pos.plan_restaurant_production(scope_id uuid, warehouse uuid, output_id uuid,
    revision integer, planned numeric, scheduled date, command uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pos, pg_temp AS $$
DECLARE
    actor uuid := context_user_id();
    existing restaurant_production_orders%ROWTYPE;
    order_id uuid;
BEGIN
    IF pos.has_business_permission(scope_id, 'inventory.read') IS NOT TRUE
        OR pos.has_business_permission(scope_id, 'inventory.write') IS NOT TRUE
        OR NOT pos.is_restaurant_business(scope_id) THEN
        RAISE EXCEPTION 'Restaurant inventory read and write permissions required' USING ERRCODE = '42501';
    END IF;
    IF command IS NULL OR revision IS NULL OR planned IS NULL OR planned NOT BETWEEN 1 AND 999999999
        OR planned <> trunc(planned) OR scheduled IS NULL OR scheduled NOT BETWEEN DATE '0001-01-01' AND DATE '9999-12-31' THEN
        RAISE EXCEPTION 'Invalid production plan' USING ERRCODE = '22023';
    END IF;

    PERFORM pg_advisory_xact_lock(hashtextextended('pos:' || scope_id || ':production:' || command, 0));
    SELECT * INTO existing FROM restaurant_production_orders WHERE (business_id, client_id) = (scope_id, command);
    IF FOUND THEN
        IF (existing.created_by, existing.warehouse_id, existing.product_id, existing.recipe_version, existing.planned_quantity, existing.scheduled_date)
            IS DISTINCT FROM (actor, warehouse, output_id, revision, planned, scheduled) THEN
            RAISE EXCEPTION 'Production command already recorded with different details' USING ERRCODE = 'P0512';
        END IF;
        RETURN existing.id;
    END IF;

    PERFORM pg_advisory_xact_lock_shared(hashtextextended('pos:' || scope_id || ':recipes', 0));
    IF NOT EXISTS (SELECT FROM restaurant_recipes r JOIN products p ON (p.business_id, p.id) = (r.business_id, r.product_id)
        WHERE (r.business_id, r.product_id, r.version) = (scope_id, output_id, revision) AND r.active AND p.status = 'active') THEN
        RAISE EXCEPTION 'The recipe has changed or is unavailable' USING ERRCODE = 'P0491';
    END IF;

    INSERT INTO restaurant_production_orders (business_id, warehouse_id, product_id, recipe_version,
        client_id, scheduled_date, planned_quantity, created_by)
    VALUES (scope_id, warehouse, output_id, revision, command, scheduled, planned, actor) RETURNING id INTO order_id;
    INSERT INTO audit_logs (business_id, actor_id, action, entity_type, entity_id)
    VALUES (scope_id, actor, 'plan', 'restaurant_production_order', order_id);
    RETURN order_id;
END;
$$;

CREATE FUNCTION pos.finish_restaurant_production(scope_id uuid, target_id uuid, actual numeric, cancel boolean)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pos, pg_temp AS $$
DECLARE
    actor uuid := context_user_id();
    production restaurant_production_orders%ROWTYPE;
    batch uuid;
    next_status text;
BEGIN
    IF pos.has_business_permission(scope_id, 'inventory.read') IS NOT TRUE
        OR pos.has_business_permission(scope_id, 'inventory.write') IS NOT TRUE
        OR NOT pos.is_restaurant_business(scope_id) THEN
        RAISE EXCEPTION 'Restaurant inventory read and write permissions required' USING ERRCODE = '42501';
    END IF;
    IF cancel IS NULL OR (cancel AND actual IS NOT NULL)
        OR (NOT cancel AND (actual IS NULL OR actual NOT BETWEEN 1 AND 999999999 OR actual <> trunc(actual))) THEN
        RAISE EXCEPTION 'Invalid production yield' USING ERRCODE = '22023';
    END IF;

    SELECT * INTO production FROM restaurant_production_orders
    WHERE (business_id, id) = (scope_id, target_id) FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Production order not found' USING ERRCODE = 'P0510'; END IF;
    next_status := CASE WHEN cancel THEN 'canceled' ELSE 'posted' END;
    IF production.status <> 'planned' THEN
        IF (production.status, production.actual_quantity, production.resolved_by)
            IS NOT DISTINCT FROM (next_status, actual, actor) THEN RETURN production.id; END IF;
        RAISE EXCEPTION 'Production order is already resolved' USING ERRCODE = 'P0511';
    END IF;

    IF NOT cancel THEN
        PERFORM pg_advisory_xact_lock_shared(hashtextextended('pos:' || scope_id || ':recipes', 0));
        PERFORM lock_recipe_stock_products(scope_id, ARRAY[production.product_id]);
        IF NOT EXISTS (SELECT FROM restaurant_recipes r JOIN products p ON (p.business_id, p.id) = (r.business_id, r.product_id)
            WHERE (r.business_id, r.product_id, r.version) = (scope_id, production.product_id, production.recipe_version)
              AND r.active AND p.status = 'active') THEN
            RAISE EXCEPTION 'The recipe has changed or is unavailable' USING ERRCODE = 'P0491';
        END IF;

        INSERT INTO restaurant_recipe_batches (business_id, warehouse_id, product_id, recipe_version,
            production_order_id, quantity, created_by)
        VALUES (scope_id, production.warehouse_id, production.product_id, production.recipe_version, production.id, actual, actor)
        RETURNING id INTO batch;
        PERFORM post_recipe_stock(scope_id, production.warehouse_id, batch, production.product_id, production.planned_quantity, actual);
    END IF;

    UPDATE restaurant_production_orders SET status = next_status, actual_quantity = actual,
        resolved_by = actor, resolved_at = now() WHERE (business_id, id) = (scope_id, production.id);
    INSERT INTO audit_logs (business_id, actor_id, action, entity_type, entity_id)
    VALUES (scope_id, actor, CASE WHEN cancel THEN 'cancel' ELSE 'post' END, 'restaurant_production_order', production.id);
    RETURN production.id;
END;
$$;

REVOKE ALL ON FUNCTION pos.preserve_restaurant_production_access(), pos.check_restaurant_production_posting(),
    pos.lock_recipe_stock_products(uuid, uuid[]),
    pos.post_recipe_stock(uuid, uuid, uuid, uuid, numeric, numeric),
    pos.plan_restaurant_production(uuid, uuid, uuid, integer, numeric, date, uuid),
    pos.finish_restaurant_production(uuid, uuid, numeric, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION pos.plan_restaurant_production(uuid, uuid, uuid, integer, numeric, date, uuid),
    pos.finish_restaurant_production(uuid, uuid, numeric, boolean) TO pos_runtime;
