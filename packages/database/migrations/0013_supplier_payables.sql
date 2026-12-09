SET LOCAL search_path = pg_catalog, pos, pg_temp;

INSERT INTO chart_of_accounts (business_id, code, name, type)
SELECT id, '2000', 'Accounts Payable', 'liability' FROM businesses;

CREATE FUNCTION pos.create_payable_account() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pos, pg_temp AS $$
BEGIN
    INSERT INTO chart_of_accounts (business_id, code, name, type)
    VALUES (NEW.id, '2000', 'Accounts Payable', 'liability');
    RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION create_payable_account() FROM PUBLIC;
CREATE TRIGGER business_payable_account AFTER INSERT ON businesses FOR EACH ROW EXECUTE FUNCTION create_payable_account();

CREATE TABLE pos.payable_documents (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id uuid NOT NULL REFERENCES businesses(id),
    supplier_id uuid NOT NULL,
    kind text NOT NULL CHECK (kind IN ('invoice', 'payment', 'reversal')),
    target_id uuid,
    client_id uuid NOT NULL,
    payload jsonb NOT NULL,
    amount_minor bigint NOT NULL CHECK (amount_minor > 0),
    reference text CHECK (length(reference) BETWEEN 1 AND 80),
    method text CHECK (method IN ('cash', 'bank_transfer')),
    due_on date,
    note text NOT NULL CHECK (length(note) <= 500),
    created_by uuid NOT NULL REFERENCES users(id),
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (business_id, id),
    UNIQUE (business_id, client_id),
    CHECK ((kind = 'invoice') = (target_id IS NULL)),
    CHECK ((kind = 'invoice') = (due_on IS NOT NULL)),
    CHECK ((kind = 'payment') = (method IS NOT NULL)),
    CHECK (kind <> 'invoice' OR reference IS NOT NULL),
    CHECK (target_id IS DISTINCT FROM id),
    FOREIGN KEY (business_id, target_id) REFERENCES payable_documents(business_id, id),
    FOREIGN KEY (business_id, supplier_id) REFERENCES suppliers(business_id, id)
);
CREATE UNIQUE INDEX payable_document_reversal_idx ON payable_documents (business_id, target_id) WHERE kind = 'reversal';
CREATE UNIQUE INDEX supplier_payment_reference_idx ON payable_documents (business_id, method, reference)
    WHERE kind = 'payment' AND reference IS NOT NULL;
CREATE INDEX payable_documents_dates_idx ON payable_documents (business_id, kind, created_at DESC, id);
CREATE INDEX payable_documents_target_idx ON payable_documents (business_id, target_id);

CREATE TABLE pos.payable_invoice_receipts (
    business_id uuid NOT NULL,
    invoice_id uuid NOT NULL,
    receipt_id uuid NOT NULL,
    PRIMARY KEY (business_id, invoice_id, receipt_id),
    FOREIGN KEY (business_id, invoice_id) REFERENCES payable_documents(business_id, id),
    FOREIGN KEY (business_id, receipt_id) REFERENCES inventory_documents(business_id, id)
);
CREATE INDEX payable_invoice_receipts_lookup_idx ON payable_invoice_receipts(business_id, receipt_id);

ALTER TABLE payable_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE payable_invoice_receipts ENABLE ROW LEVEL SECURITY;
CREATE POLICY payable_documents_read ON payable_documents FOR SELECT TO pos_runtime
    USING (pos.has_business_permission(business_id, 'accounting.read'));
CREATE POLICY payable_invoice_receipts_read ON payable_invoice_receipts FOR SELECT TO pos_runtime
    USING (pos.has_business_permission(business_id, 'accounting.read'));
GRANT SELECT ON payable_documents, payable_invoice_receipts TO pos_runtime;

ALTER TABLE journal_entries ADD COLUMN source_payable_id uuid,
    DROP CONSTRAINT journal_source,
    ADD CONSTRAINT journal_source CHECK (num_nonnulls(source_sale_id, source_inventory_movement_id, source_sale_return_id, source_payable_id) = 1),
    ADD UNIQUE (business_id, source_payable_id),
    ADD FOREIGN KEY (business_id, source_payable_id) REFERENCES payable_documents(business_id, id);

ALTER POLICY journal_lines_insert ON journal_entry_lines WITH CHECK (
    (pos.has_business_permission(business_id, 'sales.write') OR pos.has_business_permission(business_id, 'inventory.write'))
    AND NOT EXISTS (
        SELECT 1 FROM journal_entries j LEFT JOIN sale_returns r ON (r.business_id, r.sale_id) = (j.business_id, j.source_sale_id)
        WHERE (j.business_id, j.id) = (journal_entry_lines.business_id, journal_entry_lines.journal_entry_id)
          AND (j.source_sale_return_id IS NOT NULL OR r.id IS NOT NULL OR j.source_payable_id IS NOT NULL)
    )
);

CREATE FUNCTION pos.open_supplier_receipts(scope_id uuid)
RETURNS TABLE (id uuid, number text, supplier_id uuid, supplier_name text, amount_minor bigint, created_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pos, pg_temp AS $$
BEGIN
    IF NOT COALESCE(has_business_permission(scope_id, 'accounting.read'), false)
       AND NOT COALESCE(has_business_permission(scope_id, 'accounting.write'), false) THEN
        RAISE EXCEPTION 'Accounting permission required' USING ERRCODE = '42501';
    END IF;
    RETURN QUERY
    SELECT receipt.id, receipt.number, supplier.id, supplier.name, total.value, receipt.created_at
    FROM inventory_documents AS receipt
    JOIN purchase_orders AS orders ON (orders.business_id, orders.id) = (receipt.business_id, receipt.order_id)
    JOIN suppliers AS supplier ON (supplier.business_id, supplier.id) = (orders.business_id, orders.supplier_id)
    CROSS JOIN LATERAL (
        SELECT sum(line.value_delta_minor)::bigint AS value FROM inventory_document_lines AS line
        WHERE (line.business_id, line.document_id) = (receipt.business_id, receipt.id)
    ) AS total
    WHERE receipt.business_id = scope_id AND receipt.kind = 'purchase' AND total.value > 0
      AND NOT EXISTS (
        SELECT 1 FROM payable_invoice_receipts AS link
        WHERE (link.business_id, link.receipt_id) = (receipt.business_id, receipt.id)
          AND NOT EXISTS (SELECT 1 FROM payable_documents AS reversal
            WHERE (reversal.business_id, reversal.target_id) = (link.business_id, link.invoice_id) AND kind = 'reversal')
      );
END;
$$;

CREATE FUNCTION pos.supplier_invoice_balance(scope_id uuid, invoice_id uuid) RETURNS bigint
LANGUAGE sql STABLE SET search_path = pg_catalog, pos, pg_temp AS $$
    SELECT CASE WHEN EXISTS (
        SELECT 1 FROM payable_documents AS reversal WHERE (reversal.business_id, reversal.target_id) = ($1, $2) AND reversal.kind = 'reversal'
    ) THEN 0 ELSE invoice.amount_minor - COALESCE((
        SELECT sum(payment.amount_minor)::bigint FROM payable_documents AS payment
        WHERE (payment.business_id, payment.target_id) = ($1, $2) AND payment.kind = 'payment'
          AND NOT EXISTS (SELECT 1 FROM payable_documents AS reversal
             WHERE (reversal.business_id, reversal.target_id) = (payment.business_id, payment.id) AND reversal.kind = 'reversal')
    ), 0) END
    FROM payable_documents AS invoice WHERE (invoice.business_id, invoice.id) = ($1, $2) AND invoice.kind = 'invoice'
$$;

CREATE FUNCTION pos.post_payable(scope_id uuid, command_id uuid, action text, target uuid, receipts uuid[],
    amount bigint, payment_method text, payment_reference text, due_date date, memo text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pos, pg_temp AS $$
DECLARE
    payload jsonb := jsonb_build_array(action, target, receipts, amount, payment_method, payment_reference, due_date, memo);
    original payable_documents%ROWTYPE;
    document payable_documents%ROWTYPE;
    supplier uuid;
    distinct_suppliers int;
    source_count int;
    total bigint;
    journal uuid;
    debit_code text;
    credit_code text;
BEGIN
    IF NOT COALESCE(has_business_permission(scope_id, 'accounting.write'), false) THEN
        RAISE EXCEPTION 'Accounting write permission required' USING ERRCODE = '42501';
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('pos:payables:' || scope_id::text, 0));
    SELECT * INTO document FROM payable_documents WHERE business_id = scope_id AND client_id = command_id;
    IF FOUND THEN
        IF document.payload <> payload THEN
            RAISE EXCEPTION 'Command already used' USING ERRCODE = 'P0410';
        END IF;
        RETURN document.id;
    END IF;
    IF action = 'invoice' THEN
        IF cardinality(receipts) IS NULL OR cardinality(receipts) NOT BETWEEN 1 AND 50 OR due_date IS NULL OR NOT isfinite(due_date)
            OR payment_reference IS NULL OR target IS NOT NULL OR payment_method IS NOT NULL OR amount IS NOT NULL THEN
            RAISE EXCEPTION 'Invalid invoice' USING ERRCODE = '22023';
        END IF;
        SELECT (array_agg(DISTINCT source.supplier_id))[1], count(DISTINCT source.supplier_id), count(*), sum(source.amount_minor)
        INTO supplier, distinct_suppliers, source_count, total FROM open_supplier_receipts(scope_id) AS source WHERE source.id = ANY(receipts);
        IF source_count <> cardinality(receipts) OR distinct_suppliers <> 1 THEN
            RAISE EXCEPTION 'Select available receipts for one supplier' USING ERRCODE = 'P0411';
        END IF;
        IF EXISTS (
            SELECT 1 FROM payable_documents AS invoice
            WHERE invoice.business_id = scope_id AND invoice.kind = 'invoice' AND invoice.supplier_id = supplier
              AND lower(invoice.reference) = lower(payment_reference)
              AND NOT EXISTS (SELECT 1 FROM payable_documents AS reversal
                WHERE (reversal.business_id, reversal.target_id) = (invoice.business_id, invoice.id) AND reversal.kind = 'reversal')
        ) THEN
            RAISE EXCEPTION 'Supplier invoice reference already used' USING ERRCODE = '23505';
        END IF;
        debit_code := '2110';
        credit_code := '2000';
    ELSIF action = 'payment' OR action = 'reversal' THEN
        SELECT * INTO original FROM payable_documents WHERE (business_id, id) = (scope_id, target);
        IF NOT FOUND OR original.kind = 'reversal' THEN
            RAISE EXCEPTION 'Payable document not found' USING ERRCODE = 'P0412';
        END IF;
        IF EXISTS (SELECT 1 FROM payable_documents WHERE (business_id, target_id) = (scope_id, target) AND kind = 'reversal') THEN
            RAISE EXCEPTION 'Payable document was reversed' USING ERRCODE = 'P0413';
        END IF;
        IF receipts IS NOT NULL OR due_date IS NOT NULL THEN
            RAISE EXCEPTION 'Invalid payable event' USING ERRCODE = '22023';
        END IF;
        supplier := original.supplier_id;
        IF action = 'payment' THEN
            IF original.kind <> 'invoice' OR amount IS NULL OR amount <= 0
              OR payment_method IS NULL OR payment_method NOT IN ('cash', 'bank_transfer')
              OR (payment_method = 'bank_transfer') <> (payment_reference IS NOT NULL) THEN
                RAISE EXCEPTION 'Invalid supplier payment' USING ERRCODE = '22023';
            END IF;
            IF amount > supplier_invoice_balance(scope_id, original.id) THEN
                RAISE EXCEPTION 'Payment exceeds balance' USING ERRCODE = 'P0414';
            END IF;
            total := amount;
            debit_code := '2000';
            credit_code := CASE WHEN payment_method = 'cash' THEN '1000' ELSE '1020' END;
        ELSE
            IF amount IS NOT NULL OR payment_method IS NOT NULL OR payment_reference IS NOT NULL OR COALESCE(length(btrim(memo)), 0) = 0 THEN
                RAISE EXCEPTION 'Invalid payable reversal' USING ERRCODE = '22023';
            END IF;
            IF original.kind = 'invoice' AND supplier_invoice_balance(scope_id, original.id) <> original.amount_minor THEN
                RAISE EXCEPTION 'Reverse the payments first' USING ERRCODE = 'P0415';
            END IF;
            total := original.amount_minor;
        END IF;
    ELSE
        RAISE EXCEPTION 'Invalid payable action' USING ERRCODE = '22023';
    END IF;

    INSERT INTO payable_documents (business_id, supplier_id, kind, target_id, client_id, payload, amount_minor,
        method, reference, due_on, note, created_by)
    VALUES (scope_id, supplier, action, target, command_id, payload, total,
        payment_method, payment_reference, due_date, COALESCE(memo, ''), context_user_id())
    RETURNING * INTO document;
    IF action = 'invoice' THEN
        INSERT INTO payable_invoice_receipts (business_id, invoice_id, receipt_id)
        SELECT scope_id, document.id, receipt FROM unnest(receipts) AS receipt;
    END IF;

    INSERT INTO journal_entries (business_id, source_payable_id, description, created_by)
    VALUES (scope_id, document.id, 'Supplier ' || action, context_user_id()) RETURNING id INTO journal;
    IF action = 'reversal' THEN
        INSERT INTO journal_entry_lines (business_id, journal_entry_id, account_id, debit_minor, credit_minor)
        SELECT scope_id, journal, line.account_id, line.credit_minor, line.debit_minor
        FROM journal_entries AS entry JOIN journal_entry_lines AS line ON (line.business_id, line.journal_entry_id) = (entry.business_id, entry.id)
        WHERE (entry.business_id, entry.source_payable_id) = (scope_id, original.id);
    ELSE
        INSERT INTO journal_entry_lines (business_id, journal_entry_id, account_id, debit_minor, credit_minor)
        SELECT scope_id, journal, account.id, CASE WHEN account.code = debit_code THEN total ELSE 0 END,
            CASE WHEN account.code = credit_code THEN total ELSE 0 END
        FROM chart_of_accounts AS account WHERE business_id = scope_id AND code IN (debit_code, credit_code);
    END IF;
    RETURN document.id;
END;
$$;

REVOKE ALL ON FUNCTION open_supplier_receipts(uuid), supplier_invoice_balance(uuid, uuid),
    post_payable(uuid, uuid, text, uuid, uuid[], bigint, text, text, date, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION open_supplier_receipts(uuid), supplier_invoice_balance(uuid, uuid),
    post_payable(uuid, uuid, text, uuid, uuid[], bigint, text, text, date, text) TO pos_runtime;
