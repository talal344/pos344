CREATE TABLE pos.support_cases (
    id uuid PRIMARY KEY,
    business_id uuid NOT NULL REFERENCES pos.businesses(id),
    subject text NOT NULL CHECK (char_length(btrim(subject)) BETWEEN 3 AND 120),
    status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved')),
    version integer NOT NULL DEFAULT 1 CHECK (version > 0),
    updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX support_cases_by_business ON pos.support_cases (business_id, updated_at DESC, id);
CREATE INDEX support_cases_by_status ON pos.support_cases (status, updated_at DESC, id);
CREATE TABLE pos.support_case_events (
    case_id uuid NOT NULL REFERENCES pos.support_cases(id),
    version integer NOT NULL CHECK (version > 0),
    request_id uuid NOT NULL,
    actor_id uuid NOT NULL,
    author text NOT NULL CHECK (author IN ('business', 'platform')),
    action text NOT NULL CHECK (action IN ('message', 'resolve', 'reopen')),
    message text NOT NULL CHECK (char_length(btrim(message)) BETWEEN 1 AND 2000),
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (case_id, version),
    UNIQUE (case_id, request_id)
);

ALTER TABLE pos.support_cases ENABLE ROW LEVEL SECURITY;
ALTER TABLE pos.support_case_events ENABLE ROW LEVEL SECURITY;

CREATE FUNCTION pos.support_actor() RETURNS text
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, pos, pg_temp AS $$
BEGIN
    IF context_business_id() IS NULL THEN
        PERFORM require_platform_administrator();
        RETURN 'platform';
    END IF;
    IF NOT has_business_permission(context_business_id(), 'settings.manage') THEN
        RAISE EXCEPTION 'Business settings permission required' USING ERRCODE = '42501';
    END IF;
    RETURN 'business';
END;
$$;

CREATE FUNCTION pos.list_support_cases(filter_status text, start_at integer) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pos, pg_temp AS $$
DECLARE author_role text := support_actor();
BEGIN
    RETURN (SELECT coalesce(jsonb_agg(to_jsonb(item) ORDER BY item."updatedAt" DESC, item.id), '[]'::jsonb)
        FROM (SELECT c.id, b.name AS "businessName", c.subject, c.status, c.version, c.updated_at AS "updatedAt"
            FROM support_cases c JOIN businesses b ON b.id = c.business_id
            WHERE (author_role = 'platform' OR c.business_id = context_business_id())
              AND (filter_status = 'all' OR c.status = filter_status)
            ORDER BY c.updated_at DESC, c.id LIMIT 21 OFFSET greatest(start_at, 0)) item);
END;
$$;

CREATE FUNCTION pos.read_support_case(target uuid, before_version integer) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pos, pg_temp AS $$
DECLARE author_role text := support_actor();
BEGIN
    RETURN (SELECT jsonb_build_object('id', c.id, 'businessName', b.name, 'subject', c.subject,
        'status', c.status, 'version', c.version, 'updatedAt', c.updated_at, 'events',
        (SELECT coalesce(jsonb_agg(to_jsonb(event) ORDER BY event.version DESC), '[]'::jsonb)
            FROM (SELECT e.version, e.author, e.action, e.message, e.created_at AS "createdAt"
                FROM support_case_events e WHERE e.case_id = c.id
                    AND (before_version IS NULL OR e.version < before_version)
                ORDER BY e.version DESC LIMIT 51) event))
        FROM support_cases c JOIN businesses b ON b.id = c.business_id
        WHERE c.id = target AND (author_role = 'platform' OR c.business_id = context_business_id()));
END;
$$;

CREATE FUNCTION pos.open_support_case(target uuid, title text, body text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pos, pg_temp AS $$
DECLARE
    prior support_cases%ROWTYPE;
BEGIN
    IF support_actor() <> 'business' THEN
        RAISE EXCEPTION 'Business context required' USING ERRCODE = '42501';
    END IF;
    INSERT INTO support_cases (id, business_id, subject) VALUES (target, context_business_id(), btrim(title))
    ON CONFLICT (id) DO NOTHING RETURNING * INTO prior;
    IF FOUND THEN
        INSERT INTO support_case_events (case_id, version, request_id, actor_id, author, action, message)
        VALUES (target, 1, target, context_user_id(), 'business', 'message', btrim(body));
        RETURN target;
    END IF;
    IF EXISTS (SELECT 1 FROM support_cases c JOIN support_case_events e ON e.case_id = c.id AND e.version = 1
        WHERE c.id = target AND c.business_id = context_business_id() AND e.actor_id = context_user_id()
            AND c.subject = btrim(title) AND e.message = btrim(body)) THEN
        RETURN target;
    END IF;
    RETURN NULL;
END;
$$;

CREATE FUNCTION pos.update_support_case(target uuid, command uuid, expected_version integer, change text, body text)
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pos, pg_temp AS $$
DECLARE
    author_role text := support_actor();
    prior support_cases%ROWTYPE;
    existing support_case_events%ROWTYPE;
BEGIN
    SELECT c.* INTO prior FROM support_cases c WHERE c.id = target
        AND (author_role = 'platform' OR c.business_id = context_business_id()) FOR UPDATE;
    IF NOT FOUND THEN RETURN 'missing'; END IF;
    SELECT e.* INTO existing FROM support_case_events e WHERE e.case_id = target AND e.request_id = command;
    IF FOUND THEN
        IF (existing.actor_id, existing.author, existing.version, existing.action, existing.message)
            IS NOT DISTINCT FROM (context_user_id(), author_role, expected_version + 1, change, btrim(body)) THEN
            RETURN 'saved';
        END IF;
        RETURN 'changed';
    END IF;
    IF prior.version IS DISTINCT FROM expected_version OR change IS NULL OR
        (prior.status = 'open' AND change NOT IN ('message', 'resolve')) OR
        (prior.status = 'resolved' AND change <> 'reopen') THEN
        RETURN 'changed';
    END IF;
    UPDATE support_cases SET version = prior.version + 1, updated_at = now(), status =
        CASE WHEN change = 'resolve' THEN 'resolved' ELSE 'open' END WHERE id = target;
    INSERT INTO support_case_events (case_id, version, request_id, actor_id, author, action, message)
        VALUES (target, prior.version + 1, command, context_user_id(), author_role, change, btrim(body));
    RETURN 'saved';
END;
$$;

REVOKE ALL ON FUNCTION pos.support_actor(), pos.list_support_cases(text, integer), pos.read_support_case(uuid, integer),
    pos.open_support_case(uuid, text, text), pos.update_support_case(uuid, uuid, integer, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION pos.list_support_cases(text, integer), pos.read_support_case(uuid, integer),
    pos.open_support_case(uuid, text, text), pos.update_support_case(uuid, uuid, integer, text, text) TO pos_runtime;
