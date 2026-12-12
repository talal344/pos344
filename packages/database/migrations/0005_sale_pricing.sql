SET LOCAL search_path = pg_catalog, pos, pg_temp;

ALTER TABLE businesses ADD COLUMN tax_rate_bps integer NOT NULL DEFAULT 0 CHECK (tax_rate_bps BETWEEN 0 AND 10000);
GRANT UPDATE (tax_rate_bps) ON businesses TO pos_runtime;
CREATE POLICY businesses_tax_update ON businesses FOR UPDATE TO pos_runtime
    USING (pos.has_business_permission(id, 'settings.manage'))
    WITH CHECK (pos.has_business_permission(id, 'settings.manage'));

INSERT INTO permissions (key) VALUES ('sales.discount');
INSERT INTO role_permissions (business_id, role_id, permission_key)
SELECT business_id, id, 'sales.discount' FROM roles WHERE name IN ('Business Owner', 'Business Admin', 'Branch Manager');

ALTER TABLE sales
    ADD COLUMN discount_minor bigint NOT NULL DEFAULT 0 CHECK (discount_minor >= 0),
    ADD COLUMN tax_rate_bps integer NOT NULL DEFAULT 0 CHECK (tax_rate_bps BETWEEN 0 AND 10000),
    ADD COLUMN tax_minor bigint NOT NULL DEFAULT 0,
    ADD CONSTRAINT sale_tax_calculation CHECK (
        tax_minor >= 0 AND tax_minor < total_minor
        AND tax_minor = div((total_minor::numeric - tax_minor) * tax_rate_bps + 5000, 10000)
    );

ALTER POLICY sale_insert ON sales WITH CHECK (
    cashier_id = pos.context_user_id() AND pos.has_business_permission(business_id, 'sales.write')
    AND (discount_minor = 0 OR pos.has_business_permission(business_id, 'sales.discount'))
    AND tax_rate_bps = (SELECT business.tax_rate_bps FROM businesses AS business WHERE business.id = sales.business_id)
);

INSERT INTO chart_of_accounts (business_id, code, name, type)
SELECT id, '2100', 'Sales Tax Payable', 'liability' FROM businesses;

CREATE FUNCTION pos.create_business_sales_tax_account() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, pos, pg_temp AS $$
BEGIN
    INSERT INTO chart_of_accounts (business_id, code, name, type)
    VALUES (NEW.id, '2100', 'Sales Tax Payable', 'liability');
    RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION create_business_sales_tax_account() FROM PUBLIC;
CREATE TRIGGER business_sales_tax_account AFTER INSERT ON businesses
FOR EACH ROW EXECUTE FUNCTION create_business_sales_tax_account();

CREATE OR REPLACE FUNCTION pos.ensure_complete_sale(target_business uuid, target_sale uuid) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, pos, pg_temp AS $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM sales AS sale
        JOIN journal_entries AS entry ON (entry.business_id, entry.source_sale_id) = (sale.business_id, sale.id)
        WHERE (sale.business_id, sale.id) = (target_business, target_sale)
            AND sale.total_minor::numeric - sale.tax_minor + sale.discount_minor =
                (SELECT sum(item.total_minor) FROM sale_items AS item
                WHERE (item.business_id, item.sale_id) = (target_business, target_sale))
            AND sale.total_minor = (SELECT sum(payment.amount_minor) FROM sale_payments AS payment
                WHERE (payment.business_id, payment.sale_id) = (target_business, target_sale))
            AND NOT EXISTS (
                SELECT 1 FROM (
                    SELECT product_id, quantity, cost_total_minor FROM sale_items
                    WHERE (business_id, sale_id) = (target_business, target_sale)
                ) AS item FULL JOIN (
                    SELECT product_id, quantity_delta, value_delta_minor FROM inventory_movements
                    WHERE (business_id, sale_id) = (target_business, target_sale)
                ) AS movement USING (product_id)
                WHERE item.quantity IS DISTINCT FROM -movement.quantity_delta
                    OR item.cost_total_minor IS DISTINCT FROM -movement.value_delta_minor
            )
    ) THEN
        RAISE EXCEPTION 'Sale % is missing a matching payment, stock or journal posting', target_sale USING ERRCODE = '23514';
    END IF;
END;
$$;

CREATE OR REPLACE FUNCTION pos.ensure_balanced_journal(target_business uuid, target_entry uuid) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, pos, pg_temp AS $$
DECLARE
    revenue_minor bigint;
    tax_minor bigint;
    tender_minor bigint;
    tender_code text;
    posting record;
BEGIN
    SELECT sale.total_minor - sale.tax_minor, sale.tax_minor, payment.amount_minor,
        CASE payment.method WHEN 'cash' THEN '1000' WHEN 'card' THEN '1010' WHEN 'bank_transfer' THEN '1020' END
    INTO revenue_minor, tax_minor, tender_minor, tender_code
    FROM journal_entries AS entry
    LEFT JOIN sales AS sale ON (sale.business_id, sale.id) = (entry.business_id, entry.source_sale_id)
    LEFT JOIN sale_payments AS payment ON (payment.business_id, payment.sale_id) = (sale.business_id, sale.id)
    WHERE (entry.business_id, entry.id) = (target_business, target_entry);

    IF NOT FOUND THEN RETURN; END IF;

    SELECT count(*) AS line_count, sum(line.debit_minor) AS debits, sum(line.credit_minor) AS credits,
        count(*) FILTER (WHERE account.code IN ('1000', '1010', '1020')) AS tender_lines,
        sum(line.debit_minor) FILTER (WHERE account.code = tender_code) AS tender_debit,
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
    IF revenue_minor IS NOT NULL THEN
        IF tender_minor IS NULL OR posting.tender_lines <> 1 OR posting.tender_debit IS DISTINCT FROM tender_minor::numeric THEN
            RAISE EXCEPTION 'Journal entry % does not match the sale tender', target_entry USING ERRCODE = '23514';
        END IF;
        IF posting.revenue_tax_debit <> 0 OR posting.revenue_credit <> revenue_minor OR posting.tax_credit <> tax_minor THEN
            RAISE EXCEPTION 'Journal entry % does not match sale revenue and tax', target_entry USING ERRCODE = '23514';
        END IF;
    END IF;
END;
$$;
