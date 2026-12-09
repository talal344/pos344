SET LOCAL search_path = pg_catalog, pos, pg_temp;

INSERT INTO permissions (key) VALUES ('sales.return');
INSERT INTO role_permissions (business_id, role_id, permission_key)
SELECT business_id, id, 'sales.return' FROM roles
WHERE name IN ('Business Owner', 'Business Admin', 'Branch Manager');

CREATE TABLE pos.sale_returns (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id uuid NOT NULL,
    sale_id uuid NOT NULL,
    warehouse_id uuid NOT NULL,
    client_id uuid NOT NULL,
    reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 500),
    created_by uuid NOT NULL REFERENCES users(id),
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (business_id, id),
    UNIQUE (business_id, id, warehouse_id),
    UNIQUE (business_id, sale_id),
    UNIQUE (business_id, client_id),
    UNIQUE (business_id, id, sale_id),
    FOREIGN KEY (business_id, sale_id, warehouse_id) REFERENCES sales(business_id, id, warehouse_id)
);
CREATE INDEX sale_returns_date_idx ON sale_returns (business_id, created_at DESC, id DESC);
ALTER TABLE sale_payments ADD UNIQUE (business_id, sale_id, id);

CREATE TABLE pos.sale_return_payments (
    business_id uuid NOT NULL,
    return_id uuid NOT NULL,
    sale_id uuid NOT NULL,
    payment_id uuid NOT NULL,
    method text NOT NULL CHECK (method IN ('cash', 'card', 'bank_transfer')),
    reference text,
    PRIMARY KEY (business_id, return_id, payment_id),
    CHECK ((method = 'cash' AND reference IS NULL) OR
           (method <> 'cash' AND reference IS NOT NULL AND reference COLLATE "C" ~ '^[A-Za-z0-9][A-Za-z0-9._/-]{0,63}$')),
    FOREIGN KEY (business_id, return_id, sale_id) REFERENCES sale_returns(business_id, id, sale_id),
    FOREIGN KEY (business_id, sale_id, payment_id) REFERENCES sale_payments(business_id, sale_id, id)
);
CREATE UNIQUE INDEX sale_return_reference_idx ON sale_return_payments (business_id, method, reference)
WHERE reference IS NOT NULL;

ALTER TABLE sale_returns ENABLE ROW LEVEL SECURITY;
ALTER TABLE sale_return_payments ENABLE ROW LEVEL SECURITY;
CREATE POLICY sale_returns_read ON sale_returns FOR SELECT TO pos_runtime USING (
    pos.has_business_access(business_id)
);
CREATE POLICY sale_refunds_read ON sale_return_payments FOR SELECT TO pos_runtime USING (
    pos.has_business_permission(business_id, 'sales.read') OR pos.has_business_permission(business_id, 'sales.return')
);
GRANT SELECT ON sale_returns, sale_return_payments TO pos_runtime;

ALTER TABLE inventory_movements ADD COLUMN sale_return_id uuid,
    DROP CONSTRAINT inventory_movement_source, DROP CONSTRAINT inventory_movement_direction,
    ADD CONSTRAINT inventory_movement_source CHECK (
        (sale_return_id IS NULL AND (
            (document_id IS NULL AND movement_type IN ('receipt', 'sale')) OR
            (document_id IS NOT NULL AND movement_type IN ('purchase', 'transfer_in', 'transfer_out', 'adjustment', 'count')
             AND sale_id IS NULL AND client_id IS NULL)
        )) OR (sale_return_id IS NOT NULL AND movement_type = 'sale_return' AND document_id IS NULL AND sale_id IS NULL AND client_id IS NULL)
    ),
    ADD CONSTRAINT inventory_movement_direction CHECK (
        (movement_type = 'receipt' AND quantity_delta > 0 AND value_delta_minor >= 0 AND sale_id IS NULL)
        OR (movement_type = 'sale' AND quantity_delta < 0 AND value_delta_minor <= 0 AND sale_id IS NOT NULL)
        OR (movement_type IN ('purchase', 'transfer_in', 'sale_return') AND quantity_delta > 0 AND value_delta_minor >= 0)
        OR (movement_type = 'transfer_out' AND quantity_delta < 0 AND value_delta_minor <= 0)
        OR (movement_type IN ('adjustment', 'count') AND quantity_delta <> 0 AND quantity_delta * value_delta_minor >= 0)
    ),
    ADD FOREIGN KEY (business_id, sale_return_id, warehouse_id) REFERENCES sale_returns(business_id, id, warehouse_id);
CREATE UNIQUE INDEX sale_return_movement_idx ON inventory_movements (business_id, sale_return_id, product_id)
WHERE sale_return_id IS NOT NULL;

ALTER POLICY stock_movement_insert ON inventory_movements WITH CHECK (
    sale_return_id IS NULL AND created_by = pos.context_user_id() AND (
        (movement_type = 'sale' AND pos.has_business_permission(business_id, 'sales.write'))
        OR (movement_type <> 'sale' AND pos.has_business_permission(business_id, 'inventory.write'))
    )
);
ALTER POLICY stock_tag_movements_insert ON stock_tag_movements WITH CHECK (
    EXISTS (SELECT 1 FROM inventory_movements AS m WHERE (m.business_id, m.id) = (stock_tag_movements.business_id, stock_tag_movements.movement_id)
        AND m.sale_return_id IS NULL AND m.created_by = pos.context_user_id()
        AND NOT EXISTS (SELECT 1 FROM sale_returns r WHERE (r.business_id, r.sale_id) = (m.business_id, m.sale_id))
        AND (
            (m.movement_type = 'sale' AND pos.has_business_permission(m.business_id, 'sales.write'))
            OR (m.movement_type <> 'sale' AND pos.has_business_permission(m.business_id, 'inventory.write'))
        ))
);

DO $$
DECLARE source_check text;
BEGIN
    SELECT conname INTO STRICT source_check FROM pg_constraint
    WHERE conrelid = 'pos.journal_entries'::regclass AND contype = 'c'
      AND pg_get_constraintdef(oid) LIKE '%num_nonnulls(source_sale_id, source_inventory_movement_id)%';
    EXECUTE format('ALTER TABLE pos.journal_entries DROP CONSTRAINT %I', source_check);
END;
$$;

ALTER TABLE journal_entries ADD COLUMN source_sale_return_id uuid,
    ADD CONSTRAINT journal_source CHECK (num_nonnulls(source_sale_id, source_inventory_movement_id, source_sale_return_id) = 1),
    ADD UNIQUE (business_id, source_sale_return_id),
    ADD FOREIGN KEY (business_id, source_sale_return_id) REFERENCES sale_returns(business_id, id);

ALTER POLICY journal_insert ON journal_entries WITH CHECK (
    source_sale_return_id IS NULL AND created_by = pos.context_user_id() AND (
        (source_sale_id IS NOT NULL AND pos.has_business_permission(business_id, 'sales.write'))
        OR (source_inventory_movement_id IS NOT NULL AND pos.has_business_permission(business_id, 'inventory.write')
            AND EXISTS (SELECT 1 FROM inventory_movements m
                WHERE (m.business_id, m.id) = (journal_entries.business_id, journal_entries.source_inventory_movement_id)
                AND m.sale_return_id IS NULL))
    )
);

ALTER POLICY journal_lines_insert ON journal_entry_lines WITH CHECK (
    (pos.has_business_permission(business_id, 'sales.write') OR pos.has_business_permission(business_id, 'inventory.write'))
    AND NOT EXISTS (
        SELECT 1 FROM journal_entries j LEFT JOIN sale_returns r ON (r.business_id, r.sale_id) = (j.business_id, j.source_sale_id)
        WHERE (j.business_id, j.id) = (journal_entry_lines.business_id, journal_entry_lines.journal_entry_id)
          AND (j.source_sale_return_id IS NOT NULL OR r.id IS NOT NULL)
    )
);

-- The return is inserted only by the authorized posting function. This deferred check also
-- protects against a concurrent append to the original sale journal during the reversal.
CREATE FUNCTION pos.check_reversal_journal() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pos, pg_temp AS $$
DECLARE
    original_entry uuid;
    reversing_entry uuid;
BEGIN
    SELECT original.id, reversal.id INTO original_entry, reversing_entry
    FROM journal_entries affected
    JOIN sale_returns r ON r.business_id = affected.business_id
      AND (r.id = affected.source_sale_return_id OR r.sale_id = affected.source_sale_id)
    JOIN journal_entries original ON (original.business_id, original.source_sale_id) = (r.business_id, r.sale_id)
    JOIN journal_entries reversal ON (reversal.business_id, reversal.source_sale_return_id) = (r.business_id, r.id)
    WHERE (affected.business_id, affected.id) = (NEW.business_id, NEW.journal_entry_id);
    IF NOT FOUND THEN RETURN NULL; END IF;

    IF EXISTS (
        SELECT account_id, debit_minor, credit_minor FROM journal_entry_lines
        WHERE (business_id, journal_entry_id) = (NEW.business_id, original_entry)
        EXCEPT ALL
        SELECT account_id, credit_minor, debit_minor FROM journal_entry_lines
        WHERE (business_id, journal_entry_id) = (NEW.business_id, reversing_entry)
    ) OR EXISTS (
        SELECT account_id, credit_minor, debit_minor FROM journal_entry_lines
        WHERE (business_id, journal_entry_id) = (NEW.business_id, reversing_entry)
        EXCEPT ALL
        SELECT account_id, debit_minor, credit_minor FROM journal_entry_lines
        WHERE (business_id, journal_entry_id) = (NEW.business_id, original_entry)
    ) THEN
        RAISE EXCEPTION 'Return journal must exactly reverse the original sale journal' USING ERRCODE = '23514';
    END IF;
    RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION check_reversal_journal() FROM PUBLIC;
CREATE CONSTRAINT TRIGGER sale_return_journal_matches AFTER INSERT ON journal_entry_lines
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_reversal_journal();

CREATE FUNCTION pos.post_sale_return(
    scope_id uuid, original_sale_id uuid, command_id uuid, return_reason text, refund_references jsonb
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pos, pg_temp AS $$
DECLARE
    actor uuid := pos.context_user_id();
    prior sale_returns%ROWTYPE;
    original sales%ROWTYPE;
    original_journal uuid;
    return_id uuid;
    return_journal uuid;
    original_movement inventory_movements%ROWTYPE;
    new_movement uuid;
BEGIN
    IF NOT COALESCE(pos.has_business_permission(scope_id, 'sales.return'), false) THEN
        RAISE EXCEPTION 'Sale return permission required' USING ERRCODE = '42501';
    END IF;
    IF command_id IS NULL OR return_reason IS NULL OR length(btrim(return_reason)) NOT BETWEEN 1 AND 500
       OR refund_references IS NULL OR jsonb_typeof(refund_references) <> 'object' THEN
        RAISE EXCEPTION 'Invalid return details' USING ERRCODE = '23514';
    END IF;

    PERFORM pg_advisory_xact_lock(hashtextextended('pos:' || scope_id || ':return-command:' || command_id, 0));
    PERFORM pg_advisory_xact_lock(hashtextextended('pos:' || scope_id || ':sale-return:' || original_sale_id, 0));
    SELECT * INTO prior FROM sale_returns WHERE (business_id, client_id) = (scope_id, command_id);
    IF FOUND THEN
        IF prior.created_by <> actor OR prior.sale_id <> original_sale_id OR prior.reason <> btrim(return_reason)
           OR refund_references <> (SELECT COALESCE(jsonb_object_agg(p.payment_id::text, p.reference), '{}'::jsonb)
                FROM sale_return_payments p WHERE (p.business_id, p.return_id) = (scope_id, prior.id) AND p.reference IS NOT NULL) THEN
            RAISE EXCEPTION 'Return command already used' USING ERRCODE = '23505', CONSTRAINT = 'sale_return_command_conflict';
        END IF;
        RETURN prior.id;
    END IF;

    SELECT * INTO original FROM sales WHERE (business_id, id) = (scope_id, original_sale_id);
    IF NOT FOUND THEN RAISE EXCEPTION 'Sale not found' USING ERRCODE = 'P0002'; END IF;
    IF EXISTS (SELECT 1 FROM sale_returns WHERE (business_id, sale_id) = (scope_id, original_sale_id)) THEN
        RAISE EXCEPTION 'Sale already returned' USING ERRCODE = '23505', CONSTRAINT = 'sale_already_returned';
    END IF;
    IF (SELECT count(*) FROM jsonb_each(refund_references)) <>
        (SELECT count(*) FROM sale_payments p WHERE (p.business_id, p.sale_id) = (scope_id, original_sale_id) AND p.method <> 'cash')
        OR EXISTS (
            SELECT 1 FROM sale_payments p WHERE (p.business_id, p.sale_id) = (scope_id, original_sale_id) AND p.method <> 'cash'
              AND (jsonb_typeof(refund_references -> p.id::text) IS DISTINCT FROM 'string'
                   OR NOT ((refund_references ->> p.id::text) COLLATE "C" ~ '^[A-Za-z0-9][A-Za-z0-9._/-]{0,63}$'))
        )
    THEN
        RAISE EXCEPTION 'Each noncash payment requires its own refund reference' USING ERRCODE = '23514', CONSTRAINT = 'sale_return_refund_references';
    END IF;

    SELECT id INTO STRICT original_journal FROM journal_entries
    WHERE (business_id, source_sale_id) = (scope_id, original_sale_id) FOR UPDATE;
    INSERT INTO sale_returns (business_id, sale_id, warehouse_id, client_id, reason, created_by)
    VALUES (scope_id, original.id, original.warehouse_id, command_id, btrim(return_reason), actor) RETURNING id INTO return_id;
    INSERT INTO sale_return_payments (business_id, return_id, sale_id, payment_id, method, reference)
    SELECT p.business_id, return_id, p.sale_id, p.id, p.method, refund_references ->> p.id::text
    FROM sale_payments p WHERE (p.business_id, p.sale_id) = (scope_id, original_sale_id);

    FOR original_movement IN SELECT m.* FROM inventory_movements m
        WHERE (m.business_id, m.sale_id) = (scope_id, original_sale_id) ORDER BY m.product_id
    LOOP
        PERFORM pg_advisory_xact_lock(hashtextextended('pos:' || scope_id || ':product:' || original_movement.product_id, 0));
        IF EXISTS (SELECT 1 FROM products p WHERE (p.business_id, p.id) = (scope_id, original_movement.product_id) AND p.status = 'archived') THEN
            RAISE EXCEPTION 'Return contains an archived product' USING ERRCODE = '23514', CONSTRAINT = 'sale_return_archived_product';
        END IF;
        IF EXISTS (
            SELECT 1 FROM stock_tag_movements a JOIN stock_tags t ON (t.business_id, t.product_id, t.id) = (a.business_id, a.product_id, a.tag_id)
            JOIN stock_tag_balances b ON (b.business_id, b.product_id, b.tag_id) = (t.business_id, t.product_id, t.id)
            WHERE (a.business_id, a.movement_id) = (scope_id, original_movement.id) AND t.kind = 'serial' AND b.quantity > 0
        ) THEN
            RAISE EXCEPTION 'A returned serial is already in stock' USING ERRCODE = '23514', CONSTRAINT = 'sale_return_serial_in_stock';
        END IF;
        INSERT INTO inventory_balances AS b (business_id, warehouse_id, product_id, quantity, value_minor)
        VALUES (scope_id, original.warehouse_id, original_movement.product_id, -original_movement.quantity_delta, -original_movement.value_delta_minor)
        ON CONFLICT (business_id, warehouse_id, product_id) DO UPDATE SET
            quantity = b.quantity + EXCLUDED.quantity, value_minor = b.value_minor + EXCLUDED.value_minor, updated_at = now();
        INSERT INTO inventory_movements (business_id, warehouse_id, product_id, movement_type, quantity_delta,
            unit_cost_minor, value_delta_minor, sale_return_id, created_by)
        VALUES (scope_id, original.warehouse_id, original_movement.product_id, 'sale_return', -original_movement.quantity_delta,
            original_movement.unit_cost_minor, -original_movement.value_delta_minor, return_id, actor)
        RETURNING id INTO new_movement;
        INSERT INTO stock_tag_movements (business_id, movement_id, product_id, tag_id, quantity_delta)
        SELECT a.business_id, new_movement, a.product_id, a.tag_id, -a.quantity_delta FROM stock_tag_movements a
        WHERE (a.business_id, a.movement_id) = (scope_id, original_movement.id);
    END LOOP;

    INSERT INTO journal_entries (business_id, source_sale_return_id, description, created_by)
    VALUES (scope_id, return_id, 'Full return of ' || original.number, actor) RETURNING id INTO return_journal;
    INSERT INTO journal_entry_lines (business_id, journal_entry_id, account_id, debit_minor, credit_minor)
    SELECT l.business_id, return_journal, l.account_id, l.credit_minor, l.debit_minor
    FROM journal_entry_lines l WHERE (l.business_id, l.journal_entry_id) = (scope_id, original_journal);
    INSERT INTO audit_logs (business_id, actor_id, action, entity_type, entity_id, details)
    VALUES (scope_id, actor, 'post', 'sale_return', return_id, jsonb_build_object('saleId', original_sale_id));
    RETURN return_id;
END;
$$;
REVOKE ALL ON FUNCTION post_sale_return(uuid, uuid, uuid, text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION post_sale_return(uuid, uuid, uuid, text, jsonb) TO pos_runtime;
