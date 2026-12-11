SET LOCAL search_path = pg_catalog, pos, pg_temp;

-- Retail expense categories. 5200 Operating Expenses already exists (0035);
-- these give shops named categories without a chart-of-accounts editor.
INSERT INTO chart_of_accounts (business_id, code, name, type)
SELECT b.id, a.code, a.name, 'expense' FROM businesses b CROSS JOIN
    (VALUES ('5210', 'Rent'), ('5220', 'Utilities'), ('5230', 'Salaries and Wages'),
        ('5240', 'Transport and Fuel'), ('5250', 'Marketing and Advertising'),
        ('5260', 'Repairs and Maintenance'), ('5270', 'Office and Shop Supplies'),
        ('5280', 'Bank Charges')) AS a(code, name);

CREATE FUNCTION pos.create_expense_accounts() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pos, pg_temp AS $$
BEGIN
    INSERT INTO chart_of_accounts (business_id, code, name, type) VALUES
        (NEW.id, '5210', 'Rent', 'expense'), (NEW.id, '5220', 'Utilities', 'expense'),
        (NEW.id, '5230', 'Salaries and Wages', 'expense'), (NEW.id, '5240', 'Transport and Fuel', 'expense'),
        (NEW.id, '5250', 'Marketing and Advertising', 'expense'),
        (NEW.id, '5260', 'Repairs and Maintenance', 'expense'),
        (NEW.id, '5270', 'Office and Shop Supplies', 'expense'), (NEW.id, '5280', 'Bank Charges', 'expense');
    RETURN NEW;
END;
$$;
CREATE TRIGGER business_expense_accounts AFTER INSERT ON businesses
FOR EACH ROW EXECUTE FUNCTION pos.create_expense_accounts();

CREATE TABLE pos.expenses (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id uuid NOT NULL REFERENCES pos.businesses(id),
    branch_id uuid NOT NULL,
    command_id uuid NOT NULL,
    expense_date date NOT NULL,
    account_id uuid NOT NULL,
    paid_from text NOT NULL CHECK (paid_from IN ('cash', 'bank')),
    amount_minor bigint NOT NULL CHECK (amount_minor BETWEEN 1 AND 99999999999999),
    payee text NOT NULL CHECK (length(btrim(payee)) BETWEEN 1 AND 120),
    note text CHECK (note IS NULL OR length(btrim(note)) BETWEEN 1 AND 250),
    journal_entry_id uuid,
    reverses_expense_id uuid,
    reversal_reason text CHECK (reversal_reason IS NULL OR length(btrim(reversal_reason)) BETWEEN 1 AND 250),
    created_by uuid NOT NULL REFERENCES pos.users(id),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    UNIQUE (business_id, id),
    UNIQUE (business_id, command_id),
    CHECK (num_nonnulls(reverses_expense_id, reversal_reason) IN (0, 2)),
    CHECK (reverses_expense_id IS NULL OR reverses_expense_id <> id),
    FOREIGN KEY (business_id, branch_id) REFERENCES pos.branches(business_id, id),
    FOREIGN KEY (business_id, account_id) REFERENCES pos.chart_of_accounts(business_id, id),
    FOREIGN KEY (business_id, journal_entry_id) REFERENCES pos.journal_entries(business_id, id),
    FOREIGN KEY (business_id, reverses_expense_id) REFERENCES pos.expenses(business_id, id)
);
CREATE UNIQUE INDEX expenses_reversal_idx ON pos.expenses (business_id, reverses_expense_id)
    WHERE reverses_expense_id IS NOT NULL;
CREATE INDEX expenses_history_idx ON pos.expenses (business_id, expense_date DESC, created_at DESC, id DESC);

ALTER TABLE pos.expenses ENABLE ROW LEVEL SECURITY;
CREATE POLICY expenses_read ON pos.expenses FOR SELECT TO pos_runtime
    USING (pos.has_business_permission(business_id, 'accounting.read'));
GRANT SELECT ON pos.expenses TO pos_runtime;

ALTER TABLE journal_entries ADD COLUMN source_expense_id uuid,
    DROP CONSTRAINT journal_source,
    ADD CONSTRAINT journal_source CHECK (num_nonnulls(source_sale_id, source_inventory_movement_id,
        source_sale_return_id, source_payable_id, source_receivable_id, source_register_transfer_id,
        manual_command_id, source_expense_id) = 1),
    ADD UNIQUE (business_id, source_expense_id),
    ADD FOREIGN KEY (business_id, source_expense_id) REFERENCES pos.expenses(business_id, id);

-- COGS and inventory losses post from inventory workflows, never as expenses.
CREATE FUNCTION pos.expense_account_allowed(account_type text, account_code text) RETURNS boolean
LANGUAGE sql IMMUTABLE STRICT SET search_path = pg_catalog, pos, pg_temp AS $$
    SELECT account_type = 'expense' AND account_code NOT IN ('5000', '5100')
$$;

CREATE FUNCTION pos.record_expense(scope_id uuid, command uuid, branch uuid, expense_day date,
    account_code text, paid_from text, amount_minor bigint, payee text, note text,
    reverse_target uuid, reason text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pos, pg_temp AS $$
DECLARE
    actor uuid := context_user_id();
    payee_text text := btrim(payee);
    note_text text := nullif(btrim(note), '');
    reason_text text := nullif(btrim(reason), '');
    business_zone text;
    recorded_at timestamptz;
    posting_at timestamptz;
    expense_account chart_of_accounts%ROWTYPE;
    tender_account chart_of_accounts%ROWTYPE;
    original expenses%ROWTYPE;
    saved expenses%ROWTYPE;
    journal_id uuid;
BEGIN
    IF pos.has_business_permission(scope_id, 'accounting.read') IS DISTINCT FROM true OR
       pos.has_business_permission(scope_id, 'accounting.write') IS DISTINCT FROM true THEN
        RAISE EXCEPTION 'Accounting read and write permissions required' USING ERRCODE = '42501';
    END IF;
    IF command IS NULL OR expense_day IS NULL OR NOT isfinite(expense_day) OR expense_day < '0001-01-01'::date THEN
        RAISE EXCEPTION 'Invalid expense command' USING ERRCODE = '22023';
    END IF;
    IF reverse_target IS NULL THEN
        IF branch IS NULL OR account_code IS NULL OR paid_from NOT IN ('cash', 'bank')
            OR amount_minor IS NULL OR amount_minor NOT BETWEEN 1 AND 99999999999999
            OR payee_text IS NULL OR length(payee_text) NOT BETWEEN 1 AND 120
            OR (note_text IS NOT NULL AND length(note_text) > 250) OR reason_text IS NOT NULL THEN
            RAISE EXCEPTION 'Invalid expense details' USING ERRCODE = 'P0491';
        END IF;
    ELSIF reason_text IS NULL OR length(reason_text) > 250 THEN
        RAISE EXCEPTION 'A reversal reason is required' USING ERRCODE = 'P0491';
    END IF;

    PERFORM pg_advisory_xact_lock(hashtextextended('pos:expense:' || scope_id::text || ':' || command::text, 0));
    SELECT * INTO saved FROM expenses WHERE (business_id, command_id) = (scope_id, command);
    IF FOUND THEN
        IF reverse_target IS NULL THEN
            SELECT * INTO expense_account FROM chart_of_accounts
            WHERE (business_id, id) = (scope_id, saved.account_id);
            IF (saved.created_by, saved.branch_id, saved.expense_date, expense_account.code, saved.paid_from,
                    saved.amount_minor, saved.payee, saved.note, saved.reverses_expense_id)
                IS DISTINCT FROM (actor, branch, expense_day, account_code, paid_from,
                    amount_minor, payee_text, note_text, NULL::uuid) THEN
                RAISE EXCEPTION 'Expense command already used' USING ERRCODE = 'P0492';
            END IF;
        ELSIF (saved.created_by, saved.expense_date, saved.reverses_expense_id, saved.reversal_reason)
            IS DISTINCT FROM (actor, expense_day, reverse_target, reason_text) THEN
            RAISE EXCEPTION 'Expense command already used' USING ERRCODE = 'P0492';
        END IF;
        RETURN saved.id;
    END IF;

    SELECT time_zone INTO STRICT business_zone FROM businesses WHERE id = scope_id FOR SHARE;
    recorded_at := clock_timestamp();
    IF expense_day > (recorded_at AT TIME ZONE business_zone)::date THEN
        RAISE EXCEPTION 'Expense date is in the future' USING ERRCODE = 'P0493';
    END IF;
    posting_at := CASE WHEN (recorded_at AT TIME ZONE business_zone)::date = expense_day THEN recorded_at
        ELSE expense_day::timestamp AT TIME ZONE business_zone END;
    IF (posting_at AT TIME ZONE business_zone)::date <> expense_day THEN
        RAISE EXCEPTION 'Invalid business-local expense date' USING ERRCODE = 'P0493';
    END IF;

    IF reverse_target IS NOT NULL THEN
        SELECT * INTO original FROM expenses WHERE (business_id, id) = (scope_id, reverse_target) FOR NO KEY UPDATE;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'Expense not found' USING ERRCODE = 'P0494';
        END IF;
        IF original.reverses_expense_id IS NOT NULL OR EXISTS (
            SELECT 1 FROM expenses WHERE (business_id, reverses_expense_id) = (scope_id, reverse_target)
        ) THEN
            RAISE EXCEPTION 'Expense cannot be reversed again' USING ERRCODE = 'P0495';
        END IF;
        IF expense_day < original.expense_date THEN
            RAISE EXCEPTION 'Reversal date precedes original expense' USING ERRCODE = 'P0493';
        END IF;
        branch := original.branch_id;
        paid_from := original.paid_from;
        amount_minor := original.amount_minor;
        payee_text := original.payee;
        note_text := original.note;
        SELECT * INTO expense_account FROM chart_of_accounts
        WHERE (business_id, id) = (scope_id, original.account_id);
    ELSE
        IF NOT EXISTS (SELECT 1 FROM branches WHERE (business_id, id) = (scope_id, branch)) THEN
            RAISE EXCEPTION 'Branch not found' USING ERRCODE = 'P0494';
        END IF;
        SELECT * INTO expense_account FROM chart_of_accounts
        WHERE (business_id, code) = (scope_id, account_code);
        IF NOT FOUND OR NOT pos.expense_account_allowed(expense_account.type, expense_account.code) THEN
            RAISE EXCEPTION 'Account is unavailable for expenses' USING ERRCODE = 'P0496';
        END IF;
    END IF;
    SELECT * INTO STRICT tender_account FROM chart_of_accounts
    WHERE (business_id, code) = (scope_id, CASE paid_from WHEN 'cash' THEN '1000' ELSE '1020' END);

    INSERT INTO expenses (business_id, branch_id, command_id, expense_date, account_id, paid_from,
        amount_minor, payee, note, reverses_expense_id, reversal_reason, created_by, created_at)
    VALUES (scope_id, branch, command, expense_day, expense_account.id, paid_from,
        amount_minor, payee_text, note_text, reverse_target, reason_text, actor, recorded_at)
    RETURNING * INTO saved;
    INSERT INTO journal_entries (business_id, source_expense_id, description, created_by, created_at)
    VALUES (scope_id, saved.id,
        CASE WHEN reverse_target IS NULL THEN 'Expense: ' ELSE 'Expense reversal: ' END
            || expense_account.name || ' — ' || payee_text,
        actor, posting_at)
    RETURNING id INTO journal_id;
    INSERT INTO journal_entry_lines (business_id, journal_entry_id, account_id, debit_minor, credit_minor) VALUES
        (scope_id, journal_id, expense_account.id,
            CASE WHEN reverse_target IS NULL THEN amount_minor ELSE 0 END,
            CASE WHEN reverse_target IS NULL THEN 0 ELSE amount_minor END),
        (scope_id, journal_id, tender_account.id,
            CASE WHEN reverse_target IS NULL THEN 0 ELSE amount_minor END,
            CASE WHEN reverse_target IS NULL THEN amount_minor ELSE 0 END);
    UPDATE expenses SET journal_entry_id = journal_id WHERE (business_id, id) = (scope_id, saved.id);
    INSERT INTO audit_logs (business_id, actor_id, action, entity_type, entity_id, details)
    VALUES (scope_id, actor, CASE WHEN reverse_target IS NULL THEN 'record' ELSE 'reverse' END, 'expense', saved.id,
        jsonb_build_object('expenseDate', expense_day, 'accountCode', expense_account.code, 'paidFrom', paid_from,
            'amountMinor', amount_minor, 'reversesId', reverse_target));
    RETURN saved.id;
END;
$$;

CREATE OR REPLACE FUNCTION pos.ledger_source(entry pos.journal_entries) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pos, pg_temp AS $$
    SELECT CASE WHEN entry.source_sale_id IS NOT NULL THEN 'sale'
        WHEN entry.source_sale_return_id IS NOT NULL THEN 'sale_return'
        WHEN entry.source_inventory_movement_id IS NOT NULL THEN 'inventory'
        WHEN entry.source_payable_id IS NOT NULL THEN 'payables'
        WHEN entry.source_receivable_id IS NOT NULL THEN 'receivables'
        WHEN entry.source_register_transfer_id IS NOT NULL THEN 'register_transfer'
        WHEN entry.source_expense_id IS NOT NULL THEN 'expense'
        WHEN entry.reverses_journal_id IS NOT NULL THEN 'manual_journal_reversal'
        WHEN entry.manual_command_id IS NOT NULL THEN 'manual_journal' ELSE 'other' END
$$;

REVOKE ALL ON FUNCTION pos.create_expense_accounts(), pos.expense_account_allowed(text, text),
    pos.record_expense(uuid, uuid, uuid, date, text, text, bigint, text, text, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION pos.expense_account_allowed(text, text),
    pos.record_expense(uuid, uuid, uuid, date, text, text, bigint, text, text, uuid, text) TO pos_runtime;
