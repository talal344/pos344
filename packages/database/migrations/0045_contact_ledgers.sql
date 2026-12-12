SET LOCAL search_path = pg_catalog, pos, pg_temp;

-- Customer and supplier ledgers are read-only statement models over the
-- posted journals. A customer movement is a journal line on Accounts
-- Receivable (1100) whose source document belongs to that customer (credit
-- sale, receivable payment or sale return); a supplier movement is a line
-- on Accounts Payable (2000) from a payable document. Balances use the
-- amount-owed direction: positive means the customer owes the business, or
-- the business owes the supplier. Debit and credit columns stay literal.

CREATE FUNCTION pos.contact_ledger_activity(scope_id uuid, contact_kind text)
RETURNS TABLE (
    contact_id uuid, journal_id uuid, posted_at timestamptz, description text,
    source text, reference text, branch_id uuid,
    debit_minor bigint, credit_minor bigint, effect_minor bigint
)
LANGUAGE sql STABLE SET search_path = pg_catalog, pos, pg_temp AS $$
    SELECT sale.customer_id, entry.id, entry.created_at, entry.description,
        'sale', sale.number, sale.branch_id,
        line.debit_minor, line.credit_minor, line.debit_minor - line.credit_minor
    FROM journal_entries entry
    JOIN sales sale ON (sale.business_id, sale.id) = (entry.business_id, entry.source_sale_id)
    JOIN journal_entry_lines line ON (line.business_id, line.journal_entry_id) = (entry.business_id, entry.id)
    JOIN chart_of_accounts account ON (account.business_id, account.id) = (line.business_id, line.account_id)
        AND account.code = '1100'
    WHERE entry.business_id = scope_id AND contact_kind = 'customer' AND sale.customer_id IS NOT NULL
    UNION ALL
    SELECT sale.customer_id, entry.id, entry.created_at, entry.description,
        'receivables', sale.number, sale.branch_id,
        line.debit_minor, line.credit_minor, line.debit_minor - line.credit_minor
    FROM journal_entries entry
    JOIN receivable_documents document ON (document.business_id, document.id) = (entry.business_id, entry.source_receivable_id)
    JOIN sales sale ON (sale.business_id, sale.id) = (document.business_id, document.sale_id)
    JOIN journal_entry_lines line ON (line.business_id, line.journal_entry_id) = (entry.business_id, entry.id)
    JOIN chart_of_accounts account ON (account.business_id, account.id) = (line.business_id, line.account_id)
        AND account.code = '1100'
    WHERE entry.business_id = scope_id AND contact_kind = 'customer'
    UNION ALL
    SELECT sale.customer_id, entry.id, entry.created_at, entry.description,
        'sale_return', sale.number, sale.branch_id,
        line.debit_minor, line.credit_minor, line.debit_minor - line.credit_minor
    FROM journal_entries entry
    JOIN sale_returns returned ON (returned.business_id, returned.id) = (entry.business_id, entry.source_sale_return_id)
    JOIN sales sale ON (sale.business_id, sale.id) = (returned.business_id, returned.sale_id)
    JOIN journal_entry_lines line ON (line.business_id, line.journal_entry_id) = (entry.business_id, entry.id)
    JOIN chart_of_accounts account ON (account.business_id, account.id) = (line.business_id, line.account_id)
        AND account.code = '1100'
    WHERE entry.business_id = scope_id AND contact_kind = 'customer'
    UNION ALL
    SELECT document.supplier_id, entry.id, entry.created_at, entry.description,
        CASE document.kind WHEN 'invoice' THEN 'supplier_invoice'
            WHEN 'payment' THEN 'supplier_payment' ELSE 'supplier_reversal' END,
        COALESCE(origin.reference, target.reference, document.reference), NULL::uuid,
        line.debit_minor, line.credit_minor, line.credit_minor - line.debit_minor
    FROM journal_entries entry
    JOIN payable_documents document ON (document.business_id, document.id) = (entry.business_id, entry.source_payable_id)
    LEFT JOIN payable_documents target ON (target.business_id, target.id) = (document.business_id, document.target_id)
    LEFT JOIN payable_documents origin ON (origin.business_id, origin.id) = (target.business_id, target.target_id)
    JOIN journal_entry_lines line ON (line.business_id, line.journal_entry_id) = (entry.business_id, entry.id)
    JOIN chart_of_accounts account ON (account.business_id, account.id) = (line.business_id, line.account_id)
        AND account.code = '2000'
    WHERE entry.business_id = scope_id AND contact_kind = 'supplier'
$$;

CREATE FUNCTION pos.list_contact_ledgers(scope_id uuid, contact_kind text, search text,
    page_size integer, rows_to_skip integer) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pos, pg_temp AS $$
BEGIN
    PERFORM pos.require_ledger_read(scope_id);
    IF contact_kind NOT IN ('customer', 'supplier') OR search IS NULL OR length(search) > 120
        OR page_size IS NULL OR page_size NOT BETWEEN 1 AND 100
        OR rows_to_skip IS NULL OR rows_to_skip NOT BETWEEN 0 AND 9999900 THEN
        RAISE EXCEPTION 'Invalid ledger filters' USING ERRCODE = '22023';
    END IF;
    RETURN (
        WITH contacts AS (
            SELECT id, name, phone, email, status FROM customers
            WHERE business_id = scope_id AND contact_kind = 'customer'
            UNION ALL
            SELECT id, name, phone, email, status FROM suppliers
            WHERE business_id = scope_id AND contact_kind = 'supplier'
        ), balances AS (
            SELECT contact.id, contact.name, contact.phone, contact.email, contact.status,
                COALESCE(sum(activity.effect_minor), 0) AS balance,
                max(activity.posted_at) AS last_activity
            FROM contacts contact
            LEFT JOIN pos.contact_ledger_activity(scope_id, contact_kind) activity
                ON activity.contact_id = contact.id
            GROUP BY contact.id, contact.name, contact.phone, contact.email, contact.status
        ), matching AS (
            SELECT * FROM balances
            WHERE search = '' OR strpos(lower(name), lower(search)) > 0
                OR strpos(lower(COALESCE(phone, '')), lower(search)) > 0
                OR strpos(lower(COALESCE(email, '')), lower(search)) > 0
        )
        SELECT jsonb_build_object(
            'total', (SELECT count(*) FROM matching),
            'outstandingMinor', (SELECT COALESCE(sum(balance), 0)::text FROM balances WHERE balance > 0),
            'items', COALESCE((
                SELECT jsonb_agg(jsonb_build_object(
                    'id', page.id, 'name', page.name, 'phone', page.phone, 'email', page.email,
                    'status', page.status, 'balanceMinor', page.balance::text,
                    'lastActivityAt', page.last_activity)
                    ORDER BY page.balance DESC, page.name, page.id)
                FROM (SELECT * FROM matching ORDER BY balance DESC, name, id
                      LIMIT page_size OFFSET rows_to_skip) page
            ), '[]'::jsonb))
    );
END;
$$;

CREATE FUNCTION pos.read_contact_ledger(scope_id uuid, contact_kind text, target_contact uuid,
    from_date date, through_date date, branch_scope uuid,
    page_size integer, rows_to_skip integer) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pos, pg_temp AS $$
DECLARE
    period tstzrange := pos.ledger_read_period(scope_id, from_date, through_date, page_size, rows_to_skip);
    contact record;
    opening numeric;
BEGIN
    IF contact_kind NOT IN ('customer', 'supplier')
        OR (contact_kind = 'supplier' AND branch_scope IS NOT NULL) THEN
        RAISE EXCEPTION 'Invalid ledger filters' USING ERRCODE = '22023';
    END IF;
    SELECT id, name, phone, email, status INTO contact FROM (
        SELECT id, name, phone, email, status FROM customers
        WHERE business_id = scope_id AND contact_kind = 'customer'
        UNION ALL
        SELECT id, name, phone, email, status FROM suppliers
        WHERE business_id = scope_id AND contact_kind = 'supplier'
    ) known WHERE known.id = target_contact;
    IF NOT FOUND THEN RETURN NULL; END IF;

    SELECT COALESCE(sum(activity.effect_minor), 0) INTO opening
    FROM pos.contact_ledger_activity(scope_id, contact_kind) activity
    WHERE activity.contact_id = target_contact AND activity.posted_at < lower(period)
        AND (branch_scope IS NULL OR activity.branch_id = branch_scope);

    RETURN (
        WITH activity AS (
            SELECT movement.journal_id, movement.posted_at, movement.description, movement.source,
                movement.reference, branch.name AS branch_name,
                movement.debit_minor, movement.credit_minor, movement.effect_minor
            FROM pos.contact_ledger_activity(scope_id, contact_kind) movement
            LEFT JOIN branches branch ON (branch.business_id, branch.id) = (scope_id, movement.branch_id)
            WHERE movement.contact_id = target_contact
                AND movement.posted_at >= lower(period) AND movement.posted_at < upper(period)
                AND (branch_scope IS NULL OR movement.branch_id = branch_scope)
        ), totals AS (
            SELECT count(*) AS count, COALESCE(sum(debit_minor), 0) AS debit,
                COALESCE(sum(credit_minor), 0) AS credit, COALESCE(sum(effect_minor), 0) AS effect
            FROM activity
        ), running AS (
            SELECT journal_id, posted_at, description, source, reference, branch_name,
                debit_minor::text AS "debitMinor", credit_minor::text AS "creditMinor",
                (opening + sum(effect_minor) OVER (ORDER BY posted_at, journal_id
                    ROWS UNBOUNDED PRECEDING))::text AS "balanceMinor"
            FROM activity ORDER BY posted_at, journal_id LIMIT page_size OFFSET rows_to_skip
        )
        SELECT jsonb_build_object(
            'contact', jsonb_build_object('id', contact.id, 'name', contact.name,
                'phone', contact.phone, 'email', contact.email, 'status', contact.status),
            'total', totals.count, 'openingMinor', opening::text,
            'debitMinor', totals.debit::text, 'creditMinor', totals.credit::text,
            'balanceMinor', (opening + totals.effect)::text,
            'items', COALESCE((
                SELECT jsonb_agg(jsonb_build_object(
                    'id', running.journal_id, 'postedAt', running.posted_at,
                    'description', running.description, 'source', running.source,
                    'reference', running.reference, 'branchName', running.branch_name,
                    'debitMinor', running."debitMinor", 'creditMinor', running."creditMinor",
                    'balanceMinor', running."balanceMinor")
                    ORDER BY running.posted_at, running.journal_id)
                FROM running
            ), '[]'::jsonb))
        FROM totals
    );
END;
$$;

REVOKE ALL ON FUNCTION pos.contact_ledger_activity(uuid, text),
    pos.list_contact_ledgers(uuid, text, text, integer, integer),
    pos.read_contact_ledger(uuid, text, uuid, date, date, uuid, integer, integer)
    FROM PUBLIC;
GRANT EXECUTE ON FUNCTION pos.list_contact_ledgers(uuid, text, text, integer, integer),
    pos.read_contact_ledger(uuid, text, uuid, date, date, uuid, integer, integer)
    TO pos_runtime;
