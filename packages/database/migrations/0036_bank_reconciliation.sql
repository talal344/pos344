CREATE TABLE pos.bank_reconciliations (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id uuid NOT NULL REFERENCES pos.businesses(id),
    command_id uuid NOT NULL,
    previous_id uuid,
    reviewed_revision bigint NOT NULL,
    from_date date NOT NULL,
    through_date date NOT NULL,
    coverage_start date NOT NULL,
    opening_minor bigint NOT NULL,
    ending_minor bigint NOT NULL,
    created_by uuid NOT NULL REFERENCES pos.users(id),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    UNIQUE (business_id, id),
    UNIQUE (business_id, command_id),
    FOREIGN KEY (business_id, previous_id) REFERENCES pos.bank_reconciliations(business_id, id),
    CHECK (coverage_start <= from_date AND from_date <= through_date)
);

CREATE INDEX bank_reconciliations_history_idx ON pos.bank_reconciliations (business_id, created_at DESC, id DESC);

CREATE TABLE pos.bank_reconciliation_matches (
    business_id uuid NOT NULL,
    reconciliation_id uuid NOT NULL,
    journal_id uuid NOT NULL,
    movement_minor numeric NOT NULL CHECK (movement_minor <> 0),
    PRIMARY KEY (business_id, reconciliation_id, journal_id),
    FOREIGN KEY (business_id, reconciliation_id) REFERENCES pos.bank_reconciliations(business_id, id),
    FOREIGN KEY (business_id, journal_id) REFERENCES pos.journal_entries(business_id, id)
);

CREATE INDEX bank_reconciliation_journal_idx ON pos.bank_reconciliation_matches (business_id, journal_id, reconciliation_id);

CREATE TABLE pos.bank_reconciliation_reopens (
    business_id uuid NOT NULL,
    reconciliation_id uuid NOT NULL,
    command_id uuid NOT NULL,
    reason text NOT NULL CHECK (length(reason) BETWEEN 1 AND 250),
    created_by uuid NOT NULL REFERENCES pos.users(id),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (business_id, reconciliation_id),
    UNIQUE (business_id, command_id),
    FOREIGN KEY (business_id, reconciliation_id) REFERENCES pos.bank_reconciliations(business_id, id)
);

CREATE TABLE pos.bank_reconciliation_state (
    business_id uuid PRIMARY KEY REFERENCES pos.businesses(id),
    current_id uuid,
    revision bigint NOT NULL DEFAULT 0,
    FOREIGN KEY (business_id, current_id) REFERENCES pos.bank_reconciliations(business_id, id)
);

ALTER TABLE pos.bank_reconciliations ENABLE ROW LEVEL SECURITY;
ALTER TABLE pos.bank_reconciliation_matches ENABLE ROW LEVEL SECURITY;
ALTER TABLE pos.bank_reconciliation_reopens ENABLE ROW LEVEL SECURITY;
ALTER TABLE pos.bank_reconciliation_state ENABLE ROW LEVEL SECURITY;

CREATE POLICY bank_reconciliations_read ON pos.bank_reconciliations FOR SELECT TO pos_runtime
    USING (pos.has_business_permission(business_id, 'accounting.read'));
CREATE POLICY bank_reconciliation_matches_read ON pos.bank_reconciliation_matches FOR SELECT TO pos_runtime
    USING (pos.has_business_permission(business_id, 'accounting.read'));
CREATE POLICY bank_reconciliation_reopens_read ON pos.bank_reconciliation_reopens FOR SELECT TO pos_runtime
    USING (pos.has_business_permission(business_id, 'accounting.read'));
CREATE POLICY bank_reconciliation_state_read ON pos.bank_reconciliation_state FOR SELECT TO pos_runtime
    USING (pos.has_business_permission(business_id, 'accounting.read'));
GRANT SELECT ON pos.bank_reconciliations, pos.bank_reconciliation_matches, pos.bank_reconciliation_reopens,
    pos.bank_reconciliation_state TO pos_runtime;

CREATE FUNCTION pos.unmatched_bank_movements(scope_id uuid, start_day date, end_day date, targets uuid[])
RETURNS TABLE (id uuid, description text, day date, movement_minor numeric)
LANGUAGE sql STABLE SET search_path = pg_catalog, pos, pg_temp AS $$
    SELECT e.id, e.description, (e.created_at AT TIME ZONE b.time_zone)::date,
        sum(l.debit_minor) - sum(l.credit_minor)
    FROM businesses b
    JOIN chart_of_accounts a ON a.business_id = b.id AND a.code = '1020'
    JOIN journal_entries e ON e.business_id = b.id
    JOIN journal_entry_lines l ON (l.business_id, l.journal_entry_id, l.account_id) = (b.id, e.id, a.id)
    WHERE b.id = scope_id
      AND e.created_at >= start_day::timestamp AT TIME ZONE b.time_zone
      AND e.created_at < (end_day + 1)::timestamp AT TIME ZONE b.time_zone
      AND (targets IS NULL OR e.id = ANY(targets))
      AND NOT EXISTS (
        SELECT 1 FROM bank_reconciliation_matches m
        WHERE (m.business_id, m.journal_id) = (b.id, e.id)
          AND NOT EXISTS (
            SELECT 1 FROM bank_reconciliation_reopens r
            WHERE (r.business_id, r.reconciliation_id) = (m.business_id, m.reconciliation_id)
          )
      )
    GROUP BY e.id, b.time_zone
    HAVING sum(l.debit_minor) <> sum(l.credit_minor)
$$;

CREATE FUNCTION pos.list_bank_movements(scope_id uuid, start_day date, end_day date, page_size integer, rows_to_skip integer)
RETURNS TABLE (id uuid, description text, day text, movement_minor text, total integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pos, pg_temp AS $$
BEGIN
    PERFORM pos.require_ledger_read(scope_id);
    IF start_day IS NULL OR end_day IS NULL OR NOT isfinite(start_day) OR NOT isfinite(end_day)
        OR start_day < DATE '0001-01-01' OR end_day > DATE '9999-12-31' OR end_day < start_day
        OR page_size IS NULL OR page_size NOT BETWEEN 1 AND 100
        OR rows_to_skip IS NULL OR rows_to_skip NOT BETWEEN 0 AND 9999900 THEN
        RAISE EXCEPTION 'Invalid bank movement filters' USING ERRCODE = '22023';
    END IF;
    RETURN QUERY WITH eligible AS (
        SELECT * FROM unmatched_bank_movements(scope_id, start_day, end_day, NULL)
    ), selected AS (
        SELECT * FROM eligible e ORDER BY e.day, e.id LIMIT page_size OFFSET rows_to_skip
    )
    SELECT s.id, s.description, to_char(s.day, 'YYYY-MM-DD'), s.movement_minor::text, totals.count
    FROM (SELECT count(*)::integer AS count FROM eligible) totals
    LEFT JOIN selected s ON true ORDER BY s.day, s.id;
END;
$$;

CREATE FUNCTION pos.lock_bank_reconciliation(scope_id uuid) RETURNS pos.bank_reconciliation_state
LANGUAGE plpgsql SET search_path = pg_catalog, pos, pg_temp AS $$
DECLARE state bank_reconciliation_state%ROWTYPE;
BEGIN
    PERFORM pos.require_ledger_read(scope_id);
    IF pos.has_business_permission(scope_id, 'accounting.write') IS DISTINCT FROM true THEN
        RAISE EXCEPTION 'Accounting write permission required' USING ERRCODE = '42501';
    END IF;
    INSERT INTO bank_reconciliation_state (business_id) VALUES (scope_id) ON CONFLICT DO NOTHING;
    SELECT * INTO STRICT state FROM bank_reconciliation_state WHERE business_id = scope_id FOR UPDATE;
    RETURN state;
END;
$$;

CREATE FUNCTION pos.close_bank_reconciliation(scope_id uuid, command uuid, expected_revision bigint,
    initial_from date, initial_opening bigint, end_day date, ending bigint, targets uuid[]) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pos, pg_temp AS $$
DECLARE
    actor uuid := context_user_id();
    state bank_reconciliation_state%ROWTYPE;
    previous bank_reconciliations%ROWTYPE;
    saved bank_reconciliations%ROWTYPE;
    sorted_ids uuid[];
    start_day date;
    coverage date;
    opening bigint;
    selected jsonb;
    movement numeric;
BEGIN
    state := lock_bank_reconciliation(scope_id);
    SELECT coalesce(array_agg(DISTINCT target ORDER BY target), '{}'::uuid[]) INTO sorted_ids FROM unnest(targets) target;
    IF command IS NULL OR expected_revision IS NULL OR expected_revision < 0 OR end_day IS NULL
        OR end_day NOT BETWEEN DATE '0001-01-01' AND DATE '9999-12-31'
        OR ending IS NULL OR ending NOT BETWEEN -99999999999999 AND 99999999999999
        OR (initial_from IS NULL) <> (initial_opening IS NULL)
        OR initial_from < DATE '0001-01-01' OR initial_from > end_day
        OR initial_opening NOT BETWEEN -99999999999999 AND 99999999999999
        OR targets IS NULL OR cardinality(targets) > 2000
        OR cardinality(sorted_ids) <> cardinality(targets) OR array_position(sorted_ids, NULL) IS NOT NULL THEN
        RAISE EXCEPTION 'Invalid bank reconciliation' USING ERRCODE = '22023';
    END IF;

    SELECT * INTO saved FROM bank_reconciliations WHERE (business_id, command_id) = (scope_id, command);
    IF FOUND THEN
        IF (saved.created_by, saved.reviewed_revision, saved.through_date, saved.ending_minor)
            IS DISTINCT FROM (actor, expected_revision, end_day, ending)
            OR (CASE WHEN saved.previous_id IS NULL THEN saved.from_date END,
                CASE WHEN saved.previous_id IS NULL THEN saved.opening_minor END)
            IS DISTINCT FROM (initial_from, initial_opening)
            OR sorted_ids IS DISTINCT FROM ARRAY(SELECT journal_id FROM bank_reconciliation_matches
                WHERE (business_id, reconciliation_id) = (scope_id, saved.id) ORDER BY journal_id) THEN
            RAISE EXCEPTION 'Bank reconciliation command already used' USING ERRCODE = 'P0482';
        END IF;
        RETURN saved.id;
    END IF;
    IF state.revision <> expected_revision THEN
        RAISE EXCEPTION 'Bank reconciliation changed since review' USING ERRCODE = 'P0481';
    END IF;

    IF state.current_id IS NULL THEN
        start_day := initial_from;
        coverage := initial_from;
        opening := initial_opening;
    ELSE
        SELECT * INTO STRICT previous FROM bank_reconciliations WHERE (business_id, id) = (scope_id, state.current_id);
        IF initial_from IS NOT NULL THEN
            RAISE EXCEPTION 'Opening details already set' USING ERRCODE = 'P0483';
        END IF;
        start_day := previous.through_date + 1;
        coverage := previous.coverage_start;
        opening := previous.ending_minor;
    END IF;
    IF start_day IS NULL OR end_day < start_day OR end_day >
        (SELECT (clock_timestamp() AT TIME ZONE time_zone)::date FROM businesses WHERE id = scope_id) THEN
        RAISE EXCEPTION 'Invalid statement dates' USING ERRCODE = 'P0483';
    END IF;

    SELECT coalesce(jsonb_agg(jsonb_build_object('id', m.id, 'movement_minor', m.movement_minor)), '[]'::jsonb),
        coalesce(sum(m.movement_minor), 0) INTO selected, movement
    FROM unmatched_bank_movements(scope_id, coverage, end_day, sorted_ids) m;
    IF jsonb_array_length(selected) <> cardinality(sorted_ids) THEN
        RAISE EXCEPTION 'Selected bank movements are unavailable' USING ERRCODE = 'P0484';
    END IF;
    IF opening + movement <> ending THEN
        RAISE EXCEPTION 'Statement does not balance' USING ERRCODE = 'P0485';
    END IF;

    INSERT INTO bank_reconciliations (business_id, command_id, previous_id, reviewed_revision,
        from_date, through_date, coverage_start, opening_minor, ending_minor, created_by)
    VALUES (scope_id, command, state.current_id, expected_revision, start_day, end_day, coverage, opening, ending, actor)
    RETURNING * INTO saved;
    INSERT INTO bank_reconciliation_matches (business_id, reconciliation_id, journal_id, movement_minor)
    SELECT scope_id, saved.id, m.id, m.movement_minor FROM jsonb_to_recordset(selected) AS m(id uuid, movement_minor numeric);
    UPDATE bank_reconciliation_state SET current_id = saved.id, revision = revision + 1 WHERE business_id = scope_id;
    INSERT INTO audit_logs (business_id, actor_id, action, entity_type, entity_id, details)
    VALUES (scope_id, actor, 'close', 'bank_reconciliation', saved.id, jsonb_build_object('matchedCount', cardinality(sorted_ids)));
    RETURN saved.id;
END;
$$;

CREATE FUNCTION pos.reopen_bank_reconciliation(scope_id uuid, target uuid, command uuid, memo text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pos, pg_temp AS $$
DECLARE
    actor uuid := context_user_id();
    reason_text text := btrim(memo);
    state bank_reconciliation_state%ROWTYPE;
    prior bank_reconciliation_reopens%ROWTYPE;
    previous uuid;
BEGIN
    state := lock_bank_reconciliation(scope_id);
    IF target IS NULL OR command IS NULL OR reason_text IS NULL OR length(reason_text) NOT BETWEEN 1 AND 250 THEN
        RAISE EXCEPTION 'Invalid reconciliation reopen command' USING ERRCODE = '22023';
    END IF;

    SELECT * INTO prior FROM bank_reconciliation_reopens WHERE (business_id, command_id) = (scope_id, command);
    IF FOUND THEN
        IF (prior.reconciliation_id, prior.reason, prior.created_by) IS DISTINCT FROM (target, reason_text, actor) THEN
            RAISE EXCEPTION 'Bank reconciliation command already used' USING ERRCODE = 'P0482';
        END IF;
        RETURN target;
    END IF;
    SELECT previous_id INTO previous FROM bank_reconciliations WHERE (business_id, id) = (scope_id, target);
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Statement not found' USING ERRCODE = 'P0486';
    END IF;
    IF state.current_id IS DISTINCT FROM target THEN
        RAISE EXCEPTION 'Only the current statement can be reopened' USING ERRCODE = 'P0481';
    END IF;

    INSERT INTO bank_reconciliation_reopens (business_id, reconciliation_id, command_id, reason, created_by)
    VALUES (scope_id, target, command, reason_text, actor);
    UPDATE bank_reconciliation_state SET current_id = previous, revision = revision + 1 WHERE business_id = scope_id;
    INSERT INTO audit_logs (business_id, actor_id, action, entity_type, entity_id, details)
    VALUES (scope_id, actor, 'reopen', 'bank_reconciliation', target, jsonb_build_object('reason', reason_text));
    RETURN target;
END;
$$;

REVOKE ALL ON FUNCTION pos.unmatched_bank_movements(uuid, date, date, uuid[]),
    pos.list_bank_movements(uuid, date, date, integer, integer), pos.lock_bank_reconciliation(uuid),
    pos.close_bank_reconciliation(uuid, uuid, bigint, date, bigint, date, bigint, uuid[]),
    pos.reopen_bank_reconciliation(uuid, uuid, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION pos.list_bank_movements(uuid, date, date, integer, integer),
    pos.close_bank_reconciliation(uuid, uuid, bigint, date, bigint, date, bigint, uuid[]),
    pos.reopen_bank_reconciliation(uuid, uuid, uuid, text) TO pos_runtime;
