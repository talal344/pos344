CREATE FUNCTION pos.require_ledger_read(scope_id uuid) RETURNS void
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, pos, pg_temp AS $$
BEGIN
    IF pos.has_business_permission(scope_id, 'accounting.read') IS DISTINCT FROM true THEN
        RAISE EXCEPTION 'Accounting read permission required' USING ERRCODE = '42501';
    END IF;
END;
$$;

CREATE FUNCTION pos.ledger_read_period(scope_id uuid, from_date date, through_date date,
    page_size integer, rows_to_skip integer) RETURNS tstzrange
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, pos, pg_temp AS $$
DECLARE business_zone text;
BEGIN
    PERFORM pos.require_ledger_read(scope_id);
    IF from_date IS NULL OR through_date IS NULL OR NOT isfinite(from_date) OR NOT isfinite(through_date)
        OR through_date - from_date NOT BETWEEN 0 AND 365 OR page_size IS NULL OR page_size NOT BETWEEN 1 AND 100
        OR rows_to_skip IS NULL OR rows_to_skip NOT BETWEEN 0 AND 9999900 THEN
        RAISE EXCEPTION 'Invalid ledger filters' USING ERRCODE = '22023';
    END IF;
    SELECT time_zone INTO STRICT business_zone FROM businesses WHERE id = scope_id;
    RETURN tstzrange(from_date::timestamp AT TIME ZONE business_zone, (through_date + 1)::timestamp AT TIME ZONE business_zone);
END;
$$;

CREATE FUNCTION pos.ledger_source(entry pos.journal_entries) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pos, pg_temp AS $$
    SELECT CASE WHEN entry.source_sale_id IS NOT NULL THEN 'sale'
        WHEN entry.source_sale_return_id IS NOT NULL THEN 'sale_return'
        WHEN entry.source_inventory_movement_id IS NOT NULL THEN 'inventory'
        WHEN entry.source_payable_id IS NOT NULL THEN 'payables'
        WHEN entry.source_receivable_id IS NOT NULL THEN 'receivables' ELSE 'other' END
$$;

CREATE FUNCTION pos.list_accounting_journals(scope_id uuid, from_date date, through_date date,
    page_size integer, rows_to_skip integer) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pos, pg_temp AS $$
DECLARE period tstzrange := pos.ledger_read_period(scope_id, from_date, through_date, page_size, rows_to_skip);
BEGIN
    RETURN (
        WITH matching AS (
            SELECT e.id, e.description, e.created_at AS "postedAt", pos.ledger_source(e) AS source
            FROM journal_entries e
            WHERE e.business_id = scope_id AND e.created_at >= lower(period) AND e.created_at < upper(period)
        ), selected AS (
            SELECT * FROM matching ORDER BY "postedAt" DESC, id DESC LIMIT page_size OFFSET rows_to_skip
        )
        SELECT jsonb_build_object('total', (SELECT count(*) FROM matching), 'items', COALESCE(
            jsonb_agg(to_jsonb(item) ORDER BY item."postedAt" DESC, item.id DESC), '[]'::jsonb))
        FROM (
            SELECT selected.*, totals."debitMinor", totals."creditMinor"
            FROM selected CROSS JOIN LATERAL (
                SELECT sum(l.debit_minor)::text AS "debitMinor", sum(l.credit_minor)::text AS "creditMinor"
                FROM journal_entry_lines l WHERE (l.business_id, l.journal_entry_id) = (scope_id, selected.id)
            ) totals
        ) item
    );
END;
$$;

CREATE FUNCTION pos.read_accounting_journal(scope_id uuid, target uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pos, pg_temp AS $$
BEGIN
    PERFORM pos.require_ledger_read(scope_id);
    RETURN (
        SELECT jsonb_build_object('id', e.id, 'description', e.description, 'postedAt', e.created_at,
            'source', pos.ledger_source(e), 'debitMinor', lines.debit, 'creditMinor', lines.credit, 'lines', lines.items)
        FROM journal_entries e
        CROSS JOIN LATERAL (
            SELECT sum(l.debit_minor)::text AS debit, sum(l.credit_minor)::text AS credit,
                jsonb_agg(jsonb_build_object('id', l.id, 'code', a.code, 'name', a.name,
                    'debitMinor', l.debit_minor::text, 'creditMinor', l.credit_minor::text)
                    ORDER BY a.code, l.id) AS items
            FROM journal_entry_lines l JOIN chart_of_accounts a ON (a.business_id, a.id) = (l.business_id, l.account_id)
            WHERE (l.business_id, l.journal_entry_id) = (e.business_id, e.id)
        ) lines
        WHERE (e.business_id, e.id) = (scope_id, target)
    );
END;
$$;

CREATE FUNCTION pos.read_accounting_ledger(scope_id uuid, account_code text, from_date date, through_date date,
    page_size integer, rows_to_skip integer) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pos, pg_temp AS $$
DECLARE
    period tstzrange := pos.ledger_read_period(scope_id, from_date, through_date, page_size, rows_to_skip);
    account chart_of_accounts%ROWTYPE;
    opening numeric;
BEGIN
    SELECT * INTO account FROM chart_of_accounts a WHERE (a.business_id, a.code) = (scope_id, account_code);
    IF NOT FOUND THEN RETURN NULL; END IF;

    SELECT COALESCE(sum(l.debit_minor - l.credit_minor), 0) INTO opening
    FROM journal_entry_lines l JOIN journal_entries e ON (e.business_id, e.id) = (l.business_id, l.journal_entry_id)
    WHERE (l.business_id, l.account_id) = (scope_id, account.id) AND e.created_at < lower(period);

    RETURN (
        WITH activity AS (
            SELECT e.id, e.description, e.created_at AS "postedAt", pos.ledger_source(e) AS source,
                sum(l.debit_minor) AS debit, sum(l.credit_minor) AS credit
            FROM journal_entry_lines l JOIN journal_entries e ON (e.business_id, e.id) = (l.business_id, l.journal_entry_id)
            WHERE (l.business_id, l.account_id) = (scope_id, account.id)
                AND e.created_at >= lower(period) AND e.created_at < upper(period)
            GROUP BY e.id
        ), totals AS (
            SELECT count(*) AS count, COALESCE(sum(debit), 0) AS debit, COALESCE(sum(credit), 0) AS credit FROM activity
        ), running AS (
            SELECT id, description, "postedAt", source, debit::text AS "debitMinor", credit::text AS "creditMinor",
                (opening + sum(debit - credit) OVER (ORDER BY "postedAt", id ROWS UNBOUNDED PRECEDING))::text AS "balanceMinor"
            FROM activity ORDER BY "postedAt", id LIMIT page_size OFFSET rows_to_skip
        )
        SELECT jsonb_build_object('account', jsonb_build_object('code', account.code, 'name', account.name, 'type', account.type),
            'total', totals.count, 'openingMinor', opening::text, 'debitMinor', totals.debit::text,
            'creditMinor', totals.credit::text, 'balanceMinor', (opening + totals.debit - totals.credit)::text,
            'items', (SELECT COALESCE(jsonb_agg(to_jsonb(running) ORDER BY "postedAt", id), '[]'::jsonb) FROM running))
        FROM totals
    );
END;
$$;

REVOKE ALL ON FUNCTION pos.require_ledger_read(uuid), pos.ledger_read_period(uuid, date, date, integer, integer),
    pos.ledger_source(pos.journal_entries), pos.list_accounting_journals(uuid, date, date, integer, integer),
    pos.read_accounting_journal(uuid, uuid), pos.read_accounting_ledger(uuid, text, date, date, integer, integer)
    FROM PUBLIC;
GRANT EXECUTE ON FUNCTION pos.list_accounting_journals(uuid, date, date, integer, integer),
    pos.read_accounting_journal(uuid, uuid), pos.read_accounting_ledger(uuid, text, date, date, integer, integer)
    TO pos_runtime;
