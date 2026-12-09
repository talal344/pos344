CREATE OR REPLACE FUNCTION pos.open_warranty_claim(target uuid, sale_key uuid, product_sku text, serial_code text, command uuid, problem text)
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
           IS DISTINCT FROM (sale_key, btrim($3), lower(btrim(serial_code)), btrim(problem), actor) THEN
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
    WHERE (w.business_id, m.sale_id, i.product_sku, lower(t.code)) = (target, sale_key, btrim($3), lower(btrim(serial_code)))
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
