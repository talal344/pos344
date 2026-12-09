SET LOCAL search_path = pg_catalog, pos, pg_temp;

INSERT INTO chart_of_accounts (business_id, code, name, type)
SELECT b.id, a.code, a.name, a.type FROM businesses b CROSS JOIN
    (VALUES ('4200', 'Other Income', 'revenue'), ('5200', 'Operating Expenses', 'expense')) AS a(code, name, type);

CREATE FUNCTION pos.create_manual_journal_accounts() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pos, pg_temp AS $$
BEGIN
    INSERT INTO chart_of_accounts (business_id, code, name, type) VALUES
        (NEW.id, '4200', 'Other Income', 'revenue'), (NEW.id, '5200', 'Operating Expenses', 'expense');
    RETURN NEW;
END;
$$;
CREATE TRIGGER business_manual_journal_accounts AFTER INSERT ON businesses
FOR EACH ROW EXECUTE FUNCTION pos.create_manual_journal_accounts();

ALTER TABLE journal_entries ADD COLUMN manual_command_id uuid,
    ADD COLUMN manual_posting_date date,
    ADD COLUMN manual_recorded_at timestamptz,
    ADD COLUMN reverses_journal_id uuid,
    DROP CONSTRAINT journal_source,
    ADD CONSTRAINT journal_source CHECK (num_nonnulls(source_sale_id, source_inventory_movement_id,
        source_sale_return_id, source_payable_id, source_receivable_id, source_register_transfer_id, manual_command_id) = 1),
    ADD CHECK (num_nonnulls(manual_command_id, manual_posting_date, manual_recorded_at) IN (0, 3)),
    ADD CHECK (reverses_journal_id IS NULL OR (manual_command_id IS NOT NULL AND reverses_journal_id <> id)),
    ADD FOREIGN KEY (business_id, reverses_journal_id) REFERENCES journal_entries(business_id, id);
CREATE UNIQUE INDEX journal_manual_command_idx ON journal_entries (business_id, manual_command_id) WHERE manual_command_id IS NOT NULL;
CREATE UNIQUE INDEX journal_manual_reversal_idx ON journal_entries (business_id, reverses_journal_id) WHERE reverses_journal_id IS NOT NULL;

CREATE FUNCTION pos.manual_journal_account_allowed(account_code text) RETURNS boolean
LANGUAGE sql IMMUTABLE STRICT SET search_path = pg_catalog, pos, pg_temp AS $$
    SELECT account_code NOT IN ('1005', '1010', '1100', '1200', '2000', '2100', '2110', '4000', '4100', '5000', '5100')
$$;

-- Identify a protected entry even when the caller cannot read that journal row through RLS.
CREATE FUNCTION pos.is_manual_journal(scope_id uuid, target uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pos, pg_temp AS $$
    SELECT pos.has_business_access(scope_id) IS TRUE AND EXISTS (
        SELECT 1 FROM journal_entries e WHERE (e.business_id, e.id) = (scope_id, target) AND e.manual_command_id IS NOT NULL
    )
$$;
CREATE POLICY journal_manual_read ON journal_entries AS RESTRICTIVE FOR SELECT TO pos_runtime
    USING (manual_command_id IS NULL OR pos.has_business_permission(business_id, 'accounting.read'));
CREATE POLICY journal_manual_lines_read ON journal_entry_lines AS RESTRICTIVE FOR SELECT TO pos_runtime
    USING (pos.has_business_permission(business_id, 'accounting.read') OR NOT pos.is_manual_journal(business_id, journal_entry_id));
CREATE POLICY journal_manual_lines_write ON journal_entry_lines AS RESTRICTIVE FOR INSERT TO pos_runtime
    WITH CHECK (NOT pos.is_manual_journal(business_id, journal_entry_id));

CREATE FUNCTION pos.post_manual_journal(scope_id uuid, command uuid, posting_day date, memo text,
    request_lines jsonb, reverse_target uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pos, pg_temp AS $$
DECLARE
    actor uuid := context_user_id();
    note text := btrim(memo);
    business_zone text;
    recorded_at timestamptz;
    posting_at timestamptz;
    saved journal_entries%ROWTYPE;
    original journal_entries%ROWTYPE;
    normalized jsonb;
    saved_lines jsonb;
    valid_lines boolean;
    debit_total numeric;
    credit_total numeric;
BEGIN
    IF pos.has_business_permission(scope_id, 'accounting.read') IS DISTINCT FROM true OR
       pos.has_business_permission(scope_id, 'accounting.write') IS DISTINCT FROM true THEN
        RAISE EXCEPTION 'Accounting read and write permissions required' USING ERRCODE = '42501';
    END IF;
    IF command IS NULL OR posting_day IS NULL OR NOT isfinite(posting_day) OR posting_day < '0001-01-01'::date
        OR note IS NULL OR length(note) NOT BETWEEN 1 AND 250 THEN
        RAISE EXCEPTION 'Invalid manual journal command' USING ERRCODE = '22023';
    END IF;

    IF reverse_target IS NULL THEN
        IF jsonb_typeof(request_lines) IS DISTINCT FROM 'array' THEN
            RAISE EXCEPTION 'Enter journal lines' USING ERRCODE = 'P0471';
        END IF;
        IF jsonb_array_length(request_lines) NOT BETWEEN 2 AND 50 THEN
            RAISE EXCEPTION 'Enter two to fifty journal lines' USING ERRCODE = 'P0471';
        END IF;
        SELECT jsonb_agg(to_jsonb(l) ORDER BY l.account, l.debit, l.credit), sum(l.debit), sum(l.credit),
            bool_and(l.account IS NOT NULL AND l.debit IS NOT NULL AND l.credit IS NOT NULL
                AND l.debit BETWEEN 0 AND 99999999999999 AND l.credit BETWEEN 0 AND 99999999999999
                AND ((l.debit > 0) <> (l.credit > 0)))
        INTO normalized, debit_total, credit_total, valid_lines
        FROM jsonb_to_recordset(request_lines) l(account text, debit bigint, credit bigint);
        IF valid_lines IS DISTINCT FROM true OR debit_total <> credit_total THEN
            RAISE EXCEPTION 'Manual journal lines must balance' USING ERRCODE = 'P0471';
        END IF;
    ELSIF request_lines IS NOT NULL THEN
        RAISE EXCEPTION 'A reversal uses the original lines' USING ERRCODE = '22023';
    END IF;

    PERFORM pg_advisory_xact_lock(hashtextextended('pos:manual-journal:' || scope_id::text || ':' || command::text, 0));
    SELECT * INTO saved FROM journal_entries WHERE (business_id, manual_command_id) = (scope_id, command);
    IF FOUND THEN
        IF (saved.created_by, saved.manual_posting_date, saved.description, saved.reverses_journal_id)
            IS DISTINCT FROM (actor, posting_day, note, reverse_target) THEN
            RAISE EXCEPTION 'Manual journal command already used' USING ERRCODE = 'P0472';
        END IF;
        IF reverse_target IS NULL THEN
            SELECT jsonb_agg(jsonb_build_object('account', a.code, 'debit', l.debit_minor, 'credit', l.credit_minor)
                ORDER BY a.code, l.debit_minor, l.credit_minor) INTO saved_lines
            FROM journal_entry_lines l JOIN chart_of_accounts a ON (a.business_id, a.id) = (l.business_id, l.account_id)
            WHERE (l.business_id, l.journal_entry_id) = (scope_id, saved.id);
            IF saved_lines IS DISTINCT FROM normalized THEN
                RAISE EXCEPTION 'Manual journal command already used' USING ERRCODE = 'P0472';
            END IF;
        END IF;
        RETURN saved.id;
    END IF;

    SELECT time_zone INTO STRICT business_zone FROM businesses WHERE id = scope_id FOR SHARE;
    recorded_at := clock_timestamp();
    IF posting_day > (recorded_at AT TIME ZONE business_zone)::date THEN
        RAISE EXCEPTION 'Manual journal date is in the future' USING ERRCODE = 'P0473';
    END IF;
    posting_at := CASE WHEN (recorded_at AT TIME ZONE business_zone)::date = posting_day THEN recorded_at
        ELSE posting_day::timestamp AT TIME ZONE business_zone END;
    IF (posting_at AT TIME ZONE business_zone)::date <> posting_day THEN
        RAISE EXCEPTION 'Invalid business-local posting date' USING ERRCODE = 'P0473';
    END IF;

    IF reverse_target IS NOT NULL THEN
        SELECT * INTO original FROM journal_entries WHERE (business_id, id) = (scope_id, reverse_target) FOR NO KEY UPDATE;
        IF NOT FOUND OR original.manual_command_id IS NULL THEN
            RAISE EXCEPTION 'Manual journal not found' USING ERRCODE = 'P0474';
        END IF;
        IF original.reverses_journal_id IS NOT NULL OR EXISTS (
            SELECT 1 FROM journal_entries WHERE (business_id, reverses_journal_id) = (scope_id, reverse_target)
        ) THEN
            RAISE EXCEPTION 'Manual journal cannot be reversed again' USING ERRCODE = 'P0475';
        END IF;
        IF posting_day < original.manual_posting_date THEN
            RAISE EXCEPTION 'Reversal date precedes original journal' USING ERRCODE = 'P0473';
        END IF;
    ELSIF EXISTS (
        SELECT 1 FROM jsonb_to_recordset(normalized) l(account text)
        LEFT JOIN chart_of_accounts a ON (a.business_id, a.code) = (scope_id, l.account)
        WHERE a.id IS NULL OR NOT pos.manual_journal_account_allowed(a.code)
    ) THEN
        RAISE EXCEPTION 'Account is unavailable for manual posting' USING ERRCODE = 'P0476';
    END IF;

    INSERT INTO journal_entries (business_id, description, created_by, created_at, manual_command_id,
        manual_posting_date, manual_recorded_at, reverses_journal_id)
    VALUES (scope_id, note, actor, posting_at, command, posting_day, recorded_at, reverse_target) RETURNING * INTO saved;
    IF reverse_target IS NULL THEN
        INSERT INTO journal_entry_lines (business_id, journal_entry_id, account_id, debit_minor, credit_minor)
        SELECT scope_id, saved.id, a.id, l.debit, l.credit
        FROM jsonb_to_recordset(normalized) l(account text, debit bigint, credit bigint)
        JOIN chart_of_accounts a ON (a.business_id, a.code) = (scope_id, l.account);
    ELSE
        INSERT INTO journal_entry_lines (business_id, journal_entry_id, account_id, debit_minor, credit_minor)
        SELECT scope_id, saved.id, account_id, credit_minor, debit_minor FROM journal_entry_lines
        WHERE (business_id, journal_entry_id) = (scope_id, reverse_target);
    END IF;
    INSERT INTO audit_logs (business_id, actor_id, action, entity_type, entity_id, details)
    VALUES (scope_id, actor, CASE WHEN reverse_target IS NULL THEN 'post' ELSE 'reverse' END, 'manual_journal', saved.id,
        jsonb_build_object('postingDate', posting_day, 'reversesId', reverse_target));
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
        WHEN entry.reverses_journal_id IS NOT NULL THEN 'manual_journal_reversal'
        WHEN entry.manual_command_id IS NOT NULL THEN 'manual_journal' ELSE 'other' END
$$;

REVOKE ALL ON FUNCTION pos.create_manual_journal_accounts(), pos.manual_journal_account_allowed(text),
    pos.is_manual_journal(uuid, uuid), pos.post_manual_journal(uuid, uuid, date, text, jsonb, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION pos.manual_journal_account_allowed(text), pos.is_manual_journal(uuid, uuid),
    pos.post_manual_journal(uuid, uuid, date, text, jsonb, uuid) TO pos_runtime;
