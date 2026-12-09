SET LOCAL search_path = pg_catalog, pos, pg_temp;

INSERT INTO permissions (key) VALUES ('cash.register');
INSERT INTO role_permissions (business_id, role_id, permission_key)
SELECT business_id, id, 'cash.register' FROM roles
WHERE name IN ('Business Owner', 'Business Admin', 'Branch Manager', 'Cashier');

CREATE FUNCTION pos.cash_register_role_default() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pos, pg_temp AS $$
BEGIN
    INSERT INTO role_permissions (business_id, role_id, permission_key)
    VALUES (NEW.business_id, NEW.id, 'cash.register');
    RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION cash_register_role_default() FROM PUBLIC;
CREATE TRIGGER cash_register_role_default AFTER INSERT ON roles FOR EACH ROW
WHEN (NEW.name = 'Cashier') EXECUTE FUNCTION cash_register_role_default();

CREATE TABLE pos.cash_register_shifts (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id uuid NOT NULL,
    branch_id uuid NOT NULL,
    cashier_id uuid NOT NULL REFERENCES users(id),
    label text NOT NULL CHECK (length(btrim(label)) BETWEEN 1 AND 60),
    opening_minor bigint NOT NULL CHECK (opening_minor >= 0),
    opened_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    opening_command uuid NOT NULL,
    counted_minor bigint CHECK (counted_minor >= 0),
    expected_minor numeric,
    closed_at timestamptz,
    closing_command uuid,
    UNIQUE (business_id, id),
    UNIQUE (business_id, opening_command),
    UNIQUE (business_id, closing_command),
    CHECK (num_nonnulls(counted_minor, expected_minor, closed_at, closing_command) IN (0, 4)),
    FOREIGN KEY (business_id, branch_id) REFERENCES branches(business_id, id)
);
CREATE UNIQUE INDEX cash_active_cashier_idx ON cash_register_shifts (business_id, branch_id, cashier_id) WHERE closed_at IS NULL;
CREATE UNIQUE INDEX cash_active_drawer_idx ON cash_register_shifts (business_id, branch_id, lower(label)) WHERE closed_at IS NULL;
CREATE INDEX cash_shift_history_idx ON cash_register_shifts (business_id, branch_id, opened_at DESC, id);

CREATE TABLE pos.cash_register_activity (
    business_id uuid NOT NULL,
    shift_id uuid NOT NULL,
    journal_id uuid NOT NULL,
    PRIMARY KEY (business_id, journal_id),
    FOREIGN KEY (business_id, shift_id) REFERENCES cash_register_shifts(business_id, id),
    FOREIGN KEY (business_id, journal_id) REFERENCES journal_entries(business_id, id)
);
CREATE INDEX cash_register_activity_shift_idx ON cash_register_activity (business_id, shift_id);

ALTER TABLE cash_register_shifts ENABLE ROW LEVEL SECURITY;
ALTER TABLE cash_register_activity ENABLE ROW LEVEL SECURITY;
CREATE POLICY cash_shifts_read ON cash_register_shifts FOR SELECT TO pos_runtime
USING (pos.has_business_permission(business_id, 'accounting.read')
    OR (cashier_id = pos.context_user_id() AND pos.has_business_permission(business_id, 'cash.register')));
CREATE POLICY cash_activity_read ON cash_register_activity FOR SELECT TO pos_runtime USING (
    EXISTS (SELECT 1 FROM cash_register_shifts AS shift WHERE (shift.business_id, shift.id) = (cash_register_activity.business_id, cash_register_activity.shift_id))
);
GRANT SELECT ON cash_register_shifts, cash_register_activity TO pos_runtime;

CREATE FUNCTION pos.lock_cash_register(scope_id uuid, branch uuid, cashier uuid) RETURNS void
LANGUAGE sql SET search_path = pg_catalog, pos, pg_temp AS $$
    SELECT pg_advisory_xact_lock(hashtextextended('pos:register:' || $1::text || ':' || $2::text || ':' || $3::text, 0))
$$;

CREATE FUNCTION pos.cash_register_totals(scope_id uuid, shift_id uuid) RETURNS TABLE (received numeric, refunded numeric)
LANGUAGE sql STABLE SET search_path = pg_catalog, pos, pg_temp AS $$
    SELECT COALESCE(sum(line.debit_minor), 0), COALESCE(sum(line.credit_minor), 0)
    FROM cash_register_activity AS activity
    JOIN journal_entry_lines AS line ON (line.business_id, line.journal_entry_id) = (activity.business_id, activity.journal_id)
    JOIN chart_of_accounts AS account ON (account.business_id, account.id) = (line.business_id, line.account_id)
    WHERE (activity.business_id, activity.shift_id) = ($1, $2) AND account.code = '1000'
$$;

CREATE FUNCTION pos.attach_cash_register_activity() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pos, pg_temp AS $$
DECLARE
    branch uuid;
    cashier uuid;
BEGIN
    IF NEW.source_sale_id IS NOT NULL THEN
        SELECT branch_id, cashier_id INTO STRICT branch, cashier
        FROM sales WHERE (business_id, id) = (NEW.business_id, NEW.source_sale_id);
    ELSIF NEW.source_sale_return_id IS NOT NULL THEN
        SELECT sale.branch_id, r.created_by INTO STRICT branch, cashier
        FROM sale_returns AS r JOIN sales AS sale ON (sale.business_id, sale.id) = (r.business_id, r.sale_id)
        WHERE (r.business_id, r.id) = (NEW.business_id, NEW.source_sale_return_id);
    ELSE
        RETURN NEW;
    END IF;
    PERFORM lock_cash_register(NEW.business_id, branch, cashier);
    INSERT INTO cash_register_activity (business_id, shift_id, journal_id)
    SELECT NEW.business_id, id, NEW.id FROM cash_register_shifts
    WHERE (business_id, branch_id, cashier_id) = (NEW.business_id, branch, cashier) AND closed_at IS NULL;
    RETURN NEW;
END;
$$;
CREATE TRIGGER journal_cash_register_activity AFTER INSERT ON journal_entries
FOR EACH ROW EXECUTE FUNCTION attach_cash_register_activity();

CREATE FUNCTION pos.open_cash_register(scope_id uuid, branch uuid, drawer text, opening bigint, command uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pos, pg_temp AS $$
DECLARE
    actor uuid := context_user_id();
    result cash_register_shifts%ROWTYPE;
BEGIN
    IF NOT COALESCE(has_business_permission(scope_id, 'cash.register'), false) THEN
        RAISE EXCEPTION 'Cash register permission required' USING ERRCODE = '42501';
    END IF;
    PERFORM lock_cash_register(scope_id, branch, actor);
    SELECT * INTO result FROM cash_register_shifts WHERE (business_id, opening_command) = (scope_id, command);
    IF FOUND THEN
        IF (result.branch_id, result.cashier_id, result.label, result.opening_minor) IS DISTINCT FROM (branch, actor, btrim(drawer), opening) THEN
            RAISE EXCEPTION 'Cash register command already used' USING ERRCODE = 'P0421';
        END IF;
        RETURN result.id;
    END IF;
    INSERT INTO cash_register_shifts (business_id, branch_id, cashier_id, label, opening_minor, opening_command)
    VALUES (scope_id, branch, actor, btrim(drawer), opening, command) RETURNING * INTO result;
    RETURN result.id;
END;
$$;

CREATE FUNCTION pos.close_cash_register(scope_id uuid, selected_shift uuid, counted bigint, command uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pos, pg_temp AS $$
DECLARE
    actor uuid := context_user_id();
    result cash_register_shifts%ROWTYPE;
BEGIN
    IF NOT COALESCE(has_business_permission(scope_id, 'cash.register'), false) THEN
        RAISE EXCEPTION 'Cash register permission required' USING ERRCODE = '42501';
    END IF;
    SELECT * INTO result FROM cash_register_shifts WHERE (business_id, id, cashier_id) = (scope_id, selected_shift, actor);
    IF NOT FOUND THEN RAISE EXCEPTION 'Cash shift not found' USING ERRCODE = 'P0422'; END IF;
    PERFORM lock_cash_register(scope_id, result.branch_id, actor);
    SELECT * INTO STRICT result FROM cash_register_shifts WHERE (business_id, id) = (scope_id, selected_shift) FOR UPDATE;
    IF result.closed_at IS NOT NULL THEN
        IF (result.counted_minor, result.closing_command) IS DISTINCT FROM (counted, command) THEN
            RAISE EXCEPTION 'Cash shift already closed' USING ERRCODE = 'P0423';
        END IF;
        RETURN result.id;
    END IF;
    UPDATE cash_register_shifts AS shift SET counted_minor = counted,
        expected_minor = opening_minor + totals.received - totals.refunded,
        closed_at = clock_timestamp(), closing_command = command
    FROM cash_register_totals(scope_id, selected_shift) AS totals
    WHERE (shift.business_id, shift.id) = (scope_id, selected_shift);
    RETURN result.id;
END;
$$;

REVOKE ALL ON FUNCTION lock_cash_register(uuid, uuid, uuid), cash_register_totals(uuid, uuid),
    attach_cash_register_activity(), open_cash_register(uuid, uuid, text, bigint, uuid),
    close_cash_register(uuid, uuid, bigint, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION cash_register_totals(uuid, uuid), open_cash_register(uuid, uuid, text, bigint, uuid),
    close_cash_register(uuid, uuid, bigint, uuid) TO pos_runtime;
