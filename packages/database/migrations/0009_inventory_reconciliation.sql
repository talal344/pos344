SET LOCAL search_path = pg_catalog, pos, pg_temp;

CREATE OR REPLACE FUNCTION pos.apply_document_movement() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, pos, pg_temp AS $$
DECLARE
    prior inventory_balances%ROWTYPE;
    expected_value numeric;
BEGIN
    SELECT * INTO prior FROM inventory_balances
    WHERE (business_id, warehouse_id, product_id) = (NEW.business_id, NEW.warehouse_id, NEW.product_id) FOR UPDATE;
    IF NEW.quantity_delta < 0 THEN
        IF prior.quantity IS NULL OR prior.quantity < -NEW.quantity_delta THEN
            RAISE EXCEPTION 'Stock cannot go below zero' USING ERRCODE = '23514';
        END IF;
        expected_value := -div(2 * prior.value_minor::numeric * -NEW.quantity_delta + prior.quantity, 2 * prior.quantity);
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

CREATE FUNCTION pos.validate_count_baseline() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, pos, pg_temp AS $$
DECLARE
    physical numeric;
BEGIN
    PERFORM pg_advisory_xact_lock(hashtextextended('pos:' || NEW.business_id || ':product:' || NEW.product_id, 0));
    SELECT b.quantity INTO physical FROM inventory_documents d
    JOIN inventory_balances b ON (b.business_id, b.warehouse_id, b.product_id) = (d.business_id, d.warehouse_id, NEW.product_id)
    WHERE (d.business_id, d.id) = (NEW.business_id, NEW.document_id);
    IF NEW.expected_quantity <> COALESCE(physical, 0) THEN
        RAISE EXCEPTION 'Stock count baseline changed' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION validate_count_baseline() FROM PUBLIC;
CREATE TRIGGER stock_count_baseline BEFORE INSERT ON inventory_document_lines
FOR EACH ROW WHEN (NEW.expected_quantity IS NOT NULL) EXECUTE FUNCTION validate_count_baseline();

CREATE FUNCTION pos.guard_inventory_journal_changes() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, pos, pg_temp AS $$
DECLARE
    entry_id uuid;
    movement inventory_movements%ROWTYPE;
BEGIN
    IF TG_TABLE_NAME = 'journal_entries' THEN entry_id := NEW.id;
    ELSE entry_id := NEW.journal_entry_id;
    END IF;
    SELECT m.* INTO movement FROM journal_entries j
    JOIN inventory_movements m ON (m.business_id, m.id) = (j.business_id, j.source_inventory_movement_id)
    WHERE (j.business_id, j.id) = (NEW.business_id, entry_id) AND m.document_id IS NOT NULL;
    IF NOT FOUND THEN RETURN NULL; END IF;

    IF movement.value_delta_minor = 0 OR movement.movement_type IN ('transfer_out', 'transfer_in') OR NOT EXISTS (
        SELECT 1 FROM journal_entry_lines l
        JOIN chart_of_accounts a ON (a.business_id, a.id) = (l.business_id, l.account_id)
        WHERE (l.business_id, l.journal_entry_id) = (NEW.business_id, entry_id)
        HAVING count(*) = 2
            AND count(*) FILTER (WHERE a.code = '1200' AND l.debit_minor - l.credit_minor = movement.value_delta_minor) = 1
            AND count(*) FILTER (WHERE a.code = CASE WHEN movement.movement_type = 'purchase' THEN '2110'
                WHEN movement.value_delta_minor > 0 THEN '4100' ELSE '5100' END
                AND l.credit_minor - l.debit_minor = movement.value_delta_minor) = 1
    ) THEN
        RAISE EXCEPTION 'Journal does not match its inventory movement' USING ERRCODE = '23514';
    END IF;
    RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION guard_inventory_journal_changes() FROM PUBLIC;
CREATE CONSTRAINT TRIGGER inventory_journal_exact AFTER INSERT ON journal_entries
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION guard_inventory_journal_changes();
CREATE CONSTRAINT TRIGGER inventory_journal_lines_exact AFTER INSERT ON journal_entry_lines
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION guard_inventory_journal_changes();
