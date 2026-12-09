CREATE OR REPLACE FUNCTION pos.require_checkout_access(target uuid, requires_offline boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pos, pg_temp AS $$
BEGIN
    IF NOT COALESCE(has_business_permission(target, 'sales.write'), false) THEN
        RAISE EXCEPTION 'Sales permission required' USING ERRCODE = '42501';
    END IF;
    PERFORM lock_checkout_subscription(target, requires_offline);
END;
$$;

CREATE OR REPLACE FUNCTION pos.enforce_checkout_subscription() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pos, pg_temp AS $$
DECLARE subscription_end timestamptz;
BEGIN
    PERFORM lock_checkout_subscription(NEW.business_id, TG_TABLE_NAME = 'offline_leases');
    IF TG_TABLE_NAME = 'offline_leases' THEN
        SELECT ((valid_through + 1)::timestamp AT TIME ZONE 'UTC')
        INTO subscription_end FROM business_subscriptions WHERE business_id = NEW.business_id;
        IF subscription_end IS NOT NULL THEN
            NEW.expires_at := least(NEW.expires_at, subscription_end);
        END IF;
    END IF;
    RETURN NEW;
END;
$$;
