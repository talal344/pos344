SET LOCAL search_path = pg_catalog, pos, pg_temp;

CREATE TABLE pos.offline_devices (
    id uuid NOT NULL,
    business_id uuid NOT NULL REFERENCES businesses(id),
    user_id uuid NOT NULL REFERENCES users(id),
    label text NOT NULL CHECK (length(btrim(label)) BETWEEN 1 AND 60),
    public_key text NOT NULL CHECK (length(public_key) BETWEEN 100 AND 160),
    registered_at timestamptz NOT NULL DEFAULT now(),
    approved_at timestamptz,
    revoked_at timestamptz,
    PRIMARY KEY (business_id, id)
);

CREATE TABLE pos.offline_leases (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id uuid NOT NULL,
    device_id uuid NOT NULL,
    branch_id uuid NOT NULL,
    warehouse_id uuid NOT NULL,
    issued_at timestamptz NOT NULL DEFAULT statement_timestamp(),
    expires_at timestamptz NOT NULL DEFAULT (statement_timestamp() + interval '8 hours'),
    FOREIGN KEY (business_id, device_id) REFERENCES offline_devices(business_id, id),
    FOREIGN KEY (business_id, branch_id, warehouse_id) REFERENCES warehouses(business_id, branch_id, id)
);
CREATE INDEX offline_leases_device_idx ON offline_leases (business_id, device_id);

CREATE TABLE pos.sale_sync_conflicts (
    business_id uuid NOT NULL REFERENCES businesses(id),
    client_id uuid NOT NULL,
    user_id uuid NOT NULL REFERENCES users(id),
    reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 500),
    amount_minor bigint NOT NULL CHECK (amount_minor > 0),
    created_at timestamptz NOT NULL DEFAULT now(),
    resolution text CHECK (length(btrim(resolution)) BETWEEN 1 AND 500),
    resolved_at timestamptz,
    resolved_by uuid REFERENCES users(id),
    PRIMARY KEY (business_id, client_id),
    CHECK (num_nonnulls(resolution, resolved_at, resolved_by) IN (0, 3))
);
CREATE INDEX sale_sync_conflicts_review_idx ON sale_sync_conflicts (business_id, created_at DESC);

ALTER TABLE offline_devices ENABLE ROW LEVEL SECURITY;
ALTER TABLE offline_leases ENABLE ROW LEVEL SECURITY;
ALTER TABLE sale_sync_conflicts ENABLE ROW LEVEL SECURITY;
CREATE POLICY offline_devices_read ON offline_devices FOR SELECT TO pos_runtime USING (
    pos.has_business_permission(business_id, 'settings.manage')
    OR (user_id = pos.context_user_id() AND pos.has_business_permission(business_id, 'sales.write'))
);
CREATE POLICY sale_sync_conflicts_read ON sale_sync_conflicts FOR SELECT TO pos_runtime USING (
    pos.has_business_permission(business_id, 'settings.manage')
    OR (user_id = pos.context_user_id() AND pos.has_business_permission(business_id, 'sales.write'))
);
GRANT SELECT (id, business_id, user_id, label, registered_at, approved_at, revoked_at) ON offline_devices TO pos_runtime;
GRANT SELECT ON sale_sync_conflicts TO pos_runtime;

CREATE FUNCTION pos.register_offline_device(scope_id uuid, device uuid, name text, public_key_der text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pos, pg_temp AS $$
BEGIN
    IF NOT COALESCE(has_business_permission(scope_id, 'sales.write'), false) THEN
        RAISE EXCEPTION 'Checkout permission required' USING ERRCODE = '42501';
    END IF;
    INSERT INTO offline_devices (business_id, id, user_id, label, public_key, approved_at)
    VALUES (scope_id, device, context_user_id(), btrim(name), public_key_der,
        CASE WHEN has_business_permission(scope_id, 'settings.manage') THEN now() END)
    ON CONFLICT (business_id, id) DO NOTHING;
    IF NOT EXISTS (SELECT 1 FROM offline_devices WHERE (business_id, id, user_id, public_key) = (scope_id, device, context_user_id(), public_key_der)) THEN
        RAISE EXCEPTION 'Device identity changed' USING ERRCODE = 'P0451';
    END IF;
END;
$$;

CREATE FUNCTION pos.set_offline_device_status(scope_id uuid, device uuid, approve boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pos, pg_temp AS $$
BEGIN
    IF NOT COALESCE(has_business_permission(scope_id, 'settings.manage'), false) THEN
        RAISE EXCEPTION 'Device management permission required' USING ERRCODE = '42501';
    END IF;
    IF approve THEN
        UPDATE offline_devices SET approved_at = COALESCE(approved_at, now())
        WHERE (business_id, id) = (scope_id, device) AND revoked_at IS NULL;
    ELSE
        UPDATE offline_devices SET revoked_at = COALESCE(revoked_at, now()) WHERE (business_id, id) = (scope_id, device);
    END IF;
    IF NOT FOUND THEN RAISE EXCEPTION 'Device not found or revoked' USING ERRCODE = 'P0452'; END IF;
END;
$$;

CREATE FUNCTION pos.issue_offline_lease(scope_id uuid, device uuid, warehouse uuid) RETURNS pos.offline_leases
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pos, pg_temp AS $$
DECLARE result offline_leases%ROWTYPE;
BEGIN
    IF NOT COALESCE(has_business_permission(scope_id, 'sales.write'), false)
        OR NOT COALESCE(has_business_permission(scope_id, 'products.read'), false) THEN
        RAISE EXCEPTION 'Checkout and catalog permissions required' USING ERRCODE = '42501';
    END IF;
    PERFORM 1 FROM offline_devices WHERE (business_id, id, user_id) = (scope_id, device, context_user_id())
      AND approved_at IS NOT NULL AND revoked_at IS NULL FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Device approval required' USING ERRCODE = 'P0453'; END IF;
    INSERT INTO offline_leases (business_id, device_id, branch_id, warehouse_id, expires_at)
    SELECT scope_id, device, w.branch_id, w.id,
        LEAST(statement_timestamp() + interval '8 hours', ((statement_timestamp() AT TIME ZONE b.time_zone)::date + 1)::timestamp AT TIME ZONE b.time_zone)
    FROM warehouses w JOIN businesses b ON b.id = w.business_id WHERE (w.business_id, w.id) = (scope_id, warehouse)
    RETURNING * INTO result;
    IF NOT FOUND THEN RAISE EXCEPTION 'Warehouse not found' USING ERRCODE = 'P0452'; END IF;
    RETURN result;
END;
$$;

CREATE FUNCTION pos.offline_lease_device_key(scope_id uuid, lease uuid, warehouse uuid, signed_at timestamptz) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pos, pg_temp AS $$
DECLARE key text;
BEGIN
    IF NOT COALESCE(has_business_permission(scope_id, 'sales.write'), false) THEN
        RAISE EXCEPTION 'Checkout permission required' USING ERRCODE = '42501';
    END IF;
    SELECT d.public_key INTO key FROM offline_leases l
    JOIN offline_devices d ON (d.business_id, d.id) = (l.business_id, l.device_id)
    WHERE (l.business_id, l.id, l.warehouse_id) = (scope_id, lease, warehouse)
      AND d.user_id = context_user_id() AND d.approved_at IS NOT NULL AND d.revoked_at IS NULL
      AND signed_at BETWEEN l.issued_at AND l.expires_at AND signed_at <= statement_timestamp() + interval '5 minutes'
      AND statement_timestamp() < l.expires_at FOR SHARE OF d;
    RETURN key;
END;
$$;

CREATE FUNCTION pos.report_sale_sync_conflict(scope_id uuid, command uuid, message text, total bigint) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pos, pg_temp AS $$
BEGIN
    IF NOT COALESCE(has_business_permission(scope_id, 'sales.write'), false) THEN
        RAISE EXCEPTION 'Checkout permission required' USING ERRCODE = '42501';
    END IF;
    IF EXISTS (SELECT 1 FROM sales WHERE (business_id, client_id) = (scope_id, command)) THEN RETURN; END IF;
    INSERT INTO sale_sync_conflicts (business_id, client_id, user_id, reason, amount_minor)
    VALUES (scope_id, command, context_user_id(), btrim(message), total)
    ON CONFLICT (business_id, client_id) DO NOTHING;
END;
$$;

CREATE FUNCTION pos.resolve_sale_sync_conflict(scope_id uuid, command uuid, note text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pos, pg_temp AS $$
BEGIN
    IF NOT COALESCE(has_business_permission(scope_id, 'settings.manage'), false) THEN
        RAISE EXCEPTION 'Conflict resolution permission required' USING ERRCODE = '42501';
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('pos:' || scope_id || ':sale:' || command, 0));
    IF EXISTS (SELECT 1 FROM sales WHERE (business_id, client_id) = (scope_id, command)) THEN
        RAISE EXCEPTION 'Sale already posted' USING ERRCODE = 'P0454';
    END IF;
    UPDATE sale_sync_conflicts SET resolution = btrim(note), resolved_at = now(), resolved_by = context_user_id()
    WHERE (business_id, client_id) = (scope_id, command) AND resolved_at IS NULL;
    IF NOT FOUND AND NOT EXISTS (SELECT 1 FROM sale_sync_conflicts
        WHERE (business_id, client_id, resolution) = (scope_id, command, btrim(note))) THEN
        RAISE EXCEPTION 'Conflict is missing or was already resolved' USING ERRCODE = 'P0452';
    END IF;
END;
$$;

CREATE FUNCTION pos.reject_resolved_sale() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pos, pg_temp AS $$
BEGIN
    IF EXISTS (SELECT 1 FROM sale_sync_conflicts WHERE (business_id, client_id) = (NEW.business_id, NEW.client_id) AND resolved_at IS NOT NULL) THEN
        RAISE EXCEPTION 'Sale conflict already resolved' USING ERRCODE = 'P0454';
    END IF;
    RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION reject_resolved_sale() FROM PUBLIC;
CREATE TRIGGER sale_conflict_resolved BEFORE INSERT ON sales FOR EACH ROW EXECUTE FUNCTION reject_resolved_sale();

REVOKE ALL ON FUNCTION register_offline_device(uuid, uuid, text, text), set_offline_device_status(uuid, uuid, boolean),
    issue_offline_lease(uuid, uuid, uuid), offline_lease_device_key(uuid, uuid, uuid, timestamptz),
    report_sale_sync_conflict(uuid, uuid, text, bigint), resolve_sale_sync_conflict(uuid, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION register_offline_device(uuid, uuid, text, text), set_offline_device_status(uuid, uuid, boolean),
    issue_offline_lease(uuid, uuid, uuid), offline_lease_device_key(uuid, uuid, uuid, timestamptz),
    report_sale_sync_conflict(uuid, uuid, text, bigint), resolve_sale_sync_conflict(uuid, uuid, text) TO pos_runtime;
