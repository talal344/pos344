SET LOCAL search_path = pg_catalog, pos, pg_temp;

INSERT INTO chart_of_accounts (business_id, code, name, type)
SELECT id, '1100', 'Accounts Receivable', 'asset' FROM businesses;

CREATE FUNCTION pos.create_receivable_account() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pos, pg_temp AS $$
BEGIN
    INSERT INTO chart_of_accounts (business_id, code, name, type)
    VALUES (NEW.id, '1100', 'Accounts Receivable', 'asset');
    RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION create_receivable_account() FROM PUBLIC;
CREATE TRIGGER business_receivable_account AFTER INSERT ON businesses FOR EACH ROW EXECUTE FUNCTION create_receivable_account();

ALTER TABLE sale_payments DROP CONSTRAINT sale_payments_tender_check,
    ADD CONSTRAINT sale_payments_tender_check CHECK (
        (method IN ('cash', 'on_account') AND reference IS NULL)
        OR (method IN ('card', 'bank_transfer') AND reference IS NOT NULL AND reference COLLATE "C" ~ '^[A-Za-z0-9][A-Za-z0-9._/-]{0,63}$')
    );
CREATE UNIQUE INDEX sale_payments_one_credit_idx ON sale_payments (business_id, sale_id) WHERE method = 'on_account';
ALTER POLICY sale_payments_insert ON sale_payments WITH CHECK (
    pos.has_business_permission(business_id, 'sales.write')
    AND (method <> 'on_account' OR (pos.has_business_permission(business_id, 'accounting.write') AND EXISTS (
        SELECT 1 FROM sales WHERE (sales.business_id, sales.id) = (sale_payments.business_id, sale_payments.sale_id)
          AND customer_id IS NOT NULL AND cashier_id = pos.context_user_id()
    )))
);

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

CREATE TABLE pos.receivable_documents (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id uuid NOT NULL,
    sale_id uuid NOT NULL,
    reversed_payment_id uuid,
    client_id uuid NOT NULL,
    amount_minor bigint NOT NULL CHECK (amount_minor > 0),
    method text NOT NULL CHECK (method IN ('cash', 'bank_transfer')),
    reference text CHECK (length(reference) BETWEEN 1 AND 80),
    note text NOT NULL CHECK (length(note) <= 500),
    created_by uuid NOT NULL REFERENCES users(id),
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (business_id, id),
    UNIQUE (business_id, sale_id, id),
    UNIQUE (business_id, client_id),
    UNIQUE (business_id, reversed_payment_id),
    CHECK (reversed_payment_id IS DISTINCT FROM id),
    CHECK ((reversed_payment_id IS NULL AND (method = 'bank_transfer') = (reference IS NOT NULL))
        OR (reversed_payment_id IS NOT NULL AND reference IS NULL)),
    FOREIGN KEY (business_id, sale_id) REFERENCES sales(business_id, id),
    FOREIGN KEY (business_id, sale_id, reversed_payment_id) REFERENCES receivable_documents(business_id, sale_id, id)
);
CREATE UNIQUE INDEX receivable_payment_reference_idx ON receivable_documents (business_id, method, reference) WHERE reference IS NOT NULL;
CREATE INDEX receivable_activity_sale_idx ON receivable_documents (business_id, sale_id, created_at, id);
ALTER TABLE receivable_documents ENABLE ROW LEVEL SECURITY;
CREATE POLICY receivable_documents_read ON receivable_documents FOR SELECT TO pos_runtime
    USING (pos.has_business_permission(business_id, 'accounting.read'));
GRANT SELECT ON receivable_documents TO pos_runtime;

ALTER TABLE journal_entries ADD COLUMN source_receivable_id uuid,
    DROP CONSTRAINT journal_source,
    ADD CONSTRAINT journal_source CHECK (num_nonnulls(source_sale_id, source_inventory_movement_id, source_sale_return_id,
        source_payable_id, source_receivable_id) = 1),
    ADD UNIQUE (business_id, source_receivable_id),
    ADD FOREIGN KEY (business_id, source_receivable_id) REFERENCES receivable_documents(business_id, id);

ALTER POLICY journal_lines_insert ON journal_entry_lines WITH CHECK (
    (pos.has_business_permission(business_id, 'sales.write') OR pos.has_business_permission(business_id, 'inventory.write'))
    AND NOT EXISTS (
        SELECT 1 FROM journal_entries j LEFT JOIN sale_returns r ON (r.business_id, r.sale_id) = (j.business_id, j.source_sale_id)
        WHERE (j.business_id, j.id) = (journal_entry_lines.business_id, journal_entry_lines.journal_entry_id)
          AND (j.source_sale_return_id IS NOT NULL OR r.id IS NOT NULL OR j.source_payable_id IS NOT NULL OR j.source_receivable_id IS NOT NULL)
    )
);

CREATE FUNCTION pos.customer_receivable_balance(scope_id uuid, original_sale uuid) RETURNS bigint
LANGUAGE sql STABLE SET search_path = pg_catalog, pos, pg_temp AS $$
    SELECT p.amount_minor - COALESCE((
        SELECT sum(COALESCE(refund.amount_minor, p.amount_minor)) FROM sale_return_payments refund
        WHERE (refund.business_id, refund.sale_id, refund.payment_id) = (p.business_id, p.sale_id, p.id)
    ), 0) - COALESCE((
        SELECT sum(CASE WHEN doc.reversed_payment_id IS NULL THEN doc.amount_minor ELSE -doc.amount_minor END)
        FROM receivable_documents doc WHERE (doc.business_id, doc.sale_id) = (p.business_id, p.sale_id)
    ), 0)
    FROM sale_payments p WHERE (p.business_id, p.sale_id) = ($1, $2) AND p.method = 'on_account'
$$;

CREATE FUNCTION pos.post_receivable_payment(scope_id uuid, original_sale uuid, reverse_id uuid, command_id uuid,
    paid bigint, paying_method text, paid_reference text, memo text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pos, pg_temp AS $$
DECLARE
    selected_sale uuid;
    balance bigint;
    previous receivable_documents%ROWTYPE;
    document receivable_documents%ROWTYPE;
    journal uuid;
    tender_code text;
BEGIN
    IF NOT COALESCE(has_business_permission(scope_id, 'accounting.write'), false) THEN
        RAISE EXCEPTION 'Accounting write permission required' USING ERRCODE = '42501';
    END IF;
    IF reverse_id IS NOT NULL THEN
        SELECT * INTO previous FROM receivable_documents WHERE (business_id, id) = (scope_id, reverse_id) AND reversed_payment_id IS NULL;
        IF NOT FOUND THEN RAISE EXCEPTION 'Customer payment not found' USING ERRCODE = 'P0441'; END IF;
        selected_sale := previous.sale_id;
        paid := previous.amount_minor;
        paying_method := previous.method;
        paid_reference := NULL;
    ELSE
        selected_sale := original_sale;
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('pos:' || scope_id || ':sale-return:' || selected_sale, 0));
    SELECT * INTO document FROM receivable_documents WHERE (business_id, client_id) = (scope_id, command_id);
    IF FOUND THEN
        IF (document.sale_id, document.reversed_payment_id, document.amount_minor, document.method, document.reference, document.note)
            IS DISTINCT FROM (selected_sale, reverse_id, paid, paying_method, paid_reference, memo) THEN
            RAISE EXCEPTION 'Receivable command conflict' USING ERRCODE = 'P0442';
        END IF;
        RETURN document.id;
    END IF;
    balance := customer_receivable_balance(scope_id, selected_sale);
    IF balance IS NULL THEN RAISE EXCEPTION 'Credit sale not found' USING ERRCODE = 'P0441'; END IF;
    IF reverse_id IS NULL AND paid > balance THEN RAISE EXCEPTION 'Payment exceeds balance' USING ERRCODE = 'P0443'; END IF;
    INSERT INTO receivable_documents (business_id, sale_id, reversed_payment_id, client_id, amount_minor, method, reference, note, created_by)
    VALUES (scope_id, selected_sale, reverse_id, command_id, paid, paying_method, paid_reference, memo, context_user_id())
    RETURNING * INTO document;
    tender_code := CASE paying_method WHEN 'cash' THEN '1000' WHEN 'bank_transfer' THEN '1020' END;
    INSERT INTO journal_entries (business_id, source_receivable_id, description, created_by)
    VALUES (scope_id, document.id, CASE WHEN reverse_id IS NULL THEN 'Customer payment' ELSE 'Customer payment reversal' END, context_user_id())
    RETURNING id INTO journal;
    INSERT INTO journal_entry_lines (business_id, journal_entry_id, account_id, debit_minor, credit_minor)
    SELECT scope_id, journal, account.id,
        CASE WHEN (account.code = tender_code) = (reverse_id IS NULL) THEN paid ELSE 0 END,
        CASE WHEN (account.code = tender_code) = (reverse_id IS NOT NULL) THEN paid ELSE 0 END
    FROM chart_of_accounts account WHERE account.business_id = scope_id AND account.code IN ('1100', tender_code);
    RETURN document.id;
END;
$$;

REVOKE ALL ON FUNCTION customer_receivable_balance(uuid, uuid),
    post_receivable_payment(uuid, uuid, uuid, uuid, bigint, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION customer_receivable_balance(uuid, uuid),
    post_receivable_payment(uuid, uuid, uuid, uuid, bigint, text, text, text) TO pos_runtime;

ALTER TABLE sale_return_payments
    DROP CONSTRAINT sale_return_payments_method_check,
    DROP CONSTRAINT sale_return_payments_check,
    ADD CONSTRAINT sale_refund_reference_check CHECK (
        (method IN ('cash', 'on_account') AND reference IS NULL)
        OR (method IN ('card', 'bank_transfer') AND reference IS NOT NULL
            AND reference COLLATE "C" ~ '^[A-Za-z0-9][A-Za-z0-9._/-]{0,63}$')
    );

ALTER FUNCTION pos.quote_partial_return(uuid, uuid, jsonb) RENAME TO quote_partial_return_internal;
REVOKE ALL ON FUNCTION quote_partial_return_internal(uuid, uuid, jsonb) FROM pos_runtime;
CREATE FUNCTION pos.quote_partial_return(scope_id uuid, original_sale uuid, requested jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pos, pg_temp AS $$
DECLARE
    quote jsonb;
BEGIN
    IF NOT COALESCE(has_business_permission(scope_id, 'sales.return'), false) THEN
        RAISE EXCEPTION 'Sale return permission required' USING ERRCODE = '42501';
    END IF;
    quote := quote_partial_return_internal(scope_id, original_sale, requested);
    IF (quote ->> 'total')::bigint > customer_receivable_balance(scope_id, original_sale) THEN
        RAISE EXCEPTION 'Return exceeds the outstanding customer balance' USING ERRCODE = 'P0444';
    END IF;
    RETURN quote;
END;
$$;
REVOKE ALL ON FUNCTION quote_partial_return(uuid, uuid, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION quote_partial_return(uuid, uuid, jsonb) TO pos_runtime;

CREATE OR REPLACE FUNCTION pos.post_partial_return(scope_id uuid, original_sale uuid, command_id uuid, reason text, requested jsonb,
    expected_version int, refs jsonb) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pos, pg_temp AS $$
DECLARE
    actor uuid := context_user_id();
    sale sales%ROWTYPE;
    prior sale_returns%ROWTYPE;
    payload jsonb := jsonb_build_array(requested, expected_version, refs);
    quote jsonb;
    line record;
    refund record;
    returned uuid;
    movement uuid;
    journal uuid;
    product uuid;
    revenue bigint;
    costs bigint := 0;
    total bigint;
    tax bigint;
BEGIN
    IF NOT COALESCE(has_business_permission(scope_id, 'sales.return'), false) THEN
        RAISE EXCEPTION 'Sale return permission required' USING ERRCODE = '42501';
    END IF;
    IF jsonb_typeof(refs) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'Invalid refund references' USING ERRCODE = '22023'; END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('pos:' || scope_id || ':return-command:' || command_id, 0));
    PERFORM pg_advisory_xact_lock(hashtextextended('pos:' || scope_id || ':sale-return:' || original_sale, 0));
    SELECT * INTO prior FROM sale_returns WHERE (business_id, client_id) = (scope_id, command_id);
    IF FOUND THEN
        IF (prior.created_by, prior.sale_id, prior.reason, prior.command_payload) IS DISTINCT FROM (actor, original_sale, btrim(reason), payload)
        THEN RAISE EXCEPTION 'Return command already used' USING ERRCODE = '23505', CONSTRAINT = 'sale_return_command_conflict'; END IF;
        RETURN prior.id;
    END IF;

    FOR product IN SELECT product_id FROM sale_items WHERE (business_id, sale_id) = (scope_id, original_sale) ORDER BY product_id
    LOOP
        PERFORM pg_advisory_xact_lock(hashtextextended('pos:' || scope_id || ':product:' || product, 0));
    END LOOP;
    SELECT * INTO sale FROM sales WHERE (business_id, id) = (scope_id, original_sale);
    IF NOT FOUND THEN RAISE EXCEPTION 'Sale not found' USING ERRCODE = 'P0002'; END IF;
    PERFORM 1 FROM journal_entries WHERE (business_id, source_sale_id) = (scope_id, original_sale) FOR UPDATE;
    quote := quote_partial_return(scope_id, original_sale, requested);
    IF (quote ->> 'version')::int IS DISTINCT FROM expected_version THEN
        RAISE EXCEPTION 'Return changed since quote' USING ERRCODE = 'P0435';
    END IF;
    IF (SELECT count(*) FROM jsonb_each(refs)) <> (SELECT count(*) FROM jsonb_to_recordset(quote -> 'refunds') f(method text) WHERE method IN ('card', 'bank_transfer'))
       OR EXISTS (SELECT 1 FROM jsonb_to_recordset(quote -> 'refunds') f(id uuid, method text)
           WHERE method IN ('card', 'bank_transfer') AND COALESCE(refs ->> f.id::text, '') COLLATE "C" !~ '^[A-Za-z0-9][A-Za-z0-9._/-]{0,63}$') THEN
        RAISE EXCEPTION 'Refund references required' USING ERRCODE = '23514', CONSTRAINT = 'sale_return_refund_references';
    END IF;

    total := (quote ->> 'total')::bigint;
    tax := (quote ->> 'tax')::bigint;
    revenue := total - tax;
    INSERT INTO sale_returns (business_id, sale_id, warehouse_id, client_id, reason, created_by, closes_sale,
        subtotal_minor, discount_minor, tax_minor, total_minor, command_payload)
    VALUES (scope_id, original_sale, sale.warehouse_id, command_id, btrim(reason), actor, (quote ->> 'closesSale')::boolean,
        (quote ->> 'subtotal')::bigint, (quote ->> 'discount')::bigint, tax, total, payload) RETURNING id INTO returned;
    FOR refund IN SELECT * FROM jsonb_to_recordset(quote -> 'refunds') f(id uuid, method text, amount bigint)
    LOOP
        INSERT INTO sale_return_payments (business_id, return_id, sale_id, payment_id, method, reference, amount_minor)
        VALUES (scope_id, returned, original_sale, refund.id, refund.method, refs ->> refund.id::text, refund.amount);
    END LOOP;
    FOR line IN SELECT * FROM jsonb_to_recordset(quote -> 'items') x(product uuid, quantity numeric, "unitCost" bigint, cost bigint, tags jsonb)
    LOOP
        costs := costs + line.cost;
        INSERT INTO inventory_balances AS balance (business_id, warehouse_id, product_id, quantity, value_minor)
        VALUES (scope_id, sale.warehouse_id, line.product, line.quantity, line.cost)
        ON CONFLICT (business_id, warehouse_id, product_id) DO UPDATE
        SET quantity = balance.quantity + EXCLUDED.quantity, value_minor = balance.value_minor + EXCLUDED.value_minor, updated_at = now();
        INSERT INTO inventory_movements (business_id, warehouse_id, product_id, movement_type, quantity_delta,
            unit_cost_minor, value_delta_minor, sale_return_id, created_by)
        VALUES (scope_id, sale.warehouse_id, line.product, 'sale_return', line.quantity, line."unitCost", line.cost, returned, actor)
        RETURNING id INTO movement;
        INSERT INTO stock_tag_movements (business_id, movement_id, product_id, tag_id, quantity_delta)
        SELECT scope_id, movement, line.product, selected.tag, selected.quantity
        FROM jsonb_to_recordset(line.tags) AS selected(tag uuid, quantity numeric);
    END LOOP;
    IF total > 0 OR costs > 0 THEN
        INSERT INTO journal_entries (business_id, source_sale_return_id, description, created_by)
        VALUES (scope_id, returned, 'Return of ' || sale.number, actor) RETURNING id INTO journal;
        INSERT INTO journal_entry_lines (business_id, journal_entry_id, account_id, debit_minor, credit_minor)
        SELECT scope_id, journal, account.id, posting.debit, posting.credit
        FROM (
            VALUES ('4000', revenue, 0::bigint), ('2100', tax, 0::bigint), ('1200', costs, 0::bigint), ('5000', 0::bigint, costs)
            UNION ALL
            SELECT CASE f.method WHEN 'cash' THEN '1000' WHEN 'card' THEN '1010' WHEN 'bank_transfer' THEN '1020' WHEN 'on_account' THEN '1100' END, 0, sum(f.amount)::bigint
            FROM jsonb_to_recordset(quote -> 'refunds') f(method text, amount bigint) GROUP BY f.method
        ) AS posting(code, debit, credit)
        JOIN chart_of_accounts account ON (account.business_id, account.code) = (scope_id, posting.code)
        WHERE posting.debit > 0 OR posting.credit > 0;
    END IF;
    INSERT INTO audit_logs (business_id, actor_id, action, entity_type, entity_id, details)
    VALUES (scope_id, actor, 'post', 'sale_return', returned, jsonb_build_object('saleId', original_sale));
    RETURN returned;
END;
$$;

CREATE OR REPLACE FUNCTION pos.post_sale_return(scope_id uuid, original_sale_id uuid, command_id uuid, reason text, refs jsonb) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pos, pg_temp AS $$
DECLARE
    selection jsonb;
BEGIN
    IF NOT COALESCE(has_business_permission(scope_id, 'sales.return'), false) THEN
        RAISE EXCEPTION 'Sale return permission required' USING ERRCODE = '42501';
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('pos:' || scope_id || ':return-command:' || command_id, 0));
    IF EXISTS (SELECT 1 FROM sale_payments WHERE (business_id, sale_id) = (scope_id, original_sale_id) AND method = 'on_account') THEN
        SELECT jsonb_agg(jsonb_build_object('product', i.product_id, 'quantity', i.quantity::text, 'tags', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('tag', t.tag_id, 'quantity', (-t.quantity_delta)::text) ORDER BY t.tag_id)
            FROM inventory_movements m JOIN stock_tag_movements t ON (t.business_id, t.movement_id) = (m.business_id, m.id)
            WHERE (m.business_id, m.sale_id, m.product_id) = (i.business_id, i.sale_id, i.product_id)
        ), '[]'::jsonb)) ORDER BY i.product_id) INTO selection
        FROM sale_items i WHERE (i.business_id, i.sale_id) = (scope_id, original_sale_id);
        RETURN post_partial_return(scope_id, original_sale_id, command_id, reason, selection, 0, refs);
    END IF;
    IF EXISTS (SELECT 1 FROM sale_returns WHERE (business_id, client_id) = (scope_id, command_id) AND command_payload IS NOT NULL) THEN
        RAISE EXCEPTION 'Return command already used' USING ERRCODE = '23505', CONSTRAINT = 'sale_return_command_conflict';
    END IF;
    RETURN post_full_return_internal(scope_id, original_sale_id, command_id, reason, refs);
END;
$$;

