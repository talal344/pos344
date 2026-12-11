SET LOCAL search_path = pg_catalog, pos, pg_temp;

-- Petty cash float account. 1005 (Cash Drawer Transfer Clearing) and 1010
-- (Card Clearing) are clearing accounts, not floats, so the branch petty
-- cash float gets its own asset account. The float is a simple per-branch
-- balance (not a fixed imprest): top-ups establish or replenish it, spending
-- draws it down against expense categories, and returns move cash back.
INSERT INTO chart_of_accounts (business_id, code, name, type)
SELECT id, '1030', 'Petty Cash', 'asset' FROM businesses;

CREATE FUNCTION pos.create_petty_cash_account() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pos, pg_temp AS $$
BEGIN
    INSERT INTO chart_of_accounts (business_id, code, name, type)
    VALUES (NEW.id, '1030', 'Petty Cash', 'asset');
    RETURN NEW;
END;
$$;
CREATE TRIGGER business_petty_cash_account AFTER INSERT ON businesses
FOR EACH ROW EXECUTE FUNCTION pos.create_petty_cash_account();

-- The float only moves through the petty cash workflow, never manual journals.
CREATE OR REPLACE FUNCTION pos.manual_journal_account_allowed(account_code text) RETURNS boolean
LANGUAGE sql IMMUTABLE STRICT SET search_path = pg_catalog, pos, pg_temp AS $$
    SELECT account_code NOT IN ('1005', '1010', '1030', '1100', '1200', '2000', '2100', '2110',
        '4000', '4100', '5000', '5100')
$$;

CREATE TABLE pos.petty_cash_transactions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id uuid NOT NULL REFERENCES pos.businesses(id),
    branch_id uuid NOT NULL,
    command_id uuid NOT NULL,
    transaction_date date NOT NULL,
    kind text NOT NULL CHECK (kind IN ('top_up', 'spend', 'return')),
    account_id uuid NOT NULL,
    amount_minor bigint NOT NULL CHECK (amount_minor BETWEEN 1 AND 99999999999999),
    payee text CHECK (payee IS NULL OR length(btrim(payee)) BETWEEN 1 AND 120),
    note text CHECK (note IS NULL OR length(btrim(note)) BETWEEN 1 AND 250),
    journal_entry_id uuid,
    reverses_transaction_id uuid,
    reversal_reason text CHECK (reversal_reason IS NULL OR length(btrim(reversal_reason)) BETWEEN 1 AND 250),
    created_by uuid NOT NULL REFERENCES pos.users(id),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    UNIQUE (business_id, id),
    UNIQUE (business_id, command_id),
    CHECK ((kind = 'spend') = (payee IS NOT NULL)),
    CHECK (num_nonnulls(reverses_transaction_id, reversal_reason) IN (0, 2)),
    CHECK (reverses_transaction_id IS NULL OR reverses_transaction_id <> id),
    FOREIGN KEY (business_id, branch_id) REFERENCES pos.branches(business_id, id),
    FOREIGN KEY (business_id, account_id) REFERENCES pos.chart_of_accounts(business_id, id),
    FOREIGN KEY (business_id, journal_entry_id) REFERENCES pos.journal_entries(business_id, id),
    FOREIGN KEY (business_id, reverses_transaction_id)
        REFERENCES pos.petty_cash_transactions(business_id, id)
);
CREATE UNIQUE INDEX petty_cash_reversal_idx
    ON pos.petty_cash_transactions (business_id, reverses_transaction_id)
    WHERE reverses_transaction_id IS NOT NULL;
CREATE INDEX petty_cash_history_idx
    ON pos.petty_cash_transactions (business_id, transaction_date DESC, created_at DESC, id DESC);
CREATE INDEX petty_cash_branch_idx
    ON pos.petty_cash_transactions (business_id, branch_id, created_at DESC, id DESC);

ALTER TABLE pos.petty_cash_transactions ENABLE ROW LEVEL SECURITY;
CREATE POLICY petty_cash_read ON pos.petty_cash_transactions FOR SELECT TO pos_runtime
    USING (pos.has_business_permission(business_id, 'accounting.read'));
GRANT SELECT ON pos.petty_cash_transactions TO pos_runtime;

ALTER TABLE journal_entries ADD COLUMN source_petty_cash_id uuid,
    DROP CONSTRAINT journal_source,
    ADD CONSTRAINT journal_source CHECK (num_nonnulls(source_sale_id, source_inventory_movement_id,
        source_sale_return_id, source_payable_id, source_receivable_id, source_register_transfer_id,
        manual_command_id, source_expense_id, source_income_id, source_petty_cash_id) = 1),
    ADD UNIQUE (business_id, source_petty_cash_id),
    ADD FOREIGN KEY (business_id, source_petty_cash_id)
        REFERENCES pos.petty_cash_transactions(business_id, id);

-- Signed effect of a transaction on its branch float. Reversal rows carry the
-- original kind, so they flip the sign and the pair nets to zero.
CREATE FUNCTION pos.petty_cash_effect(txn_kind text, is_reversal boolean, amount_minor bigint)
RETURNS bigint LANGUAGE sql IMMUTABLE STRICT SET search_path = pg_catalog, pos, pg_temp AS $$
    SELECT (CASE WHEN txn_kind = 'top_up' THEN amount_minor ELSE -amount_minor END)
        * (CASE WHEN is_reversal THEN -1 ELSE 1 END)
$$;

CREATE FUNCTION pos.petty_cash_balance(scope_id uuid, branch uuid) RETURNS bigint
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pos, pg_temp AS $$
BEGIN
    IF pos.has_business_permission(scope_id, 'accounting.read') IS DISTINCT FROM true THEN
        RAISE EXCEPTION 'Accounting read permission required' USING ERRCODE = '42501';
    END IF;
    RETURN (SELECT coalesce(sum(pos.petty_cash_effect(kind, reverses_transaction_id IS NOT NULL, amount_minor)), 0)
        FROM petty_cash_transactions
        WHERE business_id = scope_id AND branch_id = branch);
END;
$$;

CREATE FUNCTION pos.record_petty_cash(scope_id uuid, command uuid, branch uuid, txn_day date,
    txn_kind text, account_code text, tender text, amount_minor bigint, payee text, note text,
    reverse_target uuid, reason text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pos, pg_temp AS $$
DECLARE
    actor uuid := context_user_id();
    payee_text text := nullif(btrim(payee), '');
    note_text text := nullif(btrim(note), '');
    reason_text text := nullif(btrim(reason), '');
    counterparty_code text;
    business_zone text;
    recorded_at timestamptz;
    posting_at timestamptz;
    float_account chart_of_accounts%ROWTYPE;
    counterparty_account chart_of_accounts%ROWTYPE;
    original petty_cash_transactions%ROWTYPE;
    saved petty_cash_transactions%ROWTYPE;
    journal_id uuid;
    float_debit boolean;
BEGIN
    IF pos.has_business_permission(scope_id, 'accounting.read') IS DISTINCT FROM true OR
       pos.has_business_permission(scope_id, 'accounting.write') IS DISTINCT FROM true THEN
        RAISE EXCEPTION 'Accounting read and write permissions required' USING ERRCODE = '42501';
    END IF;
    IF command IS NULL OR txn_day IS NULL OR NOT isfinite(txn_day) OR txn_day < '0001-01-01'::date THEN
        RAISE EXCEPTION 'Invalid petty cash command' USING ERRCODE = '22023';
    END IF;
    IF reverse_target IS NULL THEN
        IF branch IS NULL OR txn_kind NOT IN ('top_up', 'spend', 'return')
            OR amount_minor IS NULL OR amount_minor NOT BETWEEN 1 AND 99999999999999
            OR (note_text IS NOT NULL AND length(note_text) > 250) OR reason_text IS NOT NULL
            OR (txn_kind = 'spend' AND (account_code IS NULL OR tender IS NOT NULL
                OR payee_text IS NULL OR length(payee_text) > 120))
            OR (txn_kind IN ('top_up', 'return') AND (account_code IS NOT NULL
                OR tender NOT IN ('cash', 'bank') OR payee_text IS NOT NULL)) THEN
            RAISE EXCEPTION 'Invalid petty cash details' USING ERRCODE = 'P0571';
        END IF;
        counterparty_code := CASE WHEN txn_kind = 'spend' THEN account_code
            WHEN tender = 'cash' THEN '1000' ELSE '1020' END;
    ELSIF reason_text IS NULL OR length(reason_text) > 250 THEN
        RAISE EXCEPTION 'A reversal reason is required' USING ERRCODE = 'P0571';
    END IF;

    PERFORM pg_advisory_xact_lock(hashtextextended('pos:petty-cash:' || scope_id::text || ':' || command::text, 0));
    SELECT * INTO saved FROM petty_cash_transactions WHERE (business_id, command_id) = (scope_id, command);
    IF FOUND THEN
        IF reverse_target IS NULL THEN
            SELECT * INTO counterparty_account FROM chart_of_accounts
            WHERE (business_id, id) = (scope_id, saved.account_id);
            IF (saved.created_by, saved.branch_id, saved.transaction_date, saved.kind,
                    counterparty_account.code, saved.amount_minor, saved.payee, saved.note,
                    saved.reverses_transaction_id)
                IS DISTINCT FROM (actor, branch, txn_day, txn_kind, counterparty_code,
                    amount_minor, payee_text, note_text, NULL::uuid) THEN
                RAISE EXCEPTION 'Petty cash command already used' USING ERRCODE = 'P0572';
            END IF;
        ELSIF (saved.created_by, saved.transaction_date, saved.reverses_transaction_id, saved.reversal_reason)
            IS DISTINCT FROM (actor, txn_day, reverse_target, reason_text) THEN
            RAISE EXCEPTION 'Petty cash command already used' USING ERRCODE = 'P0572';
        END IF;
        RETURN saved.id;
    END IF;

    SELECT time_zone INTO STRICT business_zone FROM businesses WHERE id = scope_id FOR SHARE;
    recorded_at := clock_timestamp();
    IF txn_day > (recorded_at AT TIME ZONE business_zone)::date THEN
        RAISE EXCEPTION 'Petty cash date is in the future' USING ERRCODE = 'P0573';
    END IF;
    posting_at := CASE WHEN (recorded_at AT TIME ZONE business_zone)::date = txn_day THEN recorded_at
        ELSE txn_day::timestamp AT TIME ZONE business_zone END;
    IF (posting_at AT TIME ZONE business_zone)::date <> txn_day THEN
        RAISE EXCEPTION 'Invalid business-local petty cash date' USING ERRCODE = 'P0573';
    END IF;

    IF reverse_target IS NOT NULL THEN
        SELECT * INTO original FROM petty_cash_transactions
        WHERE (business_id, id) = (scope_id, reverse_target) FOR NO KEY UPDATE;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'Petty cash transaction not found' USING ERRCODE = 'P0574';
        END IF;
        IF original.reverses_transaction_id IS NOT NULL OR EXISTS (
            SELECT 1 FROM petty_cash_transactions
            WHERE (business_id, reverses_transaction_id) = (scope_id, reverse_target)
        ) THEN
            RAISE EXCEPTION 'Petty cash transaction cannot be reversed again' USING ERRCODE = 'P0575';
        END IF;
        IF txn_day < original.transaction_date THEN
            RAISE EXCEPTION 'Reversal date precedes original transaction' USING ERRCODE = 'P0573';
        END IF;
        branch := original.branch_id;
        txn_kind := original.kind;
        amount_minor := original.amount_minor;
        payee_text := original.payee;
        note_text := original.note;
        SELECT * INTO counterparty_account FROM chart_of_accounts
        WHERE (business_id, id) = (scope_id, original.account_id);
    ELSE
        IF NOT EXISTS (SELECT 1 FROM branches WHERE (business_id, id) = (scope_id, branch)) THEN
            RAISE EXCEPTION 'Branch not found' USING ERRCODE = 'P0574';
        END IF;
        SELECT * INTO counterparty_account FROM chart_of_accounts
        WHERE (business_id, code) = (scope_id, counterparty_code);
        IF NOT FOUND OR (txn_kind = 'spend' AND NOT pos.expense_account_allowed(
                counterparty_account.type, counterparty_account.code)) THEN
            RAISE EXCEPTION 'Account is unavailable for petty cash' USING ERRCODE = 'P0576';
        END IF;
    END IF;
    SELECT * INTO STRICT float_account FROM chart_of_accounts
    WHERE (business_id, code) = (scope_id, '1030');

    -- Serialize float movements per branch so the balance guard cannot race.
    PERFORM pg_advisory_xact_lock(hashtextextended(
        'pos:petty-cash-float:' || scope_id::text || ':' || branch::text, 0));
    IF pos.petty_cash_balance(scope_id, branch)
        + pos.petty_cash_effect(txn_kind, reverse_target IS NOT NULL, amount_minor) < 0 THEN
        RAISE EXCEPTION 'Petty cash float is insufficient' USING ERRCODE = 'P0577';
    END IF;

    INSERT INTO petty_cash_transactions (business_id, branch_id, command_id, transaction_date, kind,
        account_id, amount_minor, payee, note, reverses_transaction_id, reversal_reason,
        created_by, created_at)
    VALUES (scope_id, branch, command, txn_day, txn_kind, counterparty_account.id, amount_minor,
        payee_text, note_text, reverse_target, reason_text, actor, recorded_at)
    RETURNING * INTO saved;
    float_debit := (txn_kind = 'top_up') <> (reverse_target IS NOT NULL);
    INSERT INTO journal_entries (business_id, source_petty_cash_id, description, created_by, created_at)
    VALUES (scope_id, saved.id,
        (CASE WHEN reverse_target IS NOT NULL THEN 'Petty cash reversal: '
            WHEN txn_kind = 'top_up' THEN 'Petty cash top-up: '
            WHEN txn_kind = 'spend' THEN 'Petty cash spending: '
            ELSE 'Petty cash return: ' END)
            || counterparty_account.name
            || CASE WHEN payee_text IS NULL THEN '' ELSE ' — ' || payee_text END,
        actor, posting_at)
    RETURNING id INTO journal_id;
    INSERT INTO journal_entry_lines (business_id, journal_entry_id, account_id, debit_minor, credit_minor) VALUES
        (scope_id, journal_id, float_account.id,
            CASE WHEN float_debit THEN amount_minor ELSE 0 END,
            CASE WHEN float_debit THEN 0 ELSE amount_minor END),
        (scope_id, journal_id, counterparty_account.id,
            CASE WHEN float_debit THEN 0 ELSE amount_minor END,
            CASE WHEN float_debit THEN amount_minor ELSE 0 END);
    UPDATE petty_cash_transactions SET journal_entry_id = journal_id
    WHERE (business_id, id) = (scope_id, saved.id);
    INSERT INTO audit_logs (business_id, actor_id, action, entity_type, entity_id, details)
    VALUES (scope_id, actor, CASE WHEN reverse_target IS NULL THEN 'record' ELSE 'reverse' END,
        'petty_cash', saved.id,
        jsonb_build_object('transactionDate', txn_day, 'kind', txn_kind,
            'accountCode', counterparty_account.code, 'amountMinor', amount_minor,
            'reversesId', reverse_target));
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
        WHEN entry.source_income_id IS NOT NULL THEN 'income'
        WHEN entry.source_petty_cash_id IS NOT NULL THEN 'petty_cash'
        WHEN entry.reverses_journal_id IS NOT NULL THEN 'manual_journal_reversal'
        WHEN entry.manual_command_id IS NOT NULL THEN 'manual_journal' ELSE 'other' END
$$;

REVOKE ALL ON FUNCTION pos.create_petty_cash_account(),
    pos.petty_cash_effect(text, boolean, bigint), pos.petty_cash_balance(uuid, uuid),
    pos.record_petty_cash(uuid, uuid, uuid, date, text, text, text, bigint, text, text, uuid, text)
    FROM PUBLIC;
GRANT EXECUTE ON FUNCTION pos.petty_cash_effect(text, boolean, bigint),
    pos.petty_cash_balance(uuid, uuid),
    pos.record_petty_cash(uuid, uuid, uuid, date, text, text, text, bigint, text, text, uuid, text)
    TO pos_runtime;
