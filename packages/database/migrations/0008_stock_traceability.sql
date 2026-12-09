SET LOCAL search_path = pg_catalog, pos, pg_temp;

CREATE TABLE pos.stock_tags (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id uuid NOT NULL,
    product_id uuid NOT NULL,
    kind text NOT NULL CHECK (kind IN ('batch', 'serial')),
    code text NOT NULL CHECK (length(btrim(code)) BETWEEN 1 AND 80),
    batch_code text CHECK (length(btrim(batch_code)) BETWEEN 1 AND 80),
    expires_on date,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (business_id, product_id, id),
    UNIQUE (business_id, product_id, kind, code),
    CHECK (batch_code IS NULL OR kind = 'serial'),
    FOREIGN KEY (business_id, product_id) REFERENCES products(business_id, id)
);

CREATE TABLE pos.stock_tag_balances (
    business_id uuid NOT NULL,
    warehouse_id uuid NOT NULL,
    product_id uuid NOT NULL,
    tag_id uuid NOT NULL,
    quantity numeric(18,3) NOT NULL CHECK (quantity >= 0),
    PRIMARY KEY (business_id, warehouse_id, product_id, tag_id),
    FOREIGN KEY (business_id, warehouse_id, product_id) REFERENCES inventory_balances(business_id, warehouse_id, product_id),
    FOREIGN KEY (business_id, product_id, tag_id) REFERENCES stock_tags(business_id, product_id, id)
);
CREATE INDEX stock_tag_balances_tag_idx ON stock_tag_balances (business_id, product_id, tag_id) WHERE quantity > 0;

ALTER TABLE inventory_movements ADD UNIQUE (business_id, id, product_id);

CREATE TABLE pos.stock_tag_movements (
    business_id uuid NOT NULL,
    movement_id uuid NOT NULL,
    product_id uuid NOT NULL,
    tag_id uuid NOT NULL,
    quantity_delta numeric(18,3) NOT NULL CHECK (quantity_delta <> 0),
    PRIMARY KEY (business_id, movement_id, tag_id),
    FOREIGN KEY (business_id, movement_id, product_id) REFERENCES inventory_movements(business_id, id, product_id),
    FOREIGN KEY (business_id, product_id, tag_id) REFERENCES stock_tags(business_id, product_id, id)
);
CREATE INDEX stock_tag_movements_tag_idx ON stock_tag_movements (business_id, tag_id, movement_id);

DO $$
DECLARE relation text;
BEGIN
    FOREACH relation IN ARRAY ARRAY['stock_tags', 'stock_tag_balances', 'stock_tag_movements'] LOOP
        EXECUTE format('ALTER TABLE pos.%I ENABLE ROW LEVEL SECURITY', relation);
        EXECUTE format('CREATE POLICY stock_trace_read ON pos.%I FOR SELECT TO pos_runtime USING
            (pos.has_business_permission(business_id, ''inventory.read'') OR pos.has_business_permission(business_id, ''sales.write''))', relation);
        EXECUTE format('GRANT SELECT ON pos.%I TO pos_runtime', relation);
    END LOOP;
END;
$$;

CREATE POLICY stock_tags_insert ON stock_tags FOR INSERT TO pos_runtime
WITH CHECK (pos.has_business_permission(business_id, 'inventory.write'));
GRANT INSERT ON stock_tags, stock_tag_movements TO pos_runtime;
CREATE POLICY stock_tag_movements_insert ON stock_tag_movements FOR INSERT TO pos_runtime WITH CHECK (
    EXISTS (SELECT 1 FROM inventory_movements AS m WHERE (m.business_id, m.id) = (stock_tag_movements.business_id, stock_tag_movements.movement_id)
        AND m.created_by = pos.context_user_id() AND (
            (m.movement_type = 'sale' AND pos.has_business_permission(m.business_id, 'sales.write'))
            OR (m.movement_type <> 'sale' AND pos.has_business_permission(m.business_id, 'inventory.write'))
        ))
);

CREATE FUNCTION pos.apply_stock_tag_movement() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pos, pg_temp AS $$
DECLARE
    movement inventory_movements%ROWTYPE;
    tag stock_tags%ROWTYPE;
BEGIN
    SELECT * INTO STRICT movement FROM inventory_movements WHERE (business_id, id) = (NEW.business_id, NEW.movement_id);
    SELECT * INTO STRICT tag FROM stock_tags WHERE (business_id, product_id, id) = (NEW.business_id, NEW.product_id, NEW.tag_id) FOR UPDATE;
    IF sign(NEW.quantity_delta) <> sign(movement.quantity_delta) OR
       (tag.kind = 'serial' AND abs(NEW.quantity_delta) <> 1) OR
       (movement.movement_type = 'sale' AND tag.expires_on <
           (SELECT (now() AT TIME ZONE time_zone)::date FROM businesses WHERE id = NEW.business_id))
    THEN
        RAISE EXCEPTION 'Invalid stock tag allocation' USING ERRCODE = '23514';
    END IF;

    UPDATE stock_tag_balances SET quantity = quantity + NEW.quantity_delta
    WHERE (business_id, warehouse_id, product_id, tag_id) = (NEW.business_id, movement.warehouse_id, NEW.product_id, NEW.tag_id);
    IF NOT FOUND THEN
        INSERT INTO stock_tag_balances VALUES (NEW.business_id, movement.warehouse_id, NEW.product_id, NEW.tag_id, NEW.quantity_delta);
    END IF;
    IF tag.kind = 'serial' AND (
        SELECT COALESCE(sum(quantity), 0) FROM stock_tag_balances AS b
        WHERE (b.business_id, b.product_id, b.tag_id) = (NEW.business_id, NEW.product_id, NEW.tag_id)
    ) > 1 THEN
        RAISE EXCEPTION 'Serial number is already in stock' USING ERRCODE = '23514';
    END IF;
    RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION apply_stock_tag_movement() FROM PUBLIC;
CREATE TRIGGER stock_tag_projection AFTER INSERT ON stock_tag_movements
FOR EACH ROW EXECUTE FUNCTION apply_stock_tag_movement();

CREATE FUNCTION pos.validate_stock_trace() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, pos, pg_temp AS $$
DECLARE
    movement inventory_movements%ROWTYPE;
    target_id uuid;
BEGIN
    IF TG_TABLE_NAME = 'inventory_movements' THEN target_id := NEW.id; ELSE target_id := NEW.movement_id; END IF;
    SELECT * INTO STRICT movement FROM inventory_movements WHERE (business_id, id) = (NEW.business_id, target_id);
    IF abs(movement.quantity_delta) < (
        SELECT COALESCE(sum(abs(quantity_delta)), 0) FROM stock_tag_movements WHERE (business_id, movement_id) = (NEW.business_id, target_id)
    ) OR (
        SELECT COALESCE(sum(quantity), 0) FROM stock_tag_balances AS b
        WHERE (b.business_id, b.warehouse_id, b.product_id) = (movement.business_id, movement.warehouse_id, movement.product_id)
    ) > COALESCE((
        SELECT quantity FROM inventory_balances AS b
        WHERE (b.business_id, b.warehouse_id, b.product_id) = (movement.business_id, movement.warehouse_id, movement.product_id)
    ), 0) THEN
        RAISE EXCEPTION 'Tracked stock does not match its movement or warehouse balance' USING ERRCODE = '23514';
    END IF;
    IF movement.movement_type IN ('transfer_in', 'transfer_out') AND EXISTS (
        SELECT allocations.tag_id FROM stock_tag_movements AS allocations
        JOIN inventory_movements AS m ON (m.business_id, m.id) = (allocations.business_id, allocations.movement_id)
        WHERE (m.business_id, m.document_id, m.product_id) = (movement.business_id, movement.document_id, movement.product_id)
        GROUP BY allocations.tag_id HAVING sum(allocations.quantity_delta) <> 0
    ) THEN
        RAISE EXCEPTION 'Transferred stock tags must balance between warehouses' USING ERRCODE = '23514';
    END IF;
    RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION validate_stock_trace() FROM PUBLIC;
CREATE CONSTRAINT TRIGGER stock_trace_movement_complete AFTER INSERT ON inventory_movements
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION validate_stock_trace();
CREATE CONSTRAINT TRIGGER stock_trace_allocation_complete AFTER INSERT ON stock_tag_movements
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION validate_stock_trace();
