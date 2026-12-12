SET LOCAL search_path = pg_catalog, pos, pg_temp;

ALTER TABLE restaurant_production_orders ADD COLUMN wastage_revision bigint NOT NULL DEFAULT 0;

ALTER TABLE inventory_documents ADD COLUMN production_order_id uuid,
    ADD COLUMN reverses_document_id uuid,
    ADD CHECK (production_order_id IS NULL OR kind = 'adjustment'),
    ADD CHECK (reverses_document_id IS NULL OR (production_order_id IS NOT NULL AND reverses_document_id <> id)),
    ADD FOREIGN KEY (business_id, production_order_id, warehouse_id)
        REFERENCES restaurant_production_orders(business_id, id, warehouse_id),
    ADD FOREIGN KEY (business_id, reverses_document_id) REFERENCES inventory_documents(business_id, id);

CREATE INDEX production_wastage_history ON inventory_documents (business_id, production_order_id, created_at DESC, id DESC)
    WHERE production_order_id IS NOT NULL;
CREATE UNIQUE INDEX production_wastage_reversal ON inventory_documents (business_id, reverses_document_id)
    WHERE reverses_document_id IS NOT NULL;

CREATE FUNCTION pos.guard_production_wastage() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pos, pg_temp AS $$
DECLARE
    production restaurant_production_orders%ROWTYPE;
BEGIN
    IF pos.has_business_permission(NEW.business_id, 'inventory.read') IS NOT TRUE
        OR pos.has_business_permission(NEW.business_id, 'inventory.write') IS NOT TRUE
        OR NEW.created_by IS DISTINCT FROM context_user_id() THEN
        RAISE EXCEPTION 'Inventory read and write permissions required' USING ERRCODE = '42501';
    END IF;
    PERFORM pg_advisory_xact_lock_shared(hashtextextended('pos:' || NEW.business_id || ':industry-config', 0));
    IF NOT is_restaurant_business(NEW.business_id) THEN
        RAISE EXCEPTION 'Restaurant module required' USING ERRCODE = '42501';
    END IF;
    UPDATE restaurant_production_orders SET wastage_revision = wastage_revision + 1
    WHERE (business_id, id, warehouse_id) = (NEW.business_id, NEW.production_order_id, NEW.warehouse_id)
        AND status = 'posted' RETURNING * INTO production;
    IF NOT FOUND OR production.status <> 'posted' THEN
        RAISE EXCEPTION 'Wastage requires a posted production order' USING ERRCODE = 'P0521';
    END IF;
    IF length(btrim(NEW.note)) = 0 THEN
        RAISE EXCEPTION 'A wastage reason is required' USING ERRCODE = '22023';
    END IF;
    IF NEW.reverses_document_id IS NOT NULL THEN
        IF NOT EXISTS (SELECT FROM inventory_documents original
            WHERE (original.business_id, original.id, original.production_order_id) =
                (NEW.business_id, NEW.reverses_document_id, NEW.production_order_id)
                AND original.reverses_document_id IS NULL) THEN
            RAISE EXCEPTION 'Wastage reversal must reference its original loss' USING ERRCODE = '23514';
        END IF;
        IF EXISTS (SELECT FROM inventory_documents reversal
            WHERE (reversal.business_id, reversal.reverses_document_id) = (NEW.business_id, NEW.reverses_document_id)) THEN
            RAISE EXCEPTION 'Wastage is already reversed' USING ERRCODE = 'P0523';
        END IF;
    END IF;
    NEW.created_at := now();
    RETURN NEW;
END;
$$;

CREATE TRIGGER production_wastage_source BEFORE INSERT ON inventory_documents
    FOR EACH ROW WHEN (NEW.production_order_id IS NOT NULL) EXECUTE FUNCTION guard_production_wastage();

CREATE FUNCTION pos.validate_production_wastage() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pos, pg_temp AS $$
DECLARE
    target_id uuid;
    document inventory_documents%ROWTYPE;
    production restaurant_production_orders%ROWTYPE;
    original inventory_document_lines%ROWTYPE;
    item inventory_document_lines%ROWTYPE;
BEGIN
    IF TG_TABLE_NAME = 'inventory_documents' THEN target_id := NEW.id; ELSE target_id := NEW.document_id; END IF;
    SELECT * INTO document FROM inventory_documents WHERE (business_id, id) = (NEW.business_id, target_id);
    IF document.production_order_id IS NULL THEN RETURN NULL; END IF;
    SELECT * INTO STRICT production FROM restaurant_production_orders
    WHERE (business_id, id) = (document.business_id, document.production_order_id);
    SELECT * INTO item FROM inventory_document_lines
    WHERE (business_id, document_id, product_id) = (document.business_id, document.id, production.product_id);
    IF NOT FOUND OR item.quantity_delta <> trunc(item.quantity_delta)
        OR EXISTS (SELECT FROM inventory_document_lines l
            WHERE (l.business_id, l.document_id) = (document.business_id, document.id) AND l.product_id <> production.product_id) THEN
        RAISE EXCEPTION 'Wastage must use whole units of the production item' USING ERRCODE = '23514';
    END IF;
    IF document.reverses_document_id IS NULL THEN
        IF item.quantity_delta >= 0 THEN
            RAISE EXCEPTION 'Wastage must decrease stock' USING ERRCODE = '23514';
        END IF;
    ELSE
        SELECT * INTO STRICT original FROM inventory_document_lines
        WHERE (business_id, document_id, product_id) = (document.business_id, document.reverses_document_id, production.product_id);
        IF (item.quantity_delta, item.value_delta_minor, item.unit_cost_minor)
            IS DISTINCT FROM (-original.quantity_delta, -original.value_delta_minor, original.unit_cost_minor) THEN
            RAISE EXCEPTION 'Wastage reversal must return the exact original quantity and value' USING ERRCODE = '23514';
        END IF;
    END IF;
    IF (SELECT sum(l.quantity_delta) FROM inventory_documents d
        JOIN inventory_document_lines l ON (l.business_id, l.document_id) = (d.business_id, d.id)
        WHERE (d.business_id, d.production_order_id) = (document.business_id, production.id)) < -production.actual_quantity THEN
        RAISE EXCEPTION 'Wastage exceeds the production yield' USING ERRCODE = 'P0522';
    END IF;
    RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER production_wastage_complete AFTER INSERT ON inventory_documents
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.production_order_id IS NOT NULL) EXECUTE FUNCTION validate_production_wastage();
CREATE CONSTRAINT TRIGGER production_wastage_line_complete AFTER INSERT ON inventory_document_lines
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION validate_production_wastage();

CREATE FUNCTION pos.inventory_counteraccount(kind text, value bigint, reverses uuid) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pos, pg_temp AS $$
    SELECT CASE WHEN kind = 'purchase' THEN '2110'
        WHEN reverses IS NOT NULL OR value < 0 THEN '5100' ELSE '4100' END
$$;

CREATE OR REPLACE FUNCTION pos.apply_document_movement() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, pos, pg_temp AS $$
DECLARE
    prior inventory_balances%ROWTYPE;
    expected_value numeric;
    document inventory_documents%ROWTYPE;
    production restaurant_production_orders%ROWTYPE;
BEGIN
    SELECT * INTO prior FROM inventory_balances
    WHERE (business_id, warehouse_id, product_id) = (NEW.business_id, NEW.warehouse_id, NEW.product_id) FOR UPDATE;
    SELECT * INTO document FROM inventory_documents WHERE (business_id, id) = (NEW.business_id, NEW.document_id);
    IF document.production_order_id IS NOT NULL THEN
        SELECT * INTO STRICT production FROM restaurant_production_orders
        WHERE (business_id, id) = (NEW.business_id, document.production_order_id);
        IF (NEW.warehouse_id, NEW.product_id, NEW.movement_type, NEW.created_at)
            IS DISTINCT FROM (production.warehouse_id, production.product_id, 'adjustment'::text, document.created_at)
            OR (NEW.quantity_delta > 0) <> (document.reverses_document_id IS NOT NULL) THEN
            RAISE EXCEPTION 'Movement does not match its production order' USING ERRCODE = '23514';
        END IF;
        IF NEW.quantity_delta < 0 AND -NEW.quantity_delta > coalesce(prior.quantity, 0) - coalesce((
            SELECT sum(quantity) FROM stock_tag_balances
            WHERE (business_id, warehouse_id, product_id) = (NEW.business_id, NEW.warehouse_id, NEW.product_id)
        ), 0) THEN
            RAISE EXCEPTION 'Insufficient untracked prepared stock' USING ERRCODE = 'P0524';
        END IF;
    END IF;

    IF NEW.quantity_delta < 0 THEN
        IF prior.quantity IS NULL OR prior.quantity < -NEW.quantity_delta THEN
            RAISE EXCEPTION 'Stock cannot go below zero' USING ERRCODE = '23514';
        END IF;
        expected_value := -div(2 * prior.value_minor::numeric * -NEW.quantity_delta + prior.quantity, 2 * prior.quantity);
    ELSIF document.reverses_document_id IS NOT NULL THEN
        SELECT -m.value_delta_minor INTO STRICT expected_value FROM inventory_movements m
        WHERE (m.business_id, m.document_id, m.product_id) = (NEW.business_id, document.reverses_document_id, NEW.product_id);
    ELSIF NEW.movement_type = 'transfer_in' THEN
        -- The paired outgoing movement validates the carrying value.
        expected_value := NEW.value_delta_minor;
    ELSE
        expected_value := round(NEW.quantity_delta * NEW.unit_cost_minor);
    END IF;
    IF NEW.value_delta_minor IS DISTINCT FROM expected_value THEN
        RAISE EXCEPTION 'Stock movement value does not match its cost' USING ERRCODE = '23514';
    END IF;

    IF prior.quantity IS NULL THEN
        INSERT INTO inventory_balances (business_id, warehouse_id, product_id, quantity, value_minor)
        VALUES (NEW.business_id, NEW.warehouse_id, NEW.product_id, NEW.quantity_delta, NEW.value_delta_minor);
    ELSE
        UPDATE inventory_balances SET quantity = quantity + NEW.quantity_delta,
            value_minor = value_minor + NEW.value_delta_minor, updated_at = now()
        WHERE (business_id, warehouse_id, product_id) = (NEW.business_id, NEW.warehouse_id, NEW.product_id);
    END IF;
    RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION pos.validate_inventory_document() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, pos, pg_temp AS $$
DECLARE
    document inventory_documents%ROWTYPE;
    target_id uuid;
BEGIN
    IF TG_TABLE_NAME = 'inventory_documents' THEN target_id := NEW.id;
    ELSE target_id := NEW.document_id;
    END IF;
    SELECT * INTO STRICT document FROM inventory_documents WHERE (business_id, id) = (NEW.business_id, target_id);
    IF NOT EXISTS (SELECT 1 FROM inventory_document_lines WHERE (business_id, document_id) = (NEW.business_id, target_id))
       OR EXISTS (
        SELECT 1 FROM inventory_document_lines AS l
        LEFT JOIN inventory_movements AS m ON (m.business_id, m.document_id, m.product_id) = (l.business_id, l.document_id, l.product_id)
        WHERE (l.business_id, l.document_id) = (NEW.business_id, target_id)
        GROUP BY l.product_id, l.quantity_delta, l.value_delta_minor, l.unit_cost_minor, l.counted_quantity
        HAVING (l.counted_quantity IS NOT NULL) <> (document.kind = 'count')
            OR count(m.id) <> CASE WHEN document.kind = 'transfer' THEN 2 WHEN l.quantity_delta = 0 THEN 0 ELSE 1 END
            OR (l.quantity_delta = 0 AND (document.kind <> 'count' OR l.value_delta_minor <> 0))
            OR bool_or(m.unit_cost_minor <> l.unit_cost_minor OR CASE WHEN document.kind = 'transfer' THEN
                NOT ((m.movement_type = 'transfer_out' AND m.warehouse_id = document.warehouse_id AND m.quantity_delta = -l.quantity_delta AND m.value_delta_minor = -l.value_delta_minor)
                  OR (m.movement_type = 'transfer_in' AND m.warehouse_id = document.destination_id AND m.quantity_delta = l.quantity_delta AND m.value_delta_minor = l.value_delta_minor))
                ELSE (m.movement_type, m.warehouse_id, m.quantity_delta, m.value_delta_minor)
                  IS DISTINCT FROM (document.kind, document.warehouse_id, l.quantity_delta, l.value_delta_minor) END)
                  FILTER (WHERE m.id IS NOT NULL)
    ) THEN
        RAISE EXCEPTION 'Inventory document % does not match its movements', target_id USING ERRCODE = '23514';
    END IF;

    IF document.kind = 'purchase' AND EXISTS (
        SELECT 1 FROM inventory_document_lines AS l
        LEFT JOIN purchase_order_lines AS po ON (po.business_id, po.order_id, po.product_id) = (l.business_id, document.order_id, l.product_id)
        WHERE (l.business_id, l.document_id) = (NEW.business_id, target_id)
        AND (l.unit_cost_minor IS DISTINCT FROM po.unit_cost_minor OR l.value_delta_minor <> round(l.quantity_delta * l.unit_cost_minor)
            OR po.quantity < (
                SELECT sum(received.quantity_delta) FROM inventory_document_lines AS received
                JOIN inventory_documents AS receipt ON (receipt.business_id, receipt.id) = (received.business_id, received.document_id)
                WHERE (receipt.business_id, receipt.order_id, received.product_id) = (l.business_id, document.order_id, l.product_id)
            ))
    ) THEN
        RAISE EXCEPTION 'Goods received do not match the purchase order' USING ERRCODE = '23514';
    END IF;

    IF EXISTS (
        SELECT 1 FROM inventory_movements AS m
        LEFT JOIN journal_entries AS j ON (j.business_id, j.source_inventory_movement_id) = (m.business_id, m.id)
        WHERE (m.business_id, m.document_id) = (NEW.business_id, target_id)
        AND (CASE WHEN document.kind = 'transfer' OR m.value_delta_minor = 0 THEN j.id IS NOT NULL
            ELSE j.id IS NULL OR NOT EXISTS (
                SELECT 1 FROM journal_entry_lines AS line
                JOIN chart_of_accounts AS a ON (a.business_id, a.id) = (line.business_id, line.account_id)
                WHERE (line.business_id, line.journal_entry_id) = (j.business_id, j.id)
                HAVING count(*) = 2 AND count(*) FILTER (
                    WHERE a.code = '1200' AND line.debit_minor - line.credit_minor = m.value_delta_minor
                ) = 1 AND count(*) FILTER (
                    WHERE a.code = inventory_counteraccount(document.kind, m.value_delta_minor, document.reverses_document_id)
                    AND line.credit_minor - line.debit_minor = m.value_delta_minor
                ) = 1
            ) END)
    ) THEN
        RAISE EXCEPTION 'Inventory document % does not match its journal', target_id USING ERRCODE = '23514';
    END IF;
    RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION pos.guard_inventory_journal_changes() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, pos, pg_temp AS $$
DECLARE
    entry_id uuid;
    movement inventory_movements%ROWTYPE;
    reversal uuid;
BEGIN
    IF TG_TABLE_NAME = 'journal_entries' THEN entry_id := NEW.id;
    ELSE entry_id := NEW.journal_entry_id;
    END IF;
    SELECT m.* INTO movement FROM journal_entries j
    JOIN inventory_movements m ON (m.business_id, m.id) = (j.business_id, j.source_inventory_movement_id)
    WHERE (j.business_id, j.id) = (NEW.business_id, entry_id) AND m.document_id IS NOT NULL;
    IF NOT FOUND THEN RETURN NULL; END IF;
    SELECT reverses_document_id INTO reversal FROM inventory_documents
    WHERE (business_id, id) = (movement.business_id, movement.document_id);

    IF movement.value_delta_minor = 0 OR movement.movement_type IN ('transfer_out', 'transfer_in') OR NOT EXISTS (
        SELECT 1 FROM journal_entry_lines l
        JOIN chart_of_accounts a ON (a.business_id, a.id) = (l.business_id, l.account_id)
        WHERE (l.business_id, l.journal_entry_id) = (NEW.business_id, entry_id)
        HAVING count(*) = 2
            AND count(*) FILTER (WHERE a.code = '1200' AND l.debit_minor - l.credit_minor = movement.value_delta_minor) = 1
            AND count(*) FILTER (WHERE a.code = inventory_counteraccount(movement.movement_type, movement.value_delta_minor, reversal)
                AND l.credit_minor - l.debit_minor = movement.value_delta_minor) = 1
    ) THEN
        RAISE EXCEPTION 'Journal does not match its inventory movement' USING ERRCODE = '23514';
    END IF;
    RETURN NULL;
END;
$$;

-- Wastage belongs to untracked finished stock. A later tag append cannot change that attribution.
CREATE POLICY production_wastage_untracked ON stock_tag_movements AS RESTRICTIVE FOR INSERT TO pos_runtime WITH CHECK (
    NOT EXISTS (SELECT FROM inventory_movements m JOIN inventory_documents d ON (d.business_id, d.id) = (m.business_id, m.document_id)
        WHERE (m.business_id, m.id) = (stock_tag_movements.business_id, stock_tag_movements.movement_id)
            AND d.production_order_id IS NOT NULL)
);

REVOKE ALL ON FUNCTION pos.guard_production_wastage(), pos.validate_production_wastage(),
    pos.inventory_counteraccount(text, bigint, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION pos.inventory_counteraccount(text, bigint, uuid) TO pos_runtime;
