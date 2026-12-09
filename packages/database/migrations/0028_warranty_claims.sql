CREATE TABLE pos.warranty_claims (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id uuid NOT NULL,
    sale_id uuid NOT NULL,
    movement_id uuid NOT NULL,
    tag_id uuid NOT NULL,
    client_id uuid NOT NULL,
    sku text NOT NULL,
    serial text NOT NULL,
    product_name text NOT NULL,
    reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 500),
    status text NOT NULL DEFAULT 'received' CHECK (status IN ('received', 'in_repair', 'resolved', 'rejected')),
    version integer NOT NULL DEFAULT 1 CHECK (version > 0),
    created_by uuid NOT NULL REFERENCES pos.users(id),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (business_id, id),
    UNIQUE (business_id, client_id),
    FOREIGN KEY (business_id, sale_id) REFERENCES pos.sales(business_id, id),
    FOREIGN KEY (business_id, movement_id, tag_id)
        REFERENCES pos.electronics_warranties(business_id, movement_id, tag_id)
);
CREATE UNIQUE INDEX warranty_open_claim_idx ON pos.warranty_claims (business_id, movement_id, tag_id)
    WHERE status IN ('received', 'in_repair');
CREATE INDEX warranty_claim_history_idx ON pos.warranty_claims (business_id, lower(serial), updated_at DESC, id DESC);

CREATE TABLE pos.warranty_claim_events (
    business_id uuid NOT NULL,
    claim_id uuid NOT NULL,
    version integer NOT NULL CHECK (version > 0),
    status text NOT NULL CHECK (status IN ('received', 'in_repair', 'resolved', 'rejected')),
    note text NOT NULL CHECK (length(btrim(note)) BETWEEN 1 AND 500),
    created_by uuid NOT NULL REFERENCES pos.users(id),
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (business_id, claim_id, version),
    FOREIGN KEY (business_id, claim_id) REFERENCES pos.warranty_claims(business_id, id)
);

ALTER TABLE pos.warranty_claims ENABLE ROW LEVEL SECURITY;
ALTER TABLE pos.warranty_claim_events ENABLE ROW LEVEL SECURITY;
CREATE POLICY warranty_claim_read ON pos.warranty_claims FOR SELECT TO pos_runtime
    USING (pos.is_electronics_business(business_id) AND pos.has_business_permission(business_id, 'sales.read'));
CREATE POLICY warranty_claim_history_read ON pos.warranty_claim_events FOR SELECT TO pos_runtime
    USING (pos.is_electronics_business(business_id) AND pos.has_business_permission(business_id, 'sales.read'));
GRANT SELECT ON pos.warranty_claims, pos.warranty_claim_events TO pos_runtime;

CREATE FUNCTION pos.open_warranty_claim(target uuid, sale_key uuid, product_sku text, serial_code text, command uuid, problem text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pos, pg_temp AS $$
DECLARE
    actor uuid := context_user_id();
    existing warranty_claims%ROWTYPE;
    saved uuid;
BEGIN
    IF has_business_permission(target, 'sales.write') IS NOT TRUE OR is_electronics_business(target) IS NOT TRUE THEN
        RAISE EXCEPTION 'Warranty intake is unavailable' USING ERRCODE = '42501';
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('pos:' || target || ':warranty-command:' || command, 0));
    SELECT * INTO existing FROM warranty_claims WHERE (business_id, client_id) = (target, command);
    IF FOUND THEN
        IF (existing.sale_id, existing.sku, lower(existing.serial), existing.reason, existing.created_by)
           IS DISTINCT FROM (sale_key, btrim(product_sku), lower(btrim(serial_code)), btrim(problem), actor) THEN
            RAISE EXCEPTION 'Warranty intake command already used' USING ERRCODE = 'P0948';
        END IF;
        RETURN existing.id;
    END IF;
    -- Share the return lock so intake and a return of the original serial cannot both precede the eligibility check.
    PERFORM pg_advisory_xact_lock(hashtextextended('pos:' || target || ':sale-return:' || sale_key, 0));
    INSERT INTO warranty_claims (business_id, sale_id, movement_id, tag_id, client_id, sku, serial, product_name, reason, created_by)
    SELECT target, sale_key, w.movement_id, w.tag_id, command, i.product_sku, t.code, i.product_name, btrim(problem), actor
    FROM electronics_warranties w
    JOIN inventory_movements m ON (m.business_id, m.id) = (w.business_id, w.movement_id)
    JOIN stock_tags t ON (t.business_id, t.id) = (w.business_id, w.tag_id)
    JOIN sale_items i ON (i.business_id, i.sale_id, i.product_id) = (m.business_id, m.sale_id, m.product_id)
    JOIN businesses b ON b.id = w.business_id
    WHERE (w.business_id, m.sale_id, i.product_sku, lower(t.code)) = (target, sale_key, btrim(product_sku), lower(btrim(serial_code)))
        AND (statement_timestamp() AT TIME ZONE b.time_zone)::date BETWEEN w.sold_on AND w.covered_through
        AND NOT EXISTS (
            SELECT FROM stock_tag_movements returned
            JOIN inventory_movements rm ON (rm.business_id, rm.id) = (returned.business_id, returned.movement_id)
            JOIN sale_returns r ON (r.business_id, r.id) = (rm.business_id, rm.sale_return_id)
            WHERE (returned.business_id, returned.tag_id, r.sale_id) = (w.business_id, w.tag_id, sale_key)
                AND returned.quantity_delta > 0
        )
    ON CONFLICT (business_id, movement_id, tag_id) WHERE status IN ('received', 'in_repair') DO NOTHING
    RETURNING id INTO saved;
    IF saved IS NULL THEN
        RAISE EXCEPTION 'This serial has no eligible warranty or already has an open claim' USING ERRCODE = 'P0947';
    END IF;
    INSERT INTO warranty_claim_events (business_id, claim_id, version, status, note, created_by)
    VALUES (target, saved, 1, 'received', btrim(problem), actor);
    INSERT INTO audit_logs (business_id, actor_id, action, entity_type, entity_id)
    VALUES (target, actor, 'received', 'warranty_claim', saved);
    RETURN saved;
END
$$;

CREATE FUNCTION pos.update_warranty_claim(target uuid, claim_key uuid, expected_version integer, next_status text, service_note text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pos, pg_temp AS $$
DECLARE
    revision integer;
    actor uuid := context_user_id();
BEGIN
    IF has_business_permission(target, 'sales.write') IS NOT TRUE OR is_electronics_business(target) IS NOT TRUE THEN
        RAISE EXCEPTION 'Warranty claim update is unavailable' USING ERRCODE = '42501';
    END IF;
    UPDATE warranty_claims SET status = next_status, version = version + 1, updated_at = now()
    WHERE (business_id, id, version) = (target, claim_key, expected_version)
        AND ((status = 'received' AND next_status IN ('in_repair', 'resolved', 'rejected'))
            OR (status = 'in_repair' AND next_status IN ('resolved', 'rejected')))
    RETURNING version INTO revision;
    IF revision IS NULL THEN
        RAISE EXCEPTION 'Warranty claim changed' USING ERRCODE = 'P0949';
    END IF;
    INSERT INTO warranty_claim_events (business_id, claim_id, version, status, note, created_by)
    VALUES (target, claim_key, revision, next_status, btrim(service_note), actor);
    INSERT INTO audit_logs (business_id, actor_id, action, entity_type, entity_id)
    VALUES (target, actor, next_status, 'warranty_claim', claim_key);
END
$$;
REVOKE ALL ON FUNCTION pos.open_warranty_claim(uuid, uuid, text, text, uuid, text),
    pos.update_warranty_claim(uuid, uuid, integer, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION pos.open_warranty_claim(uuid, uuid, text, text, uuid, text),
    pos.update_warranty_claim(uuid, uuid, integer, text, text) TO pos_runtime;
