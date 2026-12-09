CREATE TABLE pos.platform_administrators (
    user_id uuid PRIMARY KEY,
    granted_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE pos.business_subscriptions (
    business_id uuid PRIMARY KEY REFERENCES pos.businesses(id),
    plan text NOT NULL DEFAULT 'offline' CHECK (plan IN ('standard', 'offline')),
    status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused')),
    valid_through date,
    version integer NOT NULL DEFAULT 1 CHECK (version > 0)
);

CREATE TABLE pos.subscription_changes (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    business_id uuid NOT NULL REFERENCES pos.business_subscriptions(business_id),
    actor_id uuid NOT NULL,
    previous jsonb NOT NULL,
    current jsonb NOT NULL,
    reason text NOT NULL CHECK (char_length(btrim(reason)) BETWEEN 3 AND 250),
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX subscription_changes_history ON pos.subscription_changes (business_id, id DESC);

ALTER TABLE pos.platform_administrators ENABLE ROW LEVEL SECURITY;
ALTER TABLE pos.business_subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE pos.subscription_changes ENABLE ROW LEVEL SECURITY;

INSERT INTO pos.business_subscriptions (business_id) SELECT id FROM pos.businesses;

CREATE FUNCTION pos.initialize_subscription() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pos, pg_temp AS $$
BEGIN
    INSERT INTO business_subscriptions (business_id) VALUES (NEW.id);
    RETURN NEW;
END;
$$;
CREATE TRIGGER initialize_subscription AFTER INSERT ON pos.businesses
FOR EACH ROW EXECUTE FUNCTION pos.initialize_subscription();

CREATE FUNCTION pos.subscription_state(subscription pos.business_subscriptions) RETURNS text
LANGUAGE sql STABLE SET search_path = pg_catalog, pos, pg_temp AS $$
    SELECT CASE
        WHEN subscription.status = 'paused' THEN 'paused'
        WHEN subscription.valid_through < (statement_timestamp() AT TIME ZONE 'UTC')::date THEN 'expired'
        ELSE 'active'
    END
$$;

CREATE FUNCTION pos.is_platform_administrator() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pos, pg_temp AS $$
    SELECT context_business_id() IS NULL AND EXISTS (
        SELECT 1 FROM platform_administrators WHERE user_id = context_user_id()
    )
$$;

CREATE FUNCTION pos.require_platform_administrator() RETURNS void
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, pos, pg_temp AS $$
BEGIN
    IF NOT is_platform_administrator() THEN
        RAISE EXCEPTION 'Platform administrator required' USING ERRCODE = '42501';
    END IF;
END;
$$;

CREATE FUNCTION pos.platform_subscriptions(search text, start_at integer)
RETURNS TABLE (id uuid, name text, country text, plan text, status text, state text, valid_through text, version integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pos, pg_temp AS $$
BEGIN
    PERFORM require_platform_administrator();
    RETURN QUERY
    SELECT b.id, b.name, b.country::text, s.plan, s.status, subscription_state(s), to_char(s.valid_through, 'YYYY-MM-DD'), s.version
    FROM businesses b JOIN business_subscriptions s ON s.business_id = b.id
    WHERE search = '' OR strpos(lower(b.name), lower(search)) > 0 OR b.id::text = lower(search)
    ORDER BY lower(b.name), b.id LIMIT 21 OFFSET greatest(start_at, 0);
END;
$$;

CREATE FUNCTION pos.platform_subscription_history(target uuid)
RETURNS TABLE (id text, actor_id uuid, previous jsonb, current jsonb, reason text, created_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pos, pg_temp AS $$
BEGIN
    PERFORM require_platform_administrator();
    IF NOT EXISTS (SELECT 1 FROM business_subscriptions s WHERE s.business_id = target) THEN
        RAISE EXCEPTION 'Subscription not found' USING ERRCODE = 'P0804';
    END IF;
    RETURN QUERY
    SELECT c.id::text, c.actor_id, c.previous, c.current, c.reason, c.created_at
    FROM subscription_changes c WHERE c.business_id = target ORDER BY c.id DESC LIMIT 30;
END;
$$;

CREATE FUNCTION pos.change_platform_subscription(target uuid, expected_version integer, next_plan text, next_status text,
    next_valid_through date, change_reason text) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pos, pg_temp AS $$
DECLARE
    prior business_subscriptions%ROWTYPE;
    saved business_subscriptions%ROWTYPE;
BEGIN
    PERFORM require_platform_administrator();
    SELECT * INTO prior FROM business_subscriptions WHERE business_id = target FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Subscription not found' USING ERRCODE = 'P0804';
    END IF;
    IF prior.version IS DISTINCT FROM expected_version THEN
        RAISE EXCEPTION 'Subscription version changed' USING ERRCODE = 'P0809';
    END IF;
    IF (prior.plan, prior.status, prior.valid_through) IS NOT DISTINCT FROM (next_plan, next_status, next_valid_through) THEN
        RETURN prior.version;
    END IF;
    UPDATE business_subscriptions
    SET plan = next_plan, status = next_status, valid_through = next_valid_through, version = version + 1
    WHERE business_id = target RETURNING * INTO saved;
    INSERT INTO subscription_changes (business_id, actor_id, previous, current, reason)
    VALUES (target, context_user_id(),
        jsonb_build_object('plan', prior.plan, 'status', prior.status, 'validThrough', prior.valid_through, 'version', prior.version),
        jsonb_build_object('plan', saved.plan, 'status', saved.status, 'validThrough', saved.valid_through, 'version', saved.version),
        btrim(change_reason));
    RETURN saved.version;
END;
$$;

CREATE FUNCTION pos.business_checkout_access(target uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pos, pg_temp AS $$
    SELECT jsonb_build_object('state', subscription_state(s), 'offline', s.plan = 'offline' AND subscription_state(s) = 'active')
    FROM business_subscriptions s WHERE s.business_id = target AND has_membership(target)
      AND (context_business_id() IS NULL OR context_business_id() = target)
$$;

CREATE FUNCTION pos.lock_checkout_subscription(target uuid, requires_offline boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pos, pg_temp AS $$
DECLARE subscription business_subscriptions%ROWTYPE;
BEGIN
    -- Hold this lock until posting or lease issuance commits. Changes to licensing wait for in-flight work.
    SELECT * INTO subscription FROM business_subscriptions WHERE business_id = target FOR SHARE;
    IF NOT FOUND OR subscription_state(subscription) <> 'active' THEN
        RAISE EXCEPTION 'Checkout access unavailable' USING ERRCODE = 'P0801';
    END IF;
    IF requires_offline AND subscription.plan <> 'offline' THEN
        RAISE EXCEPTION 'Offline checkout entitlement required' USING ERRCODE = 'P0802';
    END IF;
END;
$$;

CREATE FUNCTION pos.require_checkout_access(target uuid, requires_offline boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pos, pg_temp AS $$
BEGIN
    IF NOT has_business_permission(target, 'sales.write') THEN
        RAISE EXCEPTION 'Sales permission required' USING ERRCODE = '42501';
    END IF;
    PERFORM lock_checkout_subscription(target, requires_offline);
END;
$$;

CREATE FUNCTION pos.enforce_checkout_subscription() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pos, pg_temp AS $$
BEGIN
    PERFORM lock_checkout_subscription(NEW.business_id, TG_TABLE_NAME = 'offline_leases');
    RETURN NEW;
END;
$$;
CREATE TRIGGER enforce_checkout_subscription BEFORE INSERT ON pos.sales
FOR EACH ROW EXECUTE FUNCTION pos.enforce_checkout_subscription();
CREATE TRIGGER enforce_offline_subscription BEFORE INSERT ON pos.offline_leases
FOR EACH ROW EXECUTE FUNCTION pos.enforce_checkout_subscription();

REVOKE ALL ON FUNCTION pos.initialize_subscription(), pos.subscription_state(pos.business_subscriptions),
    pos.is_platform_administrator(), pos.require_platform_administrator(), pos.platform_subscriptions(text, integer),
    pos.platform_subscription_history(uuid), pos.change_platform_subscription(uuid, integer, text, text, date, text),
    pos.business_checkout_access(uuid), pos.lock_checkout_subscription(uuid, boolean),
    pos.require_checkout_access(uuid, boolean), pos.enforce_checkout_subscription() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION pos.is_platform_administrator(), pos.platform_subscriptions(text, integer),
    pos.platform_subscription_history(uuid), pos.change_platform_subscription(uuid, integer, text, text, date, text),
    pos.business_checkout_access(uuid), pos.require_checkout_access(uuid, boolean) TO pos_runtime;
