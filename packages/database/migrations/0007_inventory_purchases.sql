SET LOCAL search_path = pg_catalog, pos, pg_temp;

INSERT INTO permissions (key) VALUES ('purchases.read'), ('purchases.write');
INSERT INTO role_permissions (business_id, role_id, permission_key)
SELECT business_id, id, permission_key FROM roles
CROSS JOIN (VALUES ('purchases.read'), ('purchases.write')) AS grants(permission_key)
WHERE name IN ('Business Owner', 'Business Admin', 'Branch Manager', 'Purchase Manager')
   OR (name IN ('Accountant', 'Inventory Manager', 'Auditor') AND permission_key = 'purchases.read');

CREATE FUNCTION pos.purchase_role_defaults() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, pos, pg_temp AS $$
BEGIN
    INSERT INTO role_permissions (business_id, role_id, permission_key)
    VALUES (NEW.business_id, NEW.id, 'purchases.read');
    IF NEW.name = 'Purchase Manager' THEN
        INSERT INTO role_permissions (business_id, role_id, permission_key)
        VALUES (NEW.business_id, NEW.id, 'purchases.write');
    END IF;
    RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION purchase_role_defaults() FROM PUBLIC;
CREATE TRIGGER purchase_role_defaults AFTER INSERT ON roles FOR EACH ROW
WHEN (NEW.name IN ('Purchase Manager', 'Accountant', 'Inventory Manager', 'Auditor'))
EXECUTE FUNCTION purchase_role_defaults();

CREATE TABLE pos.suppliers (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id uuid NOT NULL REFERENCES businesses(id),
    name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
    phone text CHECK (length(phone) <= 40),
    email text CHECK (length(email) <= 254),
    address text CHECK (length(address) <= 500),
    tax_number text CHECK (length(tax_number) <= 120),
    status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
    version integer NOT NULL DEFAULT 1 CHECK (version > 0),
    created_by uuid NOT NULL REFERENCES users(id),
    UNIQUE (business_id, id)
);
CREATE UNIQUE INDEX suppliers_name_idx ON suppliers (business_id, lower(name));

CREATE TABLE pos.purchase_orders (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id uuid NOT NULL REFERENCES businesses(id),
    supplier_id uuid NOT NULL,
    warehouse_id uuid NOT NULL,
    supplier_name text NOT NULL,
    number text NOT NULL DEFAULT ('PO-' || upper(left(gen_random_uuid()::text, 12))),
    note text NOT NULL DEFAULT '' CHECK (length(note) <= 500),
    cancelled boolean NOT NULL DEFAULT false,
    client_id uuid NOT NULL,
    payload_hash text NOT NULL,
    created_by uuid NOT NULL REFERENCES users(id),
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (business_id, id),
    UNIQUE (business_id, id, warehouse_id),
    UNIQUE (business_id, client_id),
    UNIQUE (business_id, number),
    FOREIGN KEY (business_id, supplier_id) REFERENCES suppliers(business_id, id),
    FOREIGN KEY (business_id, warehouse_id) REFERENCES warehouses(business_id, id)
);
CREATE INDEX purchase_orders_date_idx ON purchase_orders (business_id, created_at DESC, id);

CREATE TABLE pos.purchase_order_lines (
    business_id uuid NOT NULL,
    order_id uuid NOT NULL,
    product_id uuid NOT NULL,
    product_name text NOT NULL,
    quantity numeric(18,3) NOT NULL CHECK (quantity > 0),
    unit_cost_minor bigint NOT NULL CHECK (unit_cost_minor >= 0),
    PRIMARY KEY (business_id, order_id, product_id),
    FOREIGN KEY (business_id, order_id) REFERENCES purchase_orders(business_id, id),
    FOREIGN KEY (business_id, product_id) REFERENCES products(business_id, id)
);

CREATE TABLE pos.inventory_documents (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id uuid NOT NULL REFERENCES businesses(id),
    kind text NOT NULL CHECK (kind IN ('purchase', 'transfer', 'adjustment', 'count')),
    number text NOT NULL DEFAULT ('ST-' || upper(left(gen_random_uuid()::text, 12))),
    warehouse_id uuid NOT NULL,
    destination_id uuid,
    order_id uuid,
    note text NOT NULL DEFAULT '' CHECK (length(note) <= 500),
    client_id uuid NOT NULL,
    payload_hash text NOT NULL,
    created_by uuid NOT NULL REFERENCES users(id),
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (business_id, id),
    UNIQUE (business_id, client_id),
    UNIQUE (business_id, number),
    CHECK ((kind = 'transfer') = (destination_id IS NOT NULL)),
    CHECK ((kind = 'purchase') = (order_id IS NOT NULL)),
    CHECK (destination_id IS DISTINCT FROM warehouse_id),
    FOREIGN KEY (business_id, warehouse_id) REFERENCES warehouses(business_id, id),
    FOREIGN KEY (business_id, destination_id) REFERENCES warehouses(business_id, id),
    FOREIGN KEY (business_id, order_id, warehouse_id) REFERENCES purchase_orders(business_id, id, warehouse_id)
);
CREATE INDEX inventory_documents_order_idx ON inventory_documents (business_id, order_id) WHERE order_id IS NOT NULL;
CREATE INDEX inventory_documents_date_idx ON inventory_documents (business_id, created_at DESC, id);

CREATE TABLE pos.inventory_document_lines (
    business_id uuid NOT NULL,
    document_id uuid NOT NULL,
    product_id uuid NOT NULL,
    product_name text NOT NULL,
    quantity_delta numeric(18,3) NOT NULL,
    unit_cost_minor bigint NOT NULL CHECK (unit_cost_minor >= 0),
    value_delta_minor bigint NOT NULL,
    counted_quantity numeric(18,3) CHECK (counted_quantity >= 0),
    expected_quantity numeric(18,3) CHECK (expected_quantity >= 0),
    PRIMARY KEY (business_id, document_id, product_id),
    FOREIGN KEY (business_id, document_id) REFERENCES inventory_documents(business_id, id),
    FOREIGN KEY (business_id, product_id) REFERENCES products(business_id, id),
    CHECK ((counted_quantity IS NULL) = (expected_quantity IS NULL)),
    CHECK (counted_quantity IS NULL OR quantity_delta = counted_quantity - expected_quantity)
);

ALTER TABLE inventory_movements
    ADD COLUMN document_id uuid,
    DROP CONSTRAINT inventory_movements_movement_type_check,
    ADD CONSTRAINT inventory_movement_source CHECK (
        (document_id IS NULL AND movement_type IN ('receipt', 'sale')) OR
        (document_id IS NOT NULL AND movement_type IN ('purchase', 'transfer_in', 'transfer_out', 'adjustment', 'count')
         AND sale_id IS NULL AND client_id IS NULL)
    ),
    ADD FOREIGN KEY (business_id, document_id, product_id) REFERENCES inventory_document_lines(business_id, document_id, product_id);

-- Preserve the original receipt/sale checks and extend them to signed document movements.
DO $$
DECLARE legacy_check text;
BEGIN
    SELECT conname INTO STRICT legacy_check FROM pg_constraint
    WHERE conrelid = 'pos.inventory_movements'::regclass AND contype = 'c'
      AND pg_get_constraintdef(oid) LIKE '%movement_type%receipt%quantity_delta%';
    EXECUTE format('ALTER TABLE pos.inventory_movements DROP CONSTRAINT %I', legacy_check);
END;
$$;
ALTER TABLE inventory_movements ADD CONSTRAINT inventory_movement_direction CHECK (
    (movement_type = 'receipt' AND quantity_delta > 0 AND value_delta_minor >= 0 AND sale_id IS NULL)
    OR (movement_type = 'sale' AND quantity_delta < 0 AND value_delta_minor <= 0 AND sale_id IS NOT NULL)
    OR (movement_type IN ('purchase', 'transfer_in') AND quantity_delta > 0 AND value_delta_minor >= 0)
    OR (movement_type = 'transfer_out' AND quantity_delta < 0 AND value_delta_minor <= 0)
    OR (movement_type IN ('adjustment', 'count') AND quantity_delta <> 0 AND quantity_delta * value_delta_minor >= 0)
);
CREATE UNIQUE INDEX inventory_movement_document_line_idx
    ON inventory_movements (business_id, document_id, product_id, movement_type) WHERE document_id IS NOT NULL;

ALTER POLICY stock_movement_insert ON inventory_movements WITH CHECK (
    created_by = pos.context_user_id() AND (
        (movement_type = 'sale' AND pos.has_business_permission(business_id, 'sales.write'))
        OR (movement_type <> 'sale' AND pos.has_business_permission(business_id, 'inventory.write'))
    )
);

ALTER TABLE suppliers ENABLE ROW LEVEL SECURITY;
CREATE POLICY suppliers_read ON suppliers FOR SELECT TO pos_runtime USING (pos.has_business_permission(business_id, 'purchases.read'));
CREATE POLICY suppliers_insert ON suppliers FOR INSERT TO pos_runtime
    WITH CHECK (pos.has_business_permission(business_id, 'purchases.write') AND created_by = pos.context_user_id());
CREATE POLICY suppliers_update ON suppliers FOR UPDATE TO pos_runtime
    USING (pos.has_business_permission(business_id, 'purchases.write')) WITH CHECK (pos.has_business_permission(business_id, 'purchases.write'));
GRANT SELECT, INSERT ON suppliers TO pos_runtime;
GRANT UPDATE (name, phone, email, address, tax_number, status, version) ON suppliers TO pos_runtime;

ALTER TABLE purchase_orders ENABLE ROW LEVEL SECURITY;
CREATE POLICY orders_read ON purchase_orders FOR SELECT TO pos_runtime USING (pos.has_business_permission(business_id, 'purchases.read'));
CREATE POLICY orders_insert ON purchase_orders FOR INSERT TO pos_runtime
    WITH CHECK (pos.has_business_permission(business_id, 'purchases.write') AND created_by = pos.context_user_id());
CREATE POLICY orders_update ON purchase_orders FOR UPDATE TO pos_runtime
    USING (pos.has_business_permission(business_id, 'purchases.write')) WITH CHECK (pos.has_business_permission(business_id, 'purchases.write'));
ALTER TABLE purchase_order_lines ENABLE ROW LEVEL SECURITY;
CREATE POLICY order_lines_read ON purchase_order_lines FOR SELECT TO pos_runtime USING (pos.has_business_permission(business_id, 'purchases.read'));
CREATE POLICY order_lines_insert ON purchase_order_lines FOR INSERT TO pos_runtime WITH CHECK (
    pos.has_business_permission(business_id, 'purchases.write') AND EXISTS (
        SELECT 1 FROM purchase_orders AS po
        WHERE (po.business_id, po.id) = (purchase_order_lines.business_id, purchase_order_lines.order_id)
        AND po.created_by = pos.context_user_id() AND NOT po.cancelled
    )
);
GRANT SELECT, INSERT ON purchase_orders, purchase_order_lines TO pos_runtime;
GRANT UPDATE (cancelled) ON purchase_orders TO pos_runtime;

ALTER TABLE inventory_documents ENABLE ROW LEVEL SECURITY;
CREATE POLICY documents_read ON inventory_documents FOR SELECT TO pos_runtime USING (pos.has_business_permission(business_id, 'inventory.read'));
CREATE POLICY documents_insert ON inventory_documents FOR INSERT TO pos_runtime WITH CHECK (
    pos.has_business_permission(business_id, 'inventory.write') AND created_by = pos.context_user_id()
    AND (kind <> 'purchase' OR pos.has_business_permission(business_id, 'purchases.write'))
);
ALTER TABLE inventory_document_lines ENABLE ROW LEVEL SECURITY;
CREATE POLICY document_lines_read ON inventory_document_lines FOR SELECT TO pos_runtime USING (pos.has_business_permission(business_id, 'inventory.read'));
CREATE POLICY document_lines_insert ON inventory_document_lines FOR INSERT TO pos_runtime WITH CHECK (
    pos.has_business_permission(business_id, 'inventory.write') AND EXISTS (
        SELECT 1 FROM inventory_documents AS d
        WHERE (d.business_id, d.id) = (inventory_document_lines.business_id, inventory_document_lines.document_id)
        AND d.created_by = pos.context_user_id()
    )
);
GRANT SELECT, INSERT ON inventory_documents, inventory_document_lines TO pos_runtime;

CREATE POLICY warehouse_create ON warehouses FOR INSERT TO pos_runtime WITH CHECK (pos.has_business_permission(business_id, 'settings.manage'));
GRANT INSERT (business_id, branch_id, name, code) ON warehouses TO pos_runtime;

INSERT INTO chart_of_accounts (business_id, code, name, type)
SELECT b.id, a.code, a.name, a.type FROM businesses AS b CROSS JOIN
    (VALUES ('2110', 'Goods Received Not Invoiced', 'liability'), ('4100', 'Inventory Gains', 'revenue'), ('5100', 'Inventory Losses', 'expense')) AS a(code,name,type);

CREATE FUNCTION pos.create_business_inventory_accounts() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, pos, pg_temp AS $$
BEGIN
    INSERT INTO chart_of_accounts (business_id, code, name, type) VALUES
        (NEW.id, '2110', 'Goods Received Not Invoiced', 'liability'),
        (NEW.id, '4100', 'Inventory Gains', 'revenue'), (NEW.id, '5100', 'Inventory Losses', 'expense');
    RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION create_business_inventory_accounts() FROM PUBLIC;
CREATE TRIGGER business_inventory_accounts AFTER INSERT ON businesses FOR EACH ROW EXECUTE FUNCTION create_business_inventory_accounts();

CREATE FUNCTION pos.apply_document_movement() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, pos, pg_temp AS $$
BEGIN
    UPDATE inventory_balances SET quantity = quantity + NEW.quantity_delta,
        value_minor = value_minor + NEW.value_delta_minor, updated_at = now()
    WHERE (business_id, warehouse_id, product_id) = (NEW.business_id, NEW.warehouse_id, NEW.product_id);
    IF NOT FOUND THEN
        INSERT INTO inventory_balances (business_id, warehouse_id, product_id, quantity, value_minor)
        VALUES (NEW.business_id, NEW.warehouse_id, NEW.product_id, NEW.quantity_delta, NEW.value_delta_minor);
    END IF;
    RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION apply_document_movement() FROM PUBLIC;
CREATE TRIGGER inventory_document_balance AFTER INSERT ON inventory_movements
FOR EACH ROW WHEN (NEW.document_id IS NOT NULL) EXECUTE FUNCTION apply_document_movement();

CREATE FUNCTION pos.validate_inventory_document() RETURNS trigger LANGUAGE plpgsql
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
                    WHERE a.code = CASE WHEN document.kind = 'purchase' THEN '2110'
                        WHEN m.value_delta_minor > 0 THEN '4100' ELSE '5100' END
                    AND line.credit_minor - line.debit_minor = m.value_delta_minor
                ) = 1
            ) END)
    ) THEN
        RAISE EXCEPTION 'Inventory document % does not match its journal', target_id USING ERRCODE = '23514';
    END IF;
    RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION validate_inventory_document() FROM PUBLIC;
CREATE CONSTRAINT TRIGGER inventory_document_complete AFTER INSERT ON inventory_documents
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION validate_inventory_document();
CREATE CONSTRAINT TRIGGER inventory_document_lines_complete AFTER INSERT ON inventory_document_lines
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION validate_inventory_document();
CREATE CONSTRAINT TRIGGER inventory_doc_movement_complete AFTER INSERT ON inventory_movements
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.document_id IS NOT NULL) EXECUTE FUNCTION validate_inventory_document();

CREATE FUNCTION pos.guard_receiving_order() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, pos, pg_temp AS $$
BEGIN
    PERFORM 1 FROM purchase_orders WHERE (business_id, id, warehouse_id) = (NEW.business_id, NEW.order_id, NEW.warehouse_id)
        AND NOT cancelled FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Purchase order is unavailable for receiving' USING ERRCODE = '23514'; END IF;
    RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION guard_receiving_order() FROM PUBLIC;
CREATE TRIGGER inventory_receiving_order BEFORE INSERT ON inventory_documents
FOR EACH ROW WHEN (NEW.kind = 'purchase') EXECUTE FUNCTION guard_receiving_order();

CREATE FUNCTION pos.require_order_lines() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, pos, pg_temp AS $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM purchase_order_lines WHERE (business_id, order_id) = (NEW.business_id, NEW.id)) THEN
        RAISE EXCEPTION 'Purchase order requires lines' USING ERRCODE = '23514';
    END IF;
    RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION require_order_lines() FROM PUBLIC;
CREATE CONSTRAINT TRIGGER purchase_order_complete AFTER INSERT ON purchase_orders
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION require_order_lines();
