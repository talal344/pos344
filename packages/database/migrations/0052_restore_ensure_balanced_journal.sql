SET LOCAL search_path = pg_catalog, pos, pg_temp;

-- Restore pos.ensure_balanced_journal. Migration 0019 originally maintained
-- the validator as pg_catalog.ensure_balanced_journal and dropped the pos
-- copy, because the foundation triggers resolve it under
-- search_path = pg_catalog, pos. Hosted Supabase forbids creating objects in
-- pg_catalog, so the schema-qualification fix pointed 0019's CREATE at pos
-- but left its DROP in place, deleting the only copy: every journal-posting
-- write (expense, stock receipt/adjustment, sale) then failed with 42883.
-- The triggers resolve the pos copy fine, so recreate it here with the 0019
-- body and the foundation grant.

CREATE OR REPLACE FUNCTION pos.ensure_balanced_journal(target_business uuid, target_entry uuid) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, pos, pg_temp AS $$
DECLARE
    target_sale_id uuid;
    revenue_minor bigint;
    tax_minor bigint;
    posting record;
BEGIN
    SELECT sale.id, sale.total_minor - sale.tax_minor, sale.tax_minor
    INTO target_sale_id, revenue_minor, tax_minor
    FROM journal_entries AS entry
    LEFT JOIN sales AS sale ON (sale.business_id, sale.id) = (entry.business_id, entry.source_sale_id)
    WHERE (entry.business_id, entry.id) = (target_business, target_entry);
    IF NOT FOUND THEN RETURN; END IF;
    SELECT count(*) AS line_count, sum(line.debit_minor) AS debits, sum(line.credit_minor) AS credits,
        COALESCE(sum(line.debit_minor) FILTER (WHERE account.code IN ('4000', '2100')), 0) AS revenue_tax_debit,
        COALESCE(sum(line.credit_minor) FILTER (WHERE account.code = '4000'), 0) AS revenue_credit,
        COALESCE(sum(line.credit_minor) FILTER (WHERE account.code = '2100'), 0) AS tax_credit
    INTO posting
    FROM journal_entry_lines AS line
    JOIN chart_of_accounts AS account ON (account.business_id, account.id) = (line.business_id, line.account_id)
    WHERE (line.business_id, line.journal_entry_id) = (target_business, target_entry);
    IF posting.line_count < 2 OR posting.debits <> posting.credits THEN
        RAISE EXCEPTION 'Journal entry % is not balanced', target_entry USING ERRCODE = '23514';
    END IF;
    IF target_sale_id IS NOT NULL THEN
        IF EXISTS (
            WITH expected AS (
                SELECT CASE payment.method WHEN 'cash' THEN '1000' WHEN 'card' THEN '1010'
                    WHEN 'bank_transfer' THEN '1020' WHEN 'on_account' THEN '1100' END AS code,
                    sum(payment.amount_minor) AS debit
                FROM sale_payments AS payment WHERE (payment.business_id, payment.sale_id) = (target_business, target_sale_id)
                GROUP BY payment.method
            ), actual AS (
                SELECT account.code, count(*) AS line_count, sum(line.debit_minor) AS debit, sum(line.credit_minor) AS credit
                FROM journal_entry_lines AS line
                JOIN chart_of_accounts AS account ON (account.business_id, account.id) = (line.business_id, line.account_id)
                WHERE (line.business_id, line.journal_entry_id) = (target_business, target_entry)
                    AND account.code IN ('1000', '1010', '1020', '1100')
                GROUP BY account.code
            )
            SELECT 1 FROM expected FULL JOIN actual USING (code)
            WHERE actual.debit IS DISTINCT FROM expected.debit OR actual.credit IS DISTINCT FROM 0::numeric
                OR actual.line_count IS DISTINCT FROM 1::bigint
                OR (expected.code = '1100' AND (SELECT count(*) FROM expected) <> 1)
        ) THEN
            RAISE EXCEPTION 'Journal entry % does not match the sale tender', target_entry USING ERRCODE = '23514';
        END IF;
        IF posting.revenue_tax_debit <> 0 OR posting.revenue_credit <> revenue_minor OR posting.tax_credit <> tax_minor THEN
            RAISE EXCEPTION 'Journal entry % does not match sale revenue and tax', target_entry USING ERRCODE = '23514';
        END IF;
    END IF;
END;
$$;

REVOKE ALL ON FUNCTION pos.ensure_balanced_journal(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION pos.ensure_balanced_journal(uuid, uuid) TO pos_runtime;
