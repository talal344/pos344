SET LOCAL search_path = pg_catalog, pos, pg_temp;

ALTER TABLE sale_returns DROP CONSTRAINT sale_returns_business_id_sale_id_key,
    ADD COLUMN closes_sale boolean NOT NULL DEFAULT true,
    ADD COLUMN subtotal_minor bigint,
    ADD COLUMN discount_minor bigint,
    ADD COLUMN tax_minor bigint,
    ADD COLUMN total_minor bigint,
    ADD COLUMN command_payload jsonb,
    ADD CONSTRAINT partial_return_amounts CHECK (
        (command_payload IS NULL AND closes_sale AND num_nonnulls(subtotal_minor, discount_minor, tax_minor, total_minor) = 0)
        OR (command_payload IS NOT NULL AND num_nonnulls(subtotal_minor, discount_minor, tax_minor, total_minor) = 4
            AND subtotal_minor >= discount_minor AND discount_minor >= 0 AND tax_minor >= 0
            AND total_minor = subtotal_minor - discount_minor + tax_minor)
    );
CREATE INDEX sale_returns_sale_idx ON sale_returns (business_id, sale_id, created_at DESC, id DESC);
CREATE UNIQUE INDEX sale_returns_final_idx ON sale_returns (business_id, sale_id) WHERE closes_sale;
ALTER TABLE sale_return_payments ADD COLUMN amount_minor bigint CHECK (amount_minor > 0);

CREATE OR REPLACE FUNCTION pos.check_reversal_journal() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pos, pg_temp AS $$
DECLARE
    original_entry uuid;
    reversing_entry uuid;
BEGIN
    SELECT original.id, reversal.id INTO original_entry, reversing_entry
    FROM journal_entries affected
    JOIN sale_returns r ON r.business_id = affected.business_id AND r.command_payload IS NULL
      AND (r.id = affected.source_sale_return_id OR r.sale_id = affected.source_sale_id)
    JOIN journal_entries original ON (original.business_id, original.source_sale_id) = (r.business_id, r.sale_id)
    JOIN journal_entries reversal ON (reversal.business_id, reversal.source_sale_return_id) = (r.business_id, r.id)
    WHERE (affected.business_id, affected.id) = (NEW.business_id, NEW.journal_entry_id);
    IF NOT FOUND THEN RETURN NULL; END IF;
    IF EXISTS (
        SELECT account_id, debit_minor, credit_minor FROM journal_entry_lines
        WHERE (business_id, journal_entry_id) = (NEW.business_id, original_entry)
        EXCEPT ALL
        SELECT account_id, credit_minor, debit_minor FROM journal_entry_lines
        WHERE (business_id, journal_entry_id) = (NEW.business_id, reversing_entry)
    ) OR EXISTS (
        SELECT account_id, credit_minor, debit_minor FROM journal_entry_lines
        WHERE (business_id, journal_entry_id) = (NEW.business_id, reversing_entry)
        EXCEPT ALL
        SELECT account_id, debit_minor, credit_minor FROM journal_entry_lines
        WHERE (business_id, journal_entry_id) = (NEW.business_id, original_entry)
    ) THEN
        RAISE EXCEPTION 'Return journal must exactly reverse the original sale journal' USING ERRCODE = '23514';
    END IF;
    RETURN NULL;
END;
$$;

CREATE FUNCTION pos.quote_partial_return(scope_id uuid, original_sale uuid, requested jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pos, pg_temp AS $$
DECLARE
    sale sales%ROWTYPE;
    line record;
    sold sale_items%ROWTYPE;
    used numeric;
    tag record;
    tag_available numeric;
    tracked numeric;
    untracked_available numeric;
    returned_lines jsonb := '[]';
    paid_lines jsonb := '[]';
    return_count int;
    prior_subtotal bigint;
    prior_discount bigint;
    prior_tax bigint;
    prior_quantity numeric;
    subtotal bigint := 0;
    discount bigint;
    tax bigint;
    total bigint;
    original_subtotal numeric;
    remaining bigint;
    tender record;
    portion bigint;
BEGIN
    IF NOT COALESCE(has_business_permission(scope_id, 'sales.return'), false) THEN
        RAISE EXCEPTION 'Sale return permission required' USING ERRCODE = '42501';
    END IF;
    SELECT * INTO sale FROM sales WHERE (business_id, id) = (scope_id, original_sale);
    IF NOT FOUND THEN RAISE EXCEPTION 'Sale not found' USING ERRCODE = 'P0002'; END IF;
    IF EXISTS (SELECT 1 FROM sale_returns WHERE (business_id, sale_id) = (scope_id, original_sale) AND closes_sale) THEN
        RAISE EXCEPTION 'Sale already returned' USING ERRCODE = 'P0431';
    END IF;
    IF jsonb_typeof(requested) IS DISTINCT FROM 'array' OR jsonb_array_length(requested) NOT BETWEEN 1 AND 100 THEN
        RAISE EXCEPTION 'Select items to return' USING ERRCODE = 'P0432';
    END IF;
    IF EXISTS (SELECT 1 FROM jsonb_to_recordset(requested) AS x(product uuid) GROUP BY product HAVING count(*) <> 1) THEN
        RAISE EXCEPTION 'Duplicate return item' USING ERRCODE = 'P0432';
    END IF;
    SELECT count(*), COALESCE(sum(subtotal_minor), 0), COALESCE(sum(discount_minor), 0), COALESCE(sum(tax_minor), 0)
    INTO return_count, prior_subtotal, prior_discount, prior_tax
    FROM sale_returns WHERE (business_id, sale_id) = (scope_id, original_sale);
    SELECT COALESCE(sum(m.quantity_delta), 0) INTO prior_quantity
    FROM sale_returns r JOIN inventory_movements m ON (m.business_id, m.sale_return_id) = (r.business_id, r.id)
    WHERE (r.business_id, r.sale_id) = (scope_id, original_sale);

    FOR line IN SELECT * FROM jsonb_to_recordset(requested) AS x(product uuid, quantity numeric, tags jsonb) ORDER BY product
    LOOP
        SELECT * INTO sold FROM sale_items WHERE (business_id, sale_id, product_id) = (scope_id, original_sale, line.product);
        IF NOT FOUND OR line.quantity IS NULL OR line.quantity <= 0 OR scale(line.quantity) > 3
           OR jsonb_typeof(line.tags) IS DISTINCT FROM 'array' THEN
            RAISE EXCEPTION 'Invalid return item' USING ERRCODE = 'P0432';
        END IF;
        IF NOT EXISTS (SELECT 1 FROM products WHERE (business_id, id) = (scope_id, line.product) AND status = 'active') THEN
            RAISE EXCEPTION 'An item is archived' USING ERRCODE = 'P0433';
        END IF;
        SELECT COALESCE(sum(m.quantity_delta), 0) INTO used
        FROM sale_returns r JOIN inventory_movements m ON (m.business_id, m.sale_return_id) = (r.business_id, r.id)
        WHERE (r.business_id, r.sale_id, m.product_id) = (scope_id, original_sale, line.product);
        IF line.quantity > sold.quantity - used THEN
            RAISE EXCEPTION 'Return quantity exceeds the remaining quantity' USING ERRCODE = 'P0432';
        END IF;
        IF EXISTS (SELECT 1 FROM jsonb_to_recordset(line.tags) AS x(tag uuid) GROUP BY x.tag HAVING count(*) <> 1) THEN
            RAISE EXCEPTION 'Duplicate return tag' USING ERRCODE = 'P0434';
        END IF;

        SELECT sold.quantity - used + COALESCE((
            SELECT sum(a.quantity_delta) FROM inventory_movements m
            JOIN stock_tag_movements a ON (a.business_id, a.movement_id) = (m.business_id, m.id)
            WHERE (m.business_id, m.sale_id, m.product_id) = (scope_id, original_sale, line.product)
        ), 0) + COALESCE((
            SELECT sum(a.quantity_delta) FROM sale_returns r
            JOIN inventory_movements m ON (m.business_id, m.sale_return_id) = (r.business_id, r.id)
            JOIN stock_tag_movements a ON (a.business_id, a.movement_id) = (m.business_id, m.id)
            WHERE (r.business_id, r.sale_id, m.product_id) = (scope_id, original_sale, line.product)
        ), 0) INTO untracked_available;
        tracked := 0;
        FOR tag IN SELECT * FROM jsonb_to_recordset(line.tags) AS x(tag uuid, quantity numeric)
        LOOP
            SELECT -a.quantity_delta - COALESCE((
                SELECT sum(back.quantity_delta) FROM sale_returns r
                JOIN inventory_movements move ON (move.business_id, move.sale_return_id) = (r.business_id, r.id)
                JOIN stock_tag_movements back ON (back.business_id, back.movement_id) = (move.business_id, move.id)
                WHERE (r.business_id, r.sale_id, back.tag_id) = (scope_id, original_sale, tag.tag)
            ), 0) INTO tag_available
            FROM inventory_movements m JOIN stock_tag_movements a ON (a.business_id, a.movement_id) = (m.business_id, m.id)
            WHERE (m.business_id, m.sale_id, m.product_id, a.tag_id) = (scope_id, original_sale, line.product, tag.tag);
            IF NOT FOUND OR tag.quantity IS NULL OR tag.quantity <= 0 OR scale(tag.quantity) > 3 OR tag.quantity > tag_available THEN
                RAISE EXCEPTION 'Invalid batch or serial quantity' USING ERRCODE = 'P0434';
            END IF;
            IF EXISTS (SELECT 1 FROM stock_tags t
                WHERE (t.business_id, t.id) = (scope_id, tag.tag) AND t.kind = 'serial' AND (
                    tag.quantity <> 1 OR EXISTS (SELECT 1 FROM stock_tag_balances b
                        WHERE (b.business_id, b.tag_id) = (scope_id, tag.tag) AND b.quantity > 0))) THEN
                RAISE EXCEPTION 'Serial is already in stock or its quantity is invalid' USING ERRCODE = 'P0434';
            END IF;
            tracked := tracked + tag.quantity;
        END LOOP;
        IF tracked > line.quantity OR line.quantity - tracked > untracked_available THEN
            RAISE EXCEPTION 'Select the original batch or serial for the returned units' USING ERRCODE = 'P0434';
        END IF;
        subtotal := subtotal + round(sold.total_minor::numeric * (used + line.quantity) / sold.quantity)
            - round(sold.total_minor::numeric * used / sold.quantity);
        returned_lines := returned_lines || jsonb_build_array(jsonb_build_object('product', line.product, 'quantity', line.quantity,
            'tags', line.tags, 'unitCost', sold.unit_cost_minor::text, 'cost', (
                round(sold.cost_total_minor::numeric * (used + line.quantity) / sold.quantity)
                - round(sold.cost_total_minor::numeric * used / sold.quantity)
            )::text));
        prior_quantity := prior_quantity + line.quantity;
    END LOOP;

    original_subtotal := sale.total_minor::numeric - sale.tax_minor + sale.discount_minor;
    discount := round(sale.discount_minor::numeric * (prior_subtotal + subtotal) / original_subtotal) - prior_discount;
    tax := round(sale.tax_minor::numeric * (prior_subtotal + subtotal - prior_discount - discount)
        / (original_subtotal - sale.discount_minor)) - prior_tax;
    total := subtotal - discount + tax;
    remaining := total;
    FOR tender IN SELECT p.id, p.method, p.reference AS original_reference, p.amount_minor - COALESCE((
        SELECT sum(COALESCE(r.amount_minor, p.amount_minor))
        FROM sale_return_payments r WHERE (r.business_id, r.payment_id) = (p.business_id, p.id)
    ), 0) AS available FROM sale_payments p
    WHERE (p.business_id, p.sale_id) = (scope_id, original_sale)
    ORDER BY CASE p.method WHEN 'cash' THEN 0 WHEN 'card' THEN 1 ELSE 2 END, p.reference COLLATE "C", p.id
    LOOP
        EXIT WHEN remaining = 0;
        portion := LEAST(remaining, tender.available);
        IF portion <= 0 THEN CONTINUE; END IF;
        paid_lines := paid_lines || jsonb_build_array(jsonb_build_object('id', tender.id, 'method', tender.method,
            'amount', portion::text, 'reference', tender.original_reference));
        remaining := remaining - portion;
    END LOOP;
    IF remaining <> 0 THEN RAISE EXCEPTION 'Return does not reconcile to original tenders' USING ERRCODE = '23514'; END IF;
    RETURN jsonb_build_object('version', return_count, 'subtotal', subtotal::text, 'discount', discount::text, 'tax', tax::text,
        'total', total::text, 'items', returned_lines, 'refunds', paid_lines,
        'closesSale', prior_quantity = (SELECT sum(quantity) FROM sale_items WHERE (business_id, sale_id) = (scope_id, original_sale)));
END;
$$;

CREATE FUNCTION pos.post_partial_return(scope_id uuid, original_sale uuid, command_id uuid, reason text, requested jsonb,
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
    IF (SELECT count(*) FROM jsonb_each(refs)) <> (SELECT count(*) FROM jsonb_to_recordset(quote -> 'refunds') f(method text) WHERE method <> 'cash')
       OR EXISTS (SELECT 1 FROM jsonb_to_recordset(quote -> 'refunds') f(id uuid, method text)
           WHERE method <> 'cash' AND COALESCE(refs ->> f.id::text, '') COLLATE "C" !~ '^[A-Za-z0-9][A-Za-z0-9._/-]{0,63}$') THEN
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
            SELECT CASE f.method WHEN 'cash' THEN '1000' WHEN 'card' THEN '1010' WHEN 'bank_transfer' THEN '1020' END, 0, sum(f.amount)::bigint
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

REVOKE ALL ON FUNCTION quote_partial_return(uuid, uuid, jsonb), post_partial_return(uuid, uuid, uuid, text, jsonb, int, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION quote_partial_return(uuid, uuid, jsonb), post_partial_return(uuid, uuid, uuid, text, jsonb, int, jsonb) TO pos_runtime;

ALTER FUNCTION pos.post_sale_return(uuid, uuid, uuid, text, jsonb) RENAME TO post_full_return_internal;
REVOKE ALL ON FUNCTION pos.post_full_return_internal(uuid, uuid, uuid, text, jsonb) FROM pos_runtime;
CREATE FUNCTION pos.post_sale_return(scope_id uuid, original_sale_id uuid, command_id uuid, reason text, refs jsonb) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pos, pg_temp AS $$
BEGIN
    IF NOT COALESCE(has_business_permission(scope_id, 'sales.return'), false) THEN
        RAISE EXCEPTION 'Sale return permission required' USING ERRCODE = '42501';
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('pos:' || scope_id || ':return-command:' || command_id, 0));
    IF EXISTS (SELECT 1 FROM sale_returns WHERE (business_id, client_id) = (scope_id, command_id) AND command_payload IS NOT NULL) THEN
        RAISE EXCEPTION 'Return command already used' USING ERRCODE = '23505', CONSTRAINT = 'sale_return_command_conflict';
    END IF;
    RETURN post_full_return_internal(scope_id, original_sale_id, command_id, reason, refs);
END;
$$;
REVOKE ALL ON FUNCTION pos.post_sale_return(uuid, uuid, uuid, text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION pos.post_sale_return(uuid, uuid, uuid, text, jsonb) TO pos_runtime;
