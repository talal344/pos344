SET LOCAL search_path = pg_catalog, pos, pg_temp;

INSERT INTO permissions (key) VALUES ('accounting.read'), ('accounting.close'), ('accounting.write');

INSERT INTO role_permissions (business_id, role_id, permission_key)
SELECT role.business_id, role.id, grants.permission_key
FROM roles AS role
CROSS JOIN (VALUES ('accounting.read'), ('accounting.close'), ('accounting.write')) AS grants(permission_key)
WHERE role.name IN ('Business Owner', 'Business Admin', 'Branch Manager', 'Accountant')
    OR (role.name IN ('Auditor', 'Report Viewer') AND grants.permission_key = 'accounting.read');

CREATE FUNCTION pos.accounting_role_defaults() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pos, pg_temp AS $$
BEGIN
    INSERT INTO role_permissions (business_id, role_id, permission_key)
    VALUES (NEW.business_id, NEW.id, 'accounting.read');
    IF NEW.name = 'Accountant' THEN
        INSERT INTO role_permissions (business_id, role_id, permission_key)
        VALUES (NEW.business_id, NEW.id, 'accounting.close'), (NEW.business_id, NEW.id, 'accounting.write');
    END IF;
    RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION accounting_role_defaults() FROM PUBLIC;
CREATE TRIGGER accounting_role_defaults AFTER INSERT ON roles FOR EACH ROW
WHEN (NEW.name IN ('Accountant', 'Auditor', 'Report Viewer')) EXECUTE FUNCTION accounting_role_defaults();

ALTER TABLE businesses ADD COLUMN accounting_closed_through date;

CREATE TABLE pos.accounting_period_closes (
    business_id uuid NOT NULL REFERENCES businesses(id),
    through_date date NOT NULL,
    closed_by uuid NOT NULL REFERENCES users(id),
    closed_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (business_id, through_date)
);
ALTER TABLE accounting_period_closes ENABLE ROW LEVEL SECURITY;
CREATE POLICY accounting_period_closes_read ON accounting_period_closes FOR SELECT TO pos_runtime
USING (pos.has_business_permission(business_id, 'accounting.read'));
GRANT SELECT ON accounting_period_closes TO pos_runtime;

CREATE FUNCTION pos.close_accounting_period(scope_id uuid, through_date date) RETURNS date
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pos, pg_temp AS $$
DECLARE
    business businesses%ROWTYPE;
BEGIN
    IF NOT COALESCE(has_business_permission(scope_id, 'accounting.close'), false) THEN
        RAISE EXCEPTION 'Accounting close permission required' USING ERRCODE = '42501';
    END IF;
    SELECT * INTO STRICT business FROM businesses WHERE id = scope_id FOR NO KEY UPDATE;
    IF EXISTS (SELECT 1 FROM accounting_period_closes c WHERE (c.business_id, c.through_date) = (scope_id, $2)) THEN
        RETURN business.accounting_closed_through;
    END IF;
    IF through_date IS NULL OR NOT isfinite(through_date)
       OR through_date >= (statement_timestamp() AT TIME ZONE business.time_zone)::date
       OR through_date <= business.accounting_closed_through THEN
        RAISE EXCEPTION 'Invalid period close date' USING ERRCODE = 'P0402';
    END IF;
    UPDATE businesses SET accounting_closed_through = through_date WHERE id = scope_id;
    INSERT INTO accounting_period_closes (business_id, through_date, closed_by)
    VALUES (scope_id, through_date, context_user_id());
    RETURN through_date;
END;
$$;

CREATE FUNCTION pos.check_accounting_period() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pos, pg_temp AS $$
DECLARE
    posting_date timestamptz;
    business businesses%ROWTYPE;
BEGIN
    SELECT * INTO STRICT business FROM businesses WHERE id = NEW.business_id FOR SHARE;
    IF business.accounting_closed_through IS NULL THEN RETURN NEW; END IF;
    IF TG_TABLE_NAME = 'journal_entries' THEN
        posting_date := NEW.created_at;
    ELSE
        SELECT created_at INTO STRICT posting_date FROM journal_entries
        WHERE (business_id, id) = (NEW.business_id, NEW.journal_entry_id);
    END IF;
    IF (posting_date AT TIME ZONE business.time_zone)::date <= business.accounting_closed_through THEN
        RAISE EXCEPTION 'The accounting period is closed' USING ERRCODE = 'P0401';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER journal_open_period BEFORE INSERT ON journal_entries
FOR EACH ROW EXECUTE FUNCTION check_accounting_period();
CREATE CONSTRAINT TRIGGER journal_lines_open_period AFTER INSERT ON journal_entry_lines
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_accounting_period();

CREATE INDEX journal_entries_business_date_idx ON journal_entries (business_id, created_at);

CREATE FUNCTION pos.accounting_balances(scope_id uuid, from_date date, through_date date)
RETURNS TABLE(code text, name text, type text, opening text, debit text, credit text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pos, pg_temp AS $$
DECLARE
    business_zone text;
    start_time timestamptz;
    end_time timestamptz;
BEGIN
    IF NOT COALESCE(has_business_permission(scope_id, 'accounting.read'), false) THEN
        RAISE EXCEPTION 'Accounting read permission required' USING ERRCODE = '42501';
    END IF;
    IF from_date IS NULL OR through_date IS NULL OR NOT isfinite(from_date) OR NOT isfinite(through_date)
       OR from_date > through_date THEN
        RAISE EXCEPTION 'Invalid report dates' USING ERRCODE = '22023';
    END IF;
    SELECT time_zone INTO STRICT business_zone FROM businesses WHERE id = scope_id;
    start_time := from_date::timestamp AT TIME ZONE business_zone;
    end_time := (through_date + 1)::timestamp AT TIME ZONE business_zone;

    RETURN QUERY
    WITH activity AS (
        SELECT line.account_id,
            sum(line.debit_minor - line.credit_minor) FILTER (WHERE entry.created_at < start_time) AS opening,
            sum(line.debit_minor) FILTER (WHERE entry.created_at >= start_time) AS debit,
            sum(line.credit_minor) FILTER (WHERE entry.created_at >= start_time) AS credit
        FROM journal_entries AS entry
        JOIN journal_entry_lines AS line ON (line.business_id, line.journal_entry_id) = (entry.business_id, entry.id)
        WHERE entry.business_id = scope_id AND entry.created_at < end_time
        GROUP BY line.account_id
    )
    SELECT account.code, account.name, account.type, COALESCE(activity.opening, 0)::text,
        COALESCE(activity.debit, 0)::text, COALESCE(activity.credit, 0)::text
    FROM chart_of_accounts AS account LEFT JOIN activity ON activity.account_id = account.id
    WHERE account.business_id = scope_id
    ORDER BY account.code;
END;
$$;

REVOKE ALL ON FUNCTION close_accounting_period(uuid, date), check_accounting_period(),
    accounting_balances(uuid, date, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION close_accounting_period(uuid, date), accounting_balances(uuid, date, date) TO pos_runtime;
