SET LOCAL search_path = pg_catalog, pos, pg_temp;

CREATE TABLE pos.restaurant_recipes (
    business_id uuid NOT NULL,
    product_id uuid NOT NULL,
    version integer NOT NULL DEFAULT 1 CHECK (version > 0),
    active boolean NOT NULL,
    PRIMARY KEY (business_id, product_id),
    FOREIGN KEY (business_id, product_id) REFERENCES products(business_id, id)
);

CREATE TABLE pos.restaurant_recipe_lines (
    business_id uuid NOT NULL,
    product_id uuid NOT NULL,
    ingredient_id uuid NOT NULL,
    quantity numeric(18,3) NOT NULL CHECK (quantity > 0),
    PRIMARY KEY (business_id, product_id, ingredient_id),
    FOREIGN KEY (business_id, product_id) REFERENCES restaurant_recipes(business_id, product_id),
    FOREIGN KEY (business_id, ingredient_id) REFERENCES products(business_id, id),
    CHECK (product_id <> ingredient_id)
);

CREATE INDEX restaurant_recipe_ingredient_idx ON restaurant_recipe_lines (business_id, ingredient_id);

CREATE TABLE pos.restaurant_recipe_batches (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id uuid NOT NULL,
    warehouse_id uuid NOT NULL,
    product_id uuid NOT NULL,
    recipe_version integer NOT NULL,
    sale_command uuid NOT NULL,
    quantity numeric(18,3) NOT NULL CHECK (quantity > 0 AND quantity = trunc(quantity)),
    created_by uuid NOT NULL REFERENCES users(id),
    UNIQUE (business_id, id, warehouse_id),
    UNIQUE (business_id, sale_command, product_id),
    FOREIGN KEY (business_id, product_id) REFERENCES restaurant_recipes(business_id, product_id),
    FOREIGN KEY (business_id, warehouse_id) REFERENCES warehouses(business_id, id),
    FOREIGN KEY (business_id, sale_command) REFERENCES sales(business_id, client_id) DEFERRABLE INITIALLY DEFERRED
);

ALTER TABLE restaurant_recipes ENABLE ROW LEVEL SECURITY;
ALTER TABLE restaurant_recipe_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE restaurant_recipe_batches ENABLE ROW LEVEL SECURITY;

CREATE POLICY restaurant_recipe_read ON restaurant_recipes FOR SELECT TO pos_runtime
    USING (pos.is_restaurant_business(business_id) AND (pos.has_business_permission(business_id, 'products.read')
        OR pos.has_business_permission(business_id, 'sales.read') OR pos.has_business_permission(business_id, 'sales.write')));
CREATE POLICY restaurant_recipe_lines_read ON restaurant_recipe_lines FOR SELECT TO pos_runtime
    USING (EXISTS (SELECT 1 FROM pos.restaurant_recipes r
        WHERE (r.business_id, r.product_id) = (restaurant_recipe_lines.business_id, restaurant_recipe_lines.product_id)));
CREATE POLICY restaurant_recipe_batches_read ON restaurant_recipe_batches FOR SELECT TO pos_runtime
    USING (pos.has_business_permission(business_id, 'inventory.read'));
GRANT SELECT ON restaurant_recipes, restaurant_recipe_lines, restaurant_recipe_batches TO pos_runtime;

ALTER TABLE inventory_movements ADD COLUMN recipe_batch_id uuid,
    ADD FOREIGN KEY (business_id, recipe_batch_id, warehouse_id)
        REFERENCES restaurant_recipe_batches(business_id, id, warehouse_id),
    DROP CONSTRAINT inventory_movement_source,
    DROP CONSTRAINT inventory_movement_direction,
    ADD CONSTRAINT inventory_movement_source CHECK (
        (recipe_batch_id IS NULL AND (
            (sale_return_id IS NULL AND (
                (document_id IS NULL AND movement_type IN ('receipt', 'sale')) OR
                (document_id IS NOT NULL AND movement_type IN ('purchase', 'transfer_in', 'transfer_out', 'adjustment', 'count')
                 AND sale_id IS NULL AND client_id IS NULL)
            )) OR (sale_return_id IS NOT NULL AND movement_type = 'sale_return' AND document_id IS NULL AND sale_id IS NULL AND client_id IS NULL)
        )) OR (recipe_batch_id IS NOT NULL AND movement_type IN ('recipe_consume', 'recipe_prepare')
            AND num_nonnulls(document_id, sale_return_id, sale_id, client_id) = 0)
    ),
    ADD CONSTRAINT inventory_movement_direction CHECK (
        (movement_type = 'receipt' AND quantity_delta > 0 AND value_delta_minor >= 0 AND sale_id IS NULL)
        OR (movement_type = 'sale' AND quantity_delta < 0 AND value_delta_minor <= 0 AND sale_id IS NOT NULL)
        OR (movement_type IN ('purchase', 'transfer_in', 'sale_return', 'recipe_prepare') AND quantity_delta > 0 AND value_delta_minor >= 0)
        OR (movement_type IN ('transfer_out', 'recipe_consume') AND quantity_delta < 0 AND value_delta_minor <= 0)
        OR (movement_type IN ('adjustment', 'count') AND quantity_delta <> 0 AND quantity_delta * value_delta_minor >= 0)
    );

CREATE UNIQUE INDEX recipe_batch_movement_idx ON inventory_movements (business_id, recipe_batch_id, product_id)
    WHERE recipe_batch_id IS NOT NULL;

ALTER POLICY stock_movement_insert ON inventory_movements WITH CHECK (
    recipe_batch_id IS NULL AND sale_return_id IS NULL AND created_by = pos.context_user_id() AND (
        (movement_type = 'sale' AND pos.has_business_permission(business_id, 'sales.write'))
        OR (movement_type <> 'sale' AND pos.has_business_permission(business_id, 'inventory.write'))
    )
);
ALTER POLICY stock_tag_movements_insert ON stock_tag_movements WITH CHECK (
    EXISTS (SELECT 1 FROM inventory_movements AS m WHERE (m.business_id, m.id) = (stock_tag_movements.business_id, stock_tag_movements.movement_id)
        AND m.recipe_batch_id IS NULL AND m.sale_return_id IS NULL AND m.created_by = pos.context_user_id()
        AND NOT EXISTS (SELECT 1 FROM sale_returns r WHERE (r.business_id, r.sale_id) = (m.business_id, m.sale_id))
        AND (
            (m.movement_type = 'sale' AND pos.has_business_permission(m.business_id, 'sales.write'))
            OR (m.movement_type <> 'sale' AND pos.has_business_permission(m.business_id, 'inventory.write'))
        ))
);

CREATE FUNCTION pos.save_restaurant_recipe(scope_id uuid, output_id uuid, expected_version integer, ingredients uuid[], amounts numeric[])
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pos, pg_temp AS $$
DECLARE
    current_version integer;
    saved_version integer;
BEGIN
    IF pos.is_restaurant_business(scope_id) IS NOT TRUE OR pos.has_business_permission(scope_id, 'products.read') IS NOT TRUE
        OR pos.has_business_permission(scope_id, 'products.write') IS NOT TRUE THEN
        RAISE EXCEPTION 'Restaurant catalog permissions required' USING ERRCODE = '42501';
    END IF;
    IF ingredients IS NULL OR amounts IS NULL OR cardinality(ingredients) <> cardinality(amounts)
        OR cardinality(ingredients) > 50 OR array_position(ingredients, NULL) IS NOT NULL
        OR (SELECT count(DISTINCT ingredient) FROM unnest(ingredients) ingredient) <> cardinality(ingredients)
        OR output_id = ANY(ingredients) OR EXISTS (SELECT FROM unnest(amounts) q
            WHERE q IS NULL OR q NOT BETWEEN 0.001 AND 999999999.999 OR q <> round(q, 3)) THEN
        RAISE EXCEPTION 'Invalid restaurant recipe ingredients' USING ERRCODE = 'P0492';
    END IF;

    PERFORM pg_advisory_xact_lock(hashtextextended('pos:' || scope_id || ':recipes', 0));
    SELECT version INTO current_version FROM restaurant_recipes WHERE (business_id, product_id) = (scope_id, output_id);
    IF expected_version IS DISTINCT FROM coalesce(current_version, 0) THEN
        RAISE EXCEPTION 'Recipe changed since it was opened' USING ERRCODE = 'P0491';
    END IF;
    IF NOT EXISTS (SELECT FROM products WHERE (business_id, id) = (scope_id, output_id) AND
            (status = 'active' OR (current_version IS NOT NULL AND cardinality(ingredients) = 0)))
        OR (SELECT count(*) FROM products WHERE business_id = scope_id AND id = ANY(ingredients) AND status = 'active')
            <> cardinality(ingredients)
        OR EXISTS (SELECT FROM restaurant_recipes r WHERE r.business_id = scope_id AND r.product_id = ANY(ingredients) AND r.active)
        OR (cardinality(ingredients) > 0 AND EXISTS (SELECT FROM restaurant_recipe_lines l
            WHERE (l.business_id, l.ingredient_id) = (scope_id, output_id)))
        OR (current_version IS NULL AND cardinality(ingredients) = 0) THEN
        RAISE EXCEPTION 'Use active products and ingredients without nested recipes' USING ERRCODE = 'P0492';
    END IF;

    INSERT INTO restaurant_recipes AS r (business_id, product_id, active)
    VALUES (scope_id, output_id, cardinality(ingredients) > 0)
    ON CONFLICT (business_id, product_id) DO UPDATE SET version = r.version + 1, active = EXCLUDED.active
    RETURNING version INTO saved_version;
    DELETE FROM restaurant_recipe_lines WHERE (business_id, product_id) = (scope_id, output_id);
    INSERT INTO restaurant_recipe_lines (business_id, product_id, ingredient_id, quantity)
    SELECT scope_id, output_id, ingredient, quantity FROM unnest(ingredients, amounts) AS line(ingredient, quantity);
    INSERT INTO audit_logs (business_id, actor_id, action, entity_type, entity_id, details)
    VALUES (scope_id, context_user_id(), 'save', 'restaurant_recipe', output_id,
        jsonb_build_object('version', saved_version, 'ingredients', (SELECT coalesce(jsonb_agg(
            jsonb_build_object('productId', ingredient, 'quantity', quantity)), '[]'::jsonb)
            FROM unnest(ingredients, amounts) AS line(ingredient, quantity))));
    RETURN saved_version;
END;
$$;

CREATE FUNCTION pos.recipe_usable_stock(scope_id uuid, warehouse uuid, product uuid, ingredient boolean)
RETURNS numeric LANGUAGE sql STABLE SET search_path = pg_catalog, pos, pg_temp AS $$
    SELECT coalesce((SELECT b.quantity FROM inventory_balances b
        WHERE (b.business_id, b.warehouse_id, b.product_id) = (scope_id, warehouse, product)), 0)
      - coalesce((SELECT sum(b.quantity)
        FROM stock_tag_balances b JOIN stock_tags t ON (t.business_id, t.product_id, t.id) = (b.business_id, b.product_id, b.tag_id)
        JOIN businesses tenant ON tenant.id = b.business_id
        WHERE (b.business_id, b.warehouse_id, b.product_id) = (scope_id, warehouse, product)
          AND (t.expires_on < (now() AT TIME ZONE tenant.time_zone)::date OR (ingredient AND t.kind = 'serial'))), 0)
$$;

CREATE FUNCTION pos.restaurant_recipe_stock(scope_id uuid, warehouse uuid, output_id uuid)
RETURNS numeric LANGUAGE sql STABLE SET search_path = pg_catalog, pos, pg_temp AS $$
    SELECT trunc(recipe_usable_stock(scope_id, warehouse, output_id, false)) +
        min(CASE WHEN p.status = 'active' THEN
            div(recipe_usable_stock(scope_id, warehouse, l.ingredient_id, true), l.quantity)
        ELSE 0 END)
    FROM restaurant_recipes r
    JOIN restaurant_recipe_lines l USING (business_id, product_id)
    JOIN products p ON (p.business_id, p.id) = (l.business_id, l.ingredient_id)
    WHERE (r.business_id, r.product_id, r.active) = (scope_id, output_id, true)
$$;

CREATE FUNCTION pos.check_restaurant_recipe_batch() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pos, pg_temp AS $$
BEGIN
    IF NOT EXISTS (SELECT FROM sales s JOIN sale_items i ON (i.business_id, i.sale_id) = (s.business_id, s.id)
        WHERE (s.business_id, s.client_id, s.warehouse_id, s.cashier_id, i.product_id) =
              (NEW.business_id, NEW.sale_command, NEW.warehouse_id, NEW.created_by, NEW.product_id)
          AND i.quantity >= NEW.quantity)
        OR NOT EXISTS (SELECT FROM inventory_movements m WHERE (m.business_id, m.recipe_batch_id, m.product_id) =
            (NEW.business_id, NEW.id, NEW.product_id) AND m.movement_type = 'recipe_prepare' AND m.quantity_delta = NEW.quantity)
        OR (SELECT sum(m.value_delta_minor) FROM inventory_movements m WHERE (m.business_id, m.recipe_batch_id) = (NEW.business_id, NEW.id))
            IS DISTINCT FROM 0::numeric THEN
        RAISE EXCEPTION 'Recipe preparation must balance and belong to its sale' USING ERRCODE = '23514';
    END IF;
    RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER restaurant_recipe_batch_complete AFTER INSERT ON restaurant_recipe_batches
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_restaurant_recipe_batch();

CREATE FUNCTION pos.prepare_sale_recipe_stock(scope_id uuid, warehouse uuid, command uuid,
    targets uuid[], amounts numeric[], offline boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pos, pg_temp AS $$
DECLARE
    actor uuid := context_user_id();
    output record;
    ingredient record;
    prior inventory_balances%ROWTYPE;
    product_lock uuid;
    batch uuid;
    movement uuid;
    prep_quantity numeric;
    needed numeric;
    cost bigint;
    batch_value bigint;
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

    FOR product_lock IN
        SELECT unnest(targets) UNION
        SELECT l.ingredient_id FROM restaurant_recipe_lines l WHERE l.business_id = scope_id AND l.product_id = ANY(targets)
        ORDER BY 1
    LOOP
        PERFORM pg_advisory_xact_lock(hashtextextended('pos:' || scope_id || ':product:' || product_lock, 0));
    END LOOP;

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
        batch_value := 0;

        FOR ingredient IN
            SELECT l.ingredient_id, l.quantity, p.name, p.status FROM restaurant_recipe_lines l
            JOIN products p ON (p.business_id, p.id) = (l.business_id, l.ingredient_id)
            WHERE (l.business_id, l.product_id) = (scope_id, output.product_id) ORDER BY l.ingredient_id
        LOOP
            needed := prep_quantity * ingredient.quantity;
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
        VALUES (scope_id, warehouse, output.product_id, prep_quantity, batch_value)
        ON CONFLICT (business_id, warehouse_id, product_id) DO UPDATE
            SET quantity = b.quantity + EXCLUDED.quantity, value_minor = b.value_minor + EXCLUDED.value_minor, updated_at = now();
        INSERT INTO inventory_movements (business_id, warehouse_id, product_id, movement_type, quantity_delta,
            unit_cost_minor, value_delta_minor, created_by, recipe_batch_id)
        VALUES (scope_id, warehouse, output.product_id, 'recipe_prepare', prep_quantity,
            round(batch_value::numeric / prep_quantity), batch_value, actor, batch);
    END LOOP;
END;
$$;

REVOKE ALL ON FUNCTION pos.save_restaurant_recipe(uuid, uuid, integer, uuid[], numeric[]),
    pos.recipe_usable_stock(uuid, uuid, uuid, boolean), pos.restaurant_recipe_stock(uuid, uuid, uuid),
    pos.check_restaurant_recipe_batch(), pos.prepare_sale_recipe_stock(uuid, uuid, uuid, uuid[], numeric[], boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION pos.save_restaurant_recipe(uuid, uuid, integer, uuid[], numeric[]),
    pos.recipe_usable_stock(uuid, uuid, uuid, boolean), pos.restaurant_recipe_stock(uuid, uuid, uuid),
    pos.prepare_sale_recipe_stock(uuid, uuid, uuid, uuid[], numeric[], boolean) TO pos_runtime;
