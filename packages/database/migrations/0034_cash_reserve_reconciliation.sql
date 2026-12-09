SET LOCAL search_path = pg_catalog, pos, pg_temp;

CREATE TABLE pos.cash_reserve_counts (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id uuid NOT NULL,
    branch_id uuid NOT NULL,
    count_number integer NOT NULL CHECK (count_number > 0),
    command_id uuid NOT NULL,
    snapshot_revision bigint NOT NULL CHECK (snapshot_revision >= 0),
    previous_count_id uuid,
    opening_minor bigint CHECK (opening_minor >= 0),
    received_minor numeric CHECK (received_minor >= 0),
    issued_minor numeric CHECK (issued_minor >= 0),
    expected_minor numeric GENERATED ALWAYS AS (opening_minor + received_minor - issued_minor) STORED,
    counted_minor bigint NOT NULL CHECK (counted_minor BETWEEN 0 AND 99999999999999),
    reason text CHECK (length(btrim(reason)) BETWEEN 1 AND 250),
    created_by uuid NOT NULL REFERENCES users(id),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    UNIQUE (business_id, id),
    UNIQUE (business_id, branch_id, id),
    UNIQUE (business_id, branch_id, count_number),
    UNIQUE (business_id, branch_id, command_id),
    FOREIGN KEY (business_id, branch_id) REFERENCES branches(business_id, id),
    FOREIGN KEY (business_id, branch_id, previous_count_id) REFERENCES cash_reserve_counts(business_id, branch_id, id),
    CHECK ((count_number = 1 AND num_nonnulls(previous_count_id, opening_minor, received_minor, issued_minor) = 0)
        OR (count_number > 1 AND num_nonnulls(previous_count_id, opening_minor, received_minor, issued_minor) = 4)),
    CHECK (expected_minor IS NULL OR counted_minor = expected_minor OR reason IS NOT NULL)
);

CREATE TABLE pos.cash_reserves (
    business_id uuid NOT NULL,
    branch_id uuid NOT NULL,
    revision bigint NOT NULL DEFAULT 0 CHECK (revision >= 0),
    last_count_id uuid,
    PRIMARY KEY (business_id, branch_id),
    FOREIGN KEY (business_id, branch_id) REFERENCES branches(business_id, id),
    FOREIGN KEY (business_id, branch_id, last_count_id) REFERENCES cash_reserve_counts(business_id, branch_id, id)
);

ALTER TABLE cash_reserve_counts ENABLE ROW LEVEL SECURITY;
ALTER TABLE cash_reserves ENABLE ROW LEVEL SECURITY;
CREATE POLICY cash_reserve_counts_read ON cash_reserve_counts FOR SELECT TO pos_runtime
    USING (pos.has_business_permission(business_id, 'accounting.read'));
CREATE POLICY cash_reserves_read ON cash_reserves FOR SELECT TO pos_runtime
    USING (pos.has_business_permission(business_id, 'accounting.read'));
GRANT SELECT ON cash_reserve_counts, cash_reserves TO pos_runtime;

ALTER TABLE cash_register_transfers ADD COLUMN reserve_opening_count_id uuid,
    ADD FOREIGN KEY (business_id, reserve_opening_count_id) REFERENCES cash_reserve_counts(business_id, id);
CREATE INDEX cash_reserve_movement_idx ON cash_register_transfers (business_id, reserve_opening_count_id, created_at DESC, id DESC)
    WHERE reserve_opening_count_id IS NOT NULL;

CREATE FUNCTION pos.link_cash_reserve_transfer() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pos, pg_temp AS $$
BEGIN
    -- The reserve row serializes branch transfers and counts, including activity before the first count.
    INSERT INTO cash_reserves AS reserve (business_id, branch_id, revision)
    SELECT NEW.business_id, shift.branch_id, 1 FROM cash_register_shifts shift
    WHERE (shift.business_id, shift.id) = (NEW.business_id, NEW.shift_id)
    ON CONFLICT (business_id, branch_id) DO UPDATE SET revision = reserve.revision + 1
    RETURNING last_count_id INTO STRICT NEW.reserve_opening_count_id;
    NEW.created_at := clock_timestamp();
    RETURN NEW;
END;
$$;
CREATE TRIGGER cash_register_transfer_reserve BEFORE INSERT ON cash_register_transfers
FOR EACH ROW EXECUTE FUNCTION pos.link_cash_reserve_transfer();

CREATE FUNCTION pos.cash_reserve_totals(scope_id uuid, opening_count uuid)
RETURNS TABLE (received_minor numeric, issued_minor numeric)
LANGUAGE sql STABLE SET search_path = pg_catalog, pos, pg_temp AS $$
    SELECT COALESCE(sum(amount_minor) FILTER (WHERE direction = 'out'), 0),
        COALESCE(sum(amount_minor) FILTER (WHERE direction = 'in'), 0)
    FROM cash_register_transfers
    WHERE (business_id, reserve_opening_count_id) = (scope_id, opening_count)
      AND pos.has_business_permission(scope_id, 'accounting.read')
$$;

CREATE FUNCTION pos.record_cash_reserve_count(scope_id uuid, selected_branch uuid, expected_revision numeric,
    counted bigint, memo text, command uuid) RETURNS pos.cash_reserve_counts
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pos, pg_temp AS $$
DECLARE
    actor uuid := context_user_id();
    reserve cash_reserves%ROWTYPE;
    previous cash_reserve_counts%ROWTYPE;
    saved cash_reserve_counts%ROWTYPE;
    received numeric;
    issued numeric;
    note text := nullif(btrim(memo), '');
BEGIN
    IF pos.has_business_permission(scope_id, 'accounting.read') IS DISTINCT FROM true OR
       pos.has_business_permission(scope_id, 'accounting.write') IS DISTINCT FROM true THEN
        RAISE EXCEPTION 'Accounting read and write permissions required' USING ERRCODE = '42501';
    END IF;
    IF command IS NULL OR expected_revision IS NULL OR counted IS NULL OR counted NOT BETWEEN 0 AND 99999999999999
        OR length(note) > 250 THEN
        RAISE EXCEPTION 'Invalid reserve count' USING ERRCODE = '22023';
    END IF;

    INSERT INTO cash_reserves (business_id, branch_id) VALUES (scope_id, selected_branch)
    ON CONFLICT (business_id, branch_id) DO NOTHING;
    SELECT * INTO STRICT reserve FROM cash_reserves
    WHERE (business_id, branch_id) = (scope_id, selected_branch) FOR UPDATE;

    SELECT * INTO saved FROM cash_reserve_counts
    WHERE (business_id, branch_id, command_id) = (scope_id, selected_branch, command);
    IF FOUND THEN
        IF (saved.snapshot_revision::numeric, saved.counted_minor, saved.reason, saved.created_by)
            IS DISTINCT FROM (expected_revision, counted, note, actor) THEN
            RAISE EXCEPTION 'Reserve count command already used' USING ERRCODE = 'P0463';
        END IF;
        RETURN saved;
    END IF;
    IF reserve.revision <> expected_revision THEN
        RAISE EXCEPTION 'Reserve activity changed since review' USING ERRCODE = 'P0461';
    END IF;

    IF reserve.last_count_id IS NOT NULL THEN
        SELECT * INTO STRICT previous FROM cash_reserve_counts
        WHERE (business_id, branch_id, id) = (scope_id, selected_branch, reserve.last_count_id);
        SELECT totals.received_minor, totals.issued_minor INTO received, issued
        FROM cash_reserve_totals(scope_id, previous.id) totals;
        IF counted <> previous.counted_minor + received - issued AND note IS NULL THEN
            RAISE EXCEPTION 'Explain the reserve count difference' USING ERRCODE = 'P0462';
        END IF;
    END IF;

    INSERT INTO cash_reserve_counts (business_id, branch_id, count_number, command_id, snapshot_revision,
        previous_count_id, opening_minor, received_minor, issued_minor, counted_minor, reason, created_by)
    VALUES (scope_id, selected_branch, COALESCE(previous.count_number, 0) + 1, command, reserve.revision,
        previous.id, previous.counted_minor, received, issued, counted, note, actor)
    RETURNING * INTO saved;
    UPDATE cash_reserves SET revision = revision + 1, last_count_id = saved.id
    WHERE (business_id, branch_id) = (scope_id, selected_branch);
    INSERT INTO audit_logs (business_id, actor_id, action, entity_type, entity_id, details)
    VALUES (scope_id, actor, 'record_count', 'cash_reserve_count', saved.id,
        jsonb_build_object('branchId', selected_branch, 'previousCountId', previous.id));
    RETURN saved;
END;
$$;

REVOKE ALL ON FUNCTION pos.link_cash_reserve_transfer(), pos.cash_reserve_totals(uuid, uuid),
    pos.record_cash_reserve_count(uuid, uuid, numeric, bigint, text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION pos.cash_reserve_totals(uuid, uuid),
    pos.record_cash_reserve_count(uuid, uuid, numeric, bigint, text, uuid) TO pos_runtime;
