ALTER TABLE pos.products ADD COLUMN warranty_days integer NOT NULL DEFAULT 0
    CHECK (warranty_days BETWEEN 0 AND 3650);

CREATE FUNCTION pos.is_electronics_business(target uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, pos, pg_temp AS $$
    SELECT target = pos.context_business_id() AND EXISTS (
        SELECT 1 FROM businesses WHERE id = target AND lower(btrim(industry)) = 'electronics'
    )
$$;
REVOKE ALL ON FUNCTION pos.is_electronics_business(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION pos.is_electronics_business(uuid) TO pos_runtime;

CREATE POLICY electronics_warranty_product_insert ON pos.products AS RESTRICTIVE FOR INSERT TO pos_runtime
    WITH CHECK (warranty_days = 0 OR pos.is_electronics_business(business_id));
CREATE POLICY electronics_warranty_product_update ON pos.products AS RESTRICTIVE FOR UPDATE TO pos_runtime
    WITH CHECK (warranty_days = 0 OR pos.is_electronics_business(business_id));

CREATE TABLE pos.electronics_warranties (
    business_id uuid NOT NULL,
    movement_id uuid NOT NULL,
    tag_id uuid NOT NULL,
    warranty_days integer NOT NULL CHECK (warranty_days BETWEEN 1 AND 3650),
    sold_on date NOT NULL,
    covered_through date GENERATED ALWAYS AS (sold_on + (warranty_days - 1)) STORED,
    PRIMARY KEY (business_id, movement_id, tag_id),
    FOREIGN KEY (business_id, movement_id, tag_id)
        REFERENCES pos.stock_tag_movements (business_id, movement_id, tag_id)
);
ALTER TABLE pos.electronics_warranties ENABLE ROW LEVEL SECURITY;
CREATE INDEX electronics_serial_lookup_idx ON pos.stock_tags (business_id, lower(code)) WHERE kind = 'serial';

CREATE FUNCTION pos.capture_electronics_warranty() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pos, pg_temp AS $$
BEGIN
    INSERT INTO electronics_warranties (business_id, movement_id, tag_id, warranty_days, sold_on)
    SELECT NEW.business_id, NEW.movement_id, NEW.tag_id, p.warranty_days,
        (s.created_at AT TIME ZONE b.time_zone)::date
    FROM inventory_movements m
    JOIN stock_tags t ON (t.business_id, t.product_id, t.id) = (m.business_id, m.product_id, NEW.tag_id)
    JOIN sales s ON (s.business_id, s.id) = (m.business_id, m.sale_id)
    JOIN products p ON (p.business_id, p.id) = (m.business_id, m.product_id)
    JOIN businesses b ON b.id = m.business_id
    WHERE (m.business_id, m.id, m.product_id) = (NEW.business_id, NEW.movement_id, NEW.product_id)
        AND m.movement_type = 'sale' AND t.kind = 'serial'
        AND p.warranty_days > 0 AND lower(btrim(b.industry)) = 'electronics';
    RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION pos.capture_electronics_warranty() FROM PUBLIC;
CREATE TRIGGER capture_electronics_warranty AFTER INSERT ON pos.stock_tag_movements
FOR EACH ROW WHEN (NEW.quantity_delta = -1) EXECUTE FUNCTION pos.capture_electronics_warranty();

CREATE FUNCTION pos.lookup_electronics_warranties(target uuid, serial_query text, start_at integer)
RETURNS TABLE (sale_id uuid, receipt_number text, product_name text, sku text, serial text,
    sold_on text, covered_through text, warranty_days integer, status text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pos, pg_temp AS $$
BEGIN
    IF NOT COALESCE(has_business_permission(target, 'sales.read'), false) THEN
        RAISE EXCEPTION 'Sales read permission required' USING ERRCODE = '42501';
    END IF;
    IF NOT COALESCE(is_electronics_business(target), false) THEN
        RETURN;
    END IF;
    RETURN QUERY
    SELECT s.id, s.number, i.product_name, i.product_sku, t.code,
        to_char(COALESCE(w.sold_on, (s.created_at AT TIME ZONE b.time_zone)::date), 'YYYY-MM-DD'),
        to_char(w.covered_through, 'YYYY-MM-DD'), w.warranty_days,
        CASE
            WHEN EXISTS (
                SELECT 1 FROM stock_tag_movements returned
                JOIN inventory_movements rm ON (rm.business_id, rm.id) = (returned.business_id, returned.movement_id)
                JOIN sale_returns r ON (r.business_id, r.id) = (rm.business_id, rm.sale_return_id)
                WHERE (returned.business_id, returned.tag_id, r.sale_id) = (t.business_id, t.id, s.id)
                  AND returned.quantity_delta > 0
            ) THEN 'returned'
            WHEN w.warranty_days IS NULL THEN 'unrecorded'
            WHEN w.covered_through < (statement_timestamp() AT TIME ZONE b.time_zone)::date THEN 'expired'
            ELSE 'active'
        END
    FROM stock_tags t
    JOIN stock_tag_movements a ON (a.business_id, a.product_id, a.tag_id) = (t.business_id, t.product_id, t.id)
    JOIN inventory_movements m ON (m.business_id, m.id) = (a.business_id, a.movement_id) AND m.movement_type = 'sale'
    JOIN sales s ON (s.business_id, s.id) = (m.business_id, m.sale_id)
    JOIN sale_items i ON (i.business_id, i.sale_id, i.product_id) = (s.business_id, s.id, t.product_id)
    JOIN businesses b ON b.id = s.business_id
    LEFT JOIN electronics_warranties w ON (w.business_id, w.movement_id, w.tag_id) = (a.business_id, a.movement_id, a.tag_id)
    WHERE t.business_id = target AND t.kind = 'serial' AND lower(t.code) = lower(btrim(serial_query))
    ORDER BY s.created_at DESC, s.id DESC, t.id LIMIT 21 OFFSET greatest(start_at, 0);
END;
$$;
REVOKE ALL ON FUNCTION pos.lookup_electronics_warranties(uuid, text, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION pos.lookup_electronics_warranties(uuid, text, integer) TO pos_runtime;
