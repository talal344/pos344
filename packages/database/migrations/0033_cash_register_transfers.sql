SET LOCAL search_path = pg_catalog, pos, pg_temp;

INSERT INTO chart_of_accounts (business_id, code, name, type)
SELECT id, '1005', 'Cash Drawer Transfer Clearing', 'asset' FROM businesses;

CREATE FUNCTION pos.create_drawer_clearing_account() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pos, pg_temp AS $$
BEGIN
    INSERT INTO chart_of_accounts (business_id, code, name, type)
    VALUES (NEW.id, '1005', 'Cash Drawer Transfer Clearing', 'asset');
    RETURN NEW;
END;
$$;
CREATE TRIGGER business_drawer_clearing_account AFTER INSERT ON businesses
FOR EACH ROW EXECUTE FUNCTION pos.create_drawer_clearing_account();

CREATE TABLE pos.cash_register_transfers (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id uuid NOT NULL,
    shift_id uuid NOT NULL,
    command_id uuid NOT NULL,
    direction text NOT NULL CHECK (direction IN ('in', 'out')),
    amount_minor bigint NOT NULL CHECK (amount_minor BETWEEN 1 AND 99999999999999),
    reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 250),
    actor_id uuid NOT NULL REFERENCES users(id),
    reverses_id uuid,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    UNIQUE (business_id, id),
    UNIQUE (business_id, shift_id, id),
    UNIQUE (business_id, command_id),
    UNIQUE (business_id, reverses_id),
    FOREIGN KEY (business_id, shift_id) REFERENCES cash_register_shifts(business_id, id),
    FOREIGN KEY (business_id, shift_id, reverses_id) REFERENCES cash_register_transfers(business_id, shift_id, id),
    CHECK (reverses_id IS DISTINCT FROM id)
);
CREATE INDEX cash_register_transfer_history_idx ON cash_register_transfers (business_id, shift_id, created_at DESC, id DESC);

ALTER TABLE cash_register_transfers ENABLE ROW LEVEL SECURITY;
CREATE POLICY cash_register_transfers_read ON cash_register_transfers FOR SELECT TO pos_runtime
USING (EXISTS (
    SELECT 1 FROM cash_register_shifts shift
    WHERE (shift.business_id, shift.id) = (cash_register_transfers.business_id, cash_register_transfers.shift_id)
));
GRANT SELECT ON cash_register_transfers TO pos_runtime;

ALTER TABLE journal_entries ADD COLUMN source_register_transfer_id uuid,
    DROP CONSTRAINT journal_source,
    ADD CONSTRAINT journal_source CHECK (num_nonnulls(source_sale_id, source_inventory_movement_id,
        source_sale_return_id, source_payable_id, source_receivable_id, source_register_transfer_id) = 1),
    ADD UNIQUE (business_id, source_register_transfer_id),
    ADD FOREIGN KEY (business_id, source_register_transfer_id) REFERENCES cash_register_transfers(business_id, id);

ALTER POLICY journal_lines_insert ON journal_entry_lines WITH CHECK (
    (pos.has_business_permission(business_id, 'sales.write') OR pos.has_business_permission(business_id, 'inventory.write'))
    AND NOT EXISTS (
        SELECT 1 FROM journal_entries j LEFT JOIN sale_returns r ON (r.business_id, r.sale_id) = (j.business_id, j.source_sale_id)
        WHERE (j.business_id, j.id) = (journal_entry_lines.business_id, journal_entry_lines.journal_entry_id)
          AND (j.source_sale_return_id IS NOT NULL OR r.id IS NOT NULL OR j.source_payable_id IS NOT NULL
            OR j.source_receivable_id IS NOT NULL OR j.source_register_transfer_id IS NOT NULL)
    )
);

CREATE FUNCTION pos.cash_register_transfer_totals(scope_id uuid, selected_shift uuid)
RETURNS TABLE (cash_in numeric, cash_out numeric)
LANGUAGE sql STABLE SET search_path = pg_catalog, pos, pg_temp AS $$
    SELECT COALESCE(sum(amount_minor) FILTER (WHERE direction = 'in'), 0),
        COALESCE(sum(amount_minor) FILTER (WHERE direction = 'out'), 0)
    FROM cash_register_transfers WHERE (business_id, shift_id) = (scope_id, selected_shift)
$$;

CREATE OR REPLACE FUNCTION pos.close_cash_register(scope_id uuid, selected_shift uuid, counted bigint, command uuid) RETURNS uuid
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
        expected_minor = opening_minor + sales.received - sales.refunded + transfers.cash_in - transfers.cash_out,
        closed_at = clock_timestamp(), closing_command = command
    FROM cash_register_totals(scope_id, selected_shift) AS sales
    CROSS JOIN cash_register_transfer_totals(scope_id, selected_shift) AS transfers
    WHERE (shift.business_id, shift.id) = (scope_id, selected_shift);
    RETURN result.id;
END;
$$;

CREATE FUNCTION pos.post_cash_register_transfer(scope_id uuid, selected_shift uuid, flow text, units bigint,
    memo text, command uuid, reverse_target uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pos, pg_temp AS $$
DECLARE
    actor uuid := context_user_id();
    shift cash_register_shifts%ROWTYPE;
    transfer cash_register_transfers%ROWTYPE;
    drawer_account uuid;
    clearing_account uuid;
    journal uuid;
    expected numeric;
BEGIN
    IF pos.has_business_permission(scope_id, 'cash.register') IS DISTINCT FROM true THEN
        RAISE EXCEPTION 'Cash register permission required' USING ERRCODE = '42501';
    END IF;
    IF command IS NULL OR memo IS NULL OR length(btrim(memo)) NOT BETWEEN 1 AND 250 OR
        (reverse_target IS NULL AND (flow IS NULL OR flow NOT IN ('in', 'out') OR units IS NULL OR units NOT BETWEEN 1 AND 99999999999999)) OR
        (reverse_target IS NOT NULL AND (flow IS NOT NULL OR units IS NOT NULL)) THEN
        RAISE EXCEPTION 'Invalid cash transfer' USING ERRCODE = '22023';
    END IF;
    SELECT * INTO shift FROM cash_register_shifts WHERE (business_id, id, cashier_id) = (scope_id, selected_shift, actor);
    IF NOT FOUND THEN RAISE EXCEPTION 'Cash shift not found' USING ERRCODE = 'P0422'; END IF;

    PERFORM pg_advisory_xact_lock(hashtextextended('pos:drawer-transfer:' || scope_id::text || ':' || command::text, 0));
    -- Match journal posting's business-before-register lock order.
    PERFORM 1 FROM businesses WHERE id = scope_id FOR SHARE;
    PERFORM lock_cash_register(scope_id, shift.branch_id, actor);
    SELECT * INTO STRICT shift FROM cash_register_shifts WHERE (business_id, id) = (scope_id, selected_shift) FOR UPDATE;

    SELECT * INTO transfer FROM cash_register_transfers t WHERE (t.business_id, t.command_id) = (scope_id, command);
    IF FOUND THEN
        IF (transfer.shift_id, transfer.actor_id, transfer.reason, transfer.reverses_id)
            IS DISTINCT FROM (selected_shift, actor, btrim(memo), reverse_target)
            OR (reverse_target IS NULL AND (transfer.direction, transfer.amount_minor) IS DISTINCT FROM (flow, units)) THEN
            RAISE EXCEPTION 'Cash register command already used' USING ERRCODE = 'P0421';
        END IF;
        RETURN transfer.id;
    END IF;
    IF shift.closed_at IS NOT NULL THEN RAISE EXCEPTION 'Cash shift already closed' USING ERRCODE = 'P0423'; END IF;

    IF reverse_target IS NOT NULL THEN
        SELECT * INTO transfer FROM cash_register_transfers t
        WHERE (t.business_id, t.shift_id, t.id) = (scope_id, selected_shift, reverse_target);
        IF NOT FOUND THEN RAISE EXCEPTION 'Cash transfer not found' USING ERRCODE = 'P0424'; END IF;
        IF transfer.reverses_id IS NOT NULL OR EXISTS (
            SELECT 1 FROM cash_register_transfers t WHERE (t.business_id, t.reverses_id) = (scope_id, reverse_target)
        ) THEN
            RAISE EXCEPTION 'Cash transfer cannot be reversed' USING ERRCODE = 'P0425';
        END IF;
        flow := CASE transfer.direction WHEN 'in' THEN 'out' ELSE 'in' END;
        units := transfer.amount_minor;
    END IF;

    IF flow = 'out' THEN
        SELECT shift.opening_minor + sales.received - sales.refunded + transfers.cash_in - transfers.cash_out INTO expected
        FROM cash_register_totals(scope_id, selected_shift) sales
        CROSS JOIN cash_register_transfer_totals(scope_id, selected_shift) transfers;
        IF units > expected THEN
            RAISE EXCEPTION 'Insufficient expected cash in drawer' USING ERRCODE = 'P0426';
        END IF;
    END IF;

    SELECT id INTO STRICT drawer_account FROM chart_of_accounts WHERE (business_id, code) = (scope_id, '1000');
    SELECT id INTO STRICT clearing_account FROM chart_of_accounts WHERE (business_id, code) = (scope_id, '1005');
    INSERT INTO cash_register_transfers (business_id, shift_id, command_id, direction, amount_minor, reason, actor_id, reverses_id)
    VALUES (scope_id, selected_shift, command, flow, units, btrim(memo), actor, reverse_target)
    RETURNING * INTO transfer;
    INSERT INTO journal_entries (business_id, source_register_transfer_id, description, created_by, created_at)
    VALUES (scope_id, transfer.id, CASE WHEN reverse_target IS NOT NULL THEN 'Drawer transfer reversal'
        WHEN flow = 'in' THEN 'Drawer cash in' ELSE 'Drawer cash out' END, actor, transfer.created_at)
    RETURNING id INTO journal;
    INSERT INTO journal_entry_lines (business_id, journal_entry_id, account_id, debit_minor, credit_minor)
    VALUES
        (scope_id, journal, drawer_account, CASE WHEN flow = 'in' THEN units ELSE 0 END, CASE WHEN flow = 'out' THEN units ELSE 0 END),
        (scope_id, journal, clearing_account, CASE WHEN flow = 'out' THEN units ELSE 0 END, CASE WHEN flow = 'in' THEN units ELSE 0 END);

    INSERT INTO audit_logs (business_id, actor_id, action, entity_type, entity_id, details)
    VALUES (scope_id, actor, CASE WHEN reverse_target IS NULL THEN 'post' ELSE 'reverse' END, 'cash_register_transfer',
        transfer.id, jsonb_build_object('shiftId', selected_shift, 'journalId', journal, 'reversesId', reverse_target));
    RETURN transfer.id;
END;
$$;

CREATE OR REPLACE FUNCTION pos.ledger_source(entry pos.journal_entries) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pos, pg_temp AS $$
    SELECT CASE WHEN entry.source_sale_id IS NOT NULL THEN 'sale'
        WHEN entry.source_sale_return_id IS NOT NULL THEN 'sale_return'
        WHEN entry.source_inventory_movement_id IS NOT NULL THEN 'inventory'
        WHEN entry.source_payable_id IS NOT NULL THEN 'payables'
        WHEN entry.source_receivable_id IS NOT NULL THEN 'receivables'
        WHEN entry.source_register_transfer_id IS NOT NULL THEN 'register_transfer' ELSE 'other' END
$$;

REVOKE ALL ON FUNCTION pos.create_drawer_clearing_account(), pos.cash_register_transfer_totals(uuid, uuid),
    pos.post_cash_register_transfer(uuid, uuid, text, bigint, text, uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION pos.cash_register_transfer_totals(uuid, uuid),
    pos.post_cash_register_transfer(uuid, uuid, text, bigint, text, uuid, uuid) TO pos_runtime;
