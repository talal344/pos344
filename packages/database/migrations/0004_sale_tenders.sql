SET LOCAL search_path = pg_catalog, pos, pg_temp;

ALTER TABLE sale_payments
    ADD COLUMN reference text,
    DROP CONSTRAINT sale_payments_method_check,
    ADD CONSTRAINT sale_payments_tender_check CHECK (
        (method = 'cash' AND reference IS NULL) OR
        (method IN ('card', 'bank_transfer') AND reference IS NOT NULL
            AND reference COLLATE "C" ~ '^[A-Za-z0-9][A-Za-z0-9._/-]{0,63}$')
    );

CREATE UNIQUE INDEX sale_payments_reference_idx
    ON sale_payments (business_id, method, reference) WHERE reference IS NOT NULL;

-- Use the same accounts for existing businesses and for future onboarding.
INSERT INTO chart_of_accounts (business_id, code, name, type)
SELECT businesses.id, accounts.code, accounts.name, 'asset'
FROM businesses CROSS JOIN (VALUES ('1010', 'Card Clearing'), ('1020', 'Bank Transfers')) AS accounts(code, name);

CREATE FUNCTION pos.create_business_tender_accounts() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, pos, pg_temp AS $$
BEGIN
    INSERT INTO chart_of_accounts (business_id, code, name, type) VALUES
        (NEW.id, '1010', 'Card Clearing', 'asset'), (NEW.id, '1020', 'Bank Transfers', 'asset');
    RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION create_business_tender_accounts() FROM PUBLIC;
CREATE TRIGGER business_tender_accounts AFTER INSERT ON businesses
FOR EACH ROW EXECUTE FUNCTION create_business_tender_accounts();

-- Extend journal validation for noncash tenders, including lines appended to an existing entry.
CREATE OR REPLACE FUNCTION pos.ensure_balanced_journal(target_business uuid, target_entry uuid) RETURNS void
    LANGUAGE plpgsql SET search_path = pg_catalog, pos, pg_temp AS $$
BEGIN
    IF EXISTS (SELECT 1 FROM journal_entries WHERE (business_id, id) = (target_business, target_entry))
        AND NOT EXISTS (
            SELECT 1 FROM journal_entry_lines
            WHERE (business_id, journal_entry_id) = (target_business, target_entry)
            GROUP BY business_id, journal_entry_id
            HAVING count(*) >= 2 AND sum(debit_minor) = sum(credit_minor)
        ) THEN
        RAISE EXCEPTION 'Journal entry % is not balanced', target_entry USING ERRCODE = '23514';
    END IF;

    IF EXISTS (
        SELECT 1 FROM journal_entries AS entry
        JOIN sale_payments AS payment
            ON (payment.business_id, payment.sale_id) = (entry.business_id, entry.source_sale_id)
        WHERE (entry.business_id, entry.id) = (target_business, target_entry)
            AND payment.method IN ('card', 'bank_transfer')
            AND NOT EXISTS (
                SELECT 1 FROM journal_entry_lines AS line
                JOIN chart_of_accounts AS account ON (account.business_id, account.id) = (line.business_id, line.account_id)
                WHERE (line.business_id, line.journal_entry_id) = (target_business, target_entry)
                    AND account.code IN ('1000', '1010', '1020')
                HAVING count(*) = 1 AND bool_and(
                    account.code = CASE payment.method WHEN 'card' THEN '1010' ELSE '1020' END
                    AND line.debit_minor = payment.amount_minor AND line.credit_minor = 0
                )
            )
    ) THEN
        RAISE EXCEPTION 'Journal entry % does not match the sale tender', target_entry USING ERRCODE = '23514';
    END IF;
END;
$$;

-- Historical cash payments use the same single-tender model.
ALTER TABLE sale_payments ADD CONSTRAINT sale_payments_one_per_sale UNIQUE (business_id, sale_id);
DROP INDEX sale_payments_sale_idx;
