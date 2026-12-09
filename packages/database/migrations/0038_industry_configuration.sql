SET LOCAL search_path = pg_catalog, pos, pg_temp;

CREATE TABLE pos.industry_modules (
    code text PRIMARY KEY,
    label text NOT NULL UNIQUE
);
INSERT INTO industry_modules (code, label) VALUES
    ('retail', 'Retail'), ('pharmacy', 'Pharmacy and herbal retail'), ('restaurant', 'Restaurant and recipes'),
    ('clothing', 'Fashion'), ('electronics', 'Electronics'), ('wholesale', 'Wholesale and distribution'),
    ('services', 'Services'), ('hr', 'HR and employees');

CREATE TABLE pos.industry_presets (
    code text PRIMARY KEY,
    label text NOT NULL,
    module_code text REFERENCES industry_modules(code),
    display_order integer NOT NULL UNIQUE
);
INSERT INTO industry_presets (code, label, module_code, display_order) VALUES
    ('retail', 'General Retail', 'retail', 1),
    ('supermarket', 'Supermarket', 'retail', 2),
    ('grocery', 'Grocery Store', 'retail', 3),
    ('departmental', 'Departmental Store', 'retail', 4),
    ('pharmacy', 'Pharmacy', 'pharmacy', 5),
    ('medical', 'Medical Store', 'pharmacy', 6),
    ('herbal', 'Herbal and Pansar Store', 'pharmacy', 7),
    ('restaurant', 'Restaurant', 'restaurant', 8),
    ('cafe', 'Cafe', 'restaurant', 9),
    ('bakery', 'Bakery', 'restaurant', 10),
    ('fast-food', 'Fast Food', 'restaurant', 11),
    ('clothing', 'Clothing and Boutique', 'clothing', 12),
    ('cosmetics', 'Cosmetics and Beauty Store', 'retail', 13),
    ('electronics', 'Electronics Store', 'electronics', 14),
    ('mobile', 'Mobile Shop', 'electronics', 15),
    ('computer', 'Computer and Accessories Store', 'electronics', 16),
    ('wholesale', 'Wholesale and Distribution', 'wholesale', 17),
    ('services', 'Services Business', 'services', 18),
    ('salon', 'Salon and Spa', 'services', 19),
    ('repair', 'Repair and Maintenance Business', 'services', 20),
    ('trading', 'General Trading', 'wholesale', 21),
    ('custom', 'Custom Business', NULL, 22);

GRANT SELECT ON industry_modules, industry_presets TO pos_runtime;
ALTER TABLE businesses ADD COLUMN industry_version integer NOT NULL DEFAULT 0 CHECK (industry_version >= 0),
    ADD COLUMN industry_modules text[];

CREATE FUNCTION pos.industry_preset_key(category text) RETURNS text
LANGUAGE sql STABLE SET search_path = pg_catalog, pos, pg_temp AS $$
    SELECT coalesce((SELECT p.code FROM industry_presets p
        WHERE lower(btrim(category)) IN (lower(p.label), p.code)), CASE WHEN lower(btrim(category)) = 'apparel' THEN 'clothing' END)
$$;

CREATE FUNCTION pos.business_enabled_modules(scope_id uuid) RETURNS text[]
LANGUAGE sql STABLE SET search_path = pg_catalog, pos, pg_temp AS $$
    SELECT coalesce(b.industry_modules, CASE WHEN p.module_code IS NULL THEN '{}'::text[] ELSE ARRAY[p.module_code] END)
    FROM businesses b LEFT JOIN industry_presets p ON p.code = industry_preset_key(b.industry)
    WHERE b.id = scope_id
$$;

CREATE OR REPLACE FUNCTION pos.is_restaurant_business(target uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, pos, pg_temp AS $$
    SELECT coalesce('restaurant' = ANY(business_enabled_modules(target)), false)
$$;

CREATE OR REPLACE FUNCTION pos.is_apparel_business(target uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, pos, pg_temp AS $$
    SELECT target = context_business_id() AND coalesce('clothing' = ANY(business_enabled_modules(target)), false)
$$;

CREATE OR REPLACE FUNCTION pos.is_electronics_business(target uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, pos, pg_temp AS $$
    SELECT target = context_business_id() AND coalesce('electronics' = ANY(business_enabled_modules(target)), false)
$$;

CREATE FUNCTION pos.set_business_industry_configuration(scope_id uuid, preset text, modules text[], expected_version integer)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pos, pg_temp AS $$
DECLARE
    current_row businesses%ROWTYPE;
    previous_modules text[];
    next_modules text[];
    primary_module text;
    local_today date;
BEGIN
    IF pos.has_business_permission(scope_id, 'settings.manage') IS DISTINCT FROM true THEN
        RAISE EXCEPTION 'Business settings permission required' USING ERRCODE = '42501';
    END IF;

    PERFORM pg_advisory_xact_lock(hashtextextended('pos:' || scope_id || ':industry-config', 0));
    SELECT * INTO STRICT current_row FROM businesses WHERE id = scope_id FOR UPDATE;
    IF current_row.industry_version IS DISTINCT FROM expected_version THEN
        RAISE EXCEPTION 'Business industry settings changed' USING ERRCODE = 'P0501';
    END IF;
    SELECT p.module_code INTO primary_module FROM industry_presets p WHERE p.code = preset;
    IF NOT FOUND OR modules IS NULL OR cardinality(modules) > 8 OR EXISTS (
        SELECT FROM unnest(modules) m LEFT JOIN industry_modules registry ON registry.code = m WHERE registry.code IS NULL
    ) THEN
        RAISE EXCEPTION 'Unknown industry preset or module' USING ERRCODE = 'P0502';
    END IF;

    previous_modules := business_enabled_modules(scope_id);
    SELECT ARRAY(SELECT DISTINCT m FROM unnest(array_append(modules, primary_module)) m WHERE m IS NOT NULL ORDER BY m)
    INTO next_modules;
    local_today := (now() AT TIME ZONE current_row.time_zone)::date;
    IF 'restaurant' = ANY(previous_modules) AND 'restaurant' <> ALL(next_modules) AND (
            EXISTS (SELECT FROM restaurant_orders WHERE business_id = scope_id AND status = 'open')
            OR EXISTS (SELECT FROM restaurant_recipes WHERE business_id = scope_id AND active)
            OR EXISTS (SELECT FROM kitchen_tickets WHERE business_id = scope_id AND status IN ('queued', 'preparing', 'ready'))) THEN
        RAISE EXCEPTION 'Finish open restaurant orders and kitchen tickets and disable active recipes first' USING ERRCODE = 'P0503';
    END IF;
    IF 'electronics' = ANY(previous_modules) AND 'electronics' <> ALL(next_modules) AND (
            EXISTS (SELECT FROM products WHERE business_id = scope_id AND warranty_days > 0)
            OR EXISTS (SELECT FROM electronics_warranties WHERE business_id = scope_id AND covered_through >= local_today)
            OR EXISTS (SELECT FROM warranty_claims WHERE business_id = scope_id AND status IN ('received', 'in_repair'))) THEN
        RAISE EXCEPTION 'Resolve open warranty claims, coverage and warranty product settings first' USING ERRCODE = 'P0503';
    END IF;

    IF current_row.industry = preset AND previous_modules = next_modules THEN
        RETURN current_row.industry_version;
    END IF;
    UPDATE businesses SET industry = preset, industry_modules = next_modules, industry_version = industry_version + 1 WHERE id = scope_id;
    INSERT INTO audit_logs (business_id, actor_id, action, entity_type, entity_id, details)
    VALUES (scope_id, context_user_id(), 'update_industry', 'business', scope_id,
        jsonb_build_object('previousPreset', current_row.industry, 'previousModules', previous_modules, 'preset', preset, 'modules', next_modules));
    RETURN current_row.industry_version + 1;
END;
$$;

-- Serialize module disabling with writes that introduce an unresolved dependency.
CREATE FUNCTION pos.require_industry_dependency() RETURNS trigger LANGUAGE plpgsql
SECURITY DEFINER SET search_path = pg_catalog, pos, pg_temp AS $$
BEGIN
    PERFORM pg_advisory_xact_lock_shared(hashtextextended('pos:' || NEW.business_id || ':industry-config', 0));
    IF NOT coalesce(TG_ARGV[0] = ANY(business_enabled_modules(NEW.business_id)), false) THEN
        RAISE EXCEPTION 'The industry module is disabled' USING ERRCODE = 'P0503';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER industry_restaurant_orders BEFORE INSERT OR UPDATE OF status ON restaurant_orders
    FOR EACH ROW WHEN (NEW.status = 'open') EXECUTE FUNCTION require_industry_dependency('restaurant');
CREATE TRIGGER industry_kitchen_tickets BEFORE INSERT ON kitchen_tickets
    FOR EACH ROW EXECUTE FUNCTION require_industry_dependency('restaurant');
CREATE TRIGGER industry_recipes BEFORE INSERT OR UPDATE OF active ON restaurant_recipes
    FOR EACH ROW WHEN (NEW.active) EXECUTE FUNCTION require_industry_dependency('restaurant');
CREATE TRIGGER industry_warranty_products BEFORE INSERT OR UPDATE OF warranty_days ON products
    FOR EACH ROW WHEN (NEW.warranty_days > 0) EXECUTE FUNCTION require_industry_dependency('electronics');
CREATE TRIGGER industry_warranty_posting BEFORE INSERT ON electronics_warranties
    FOR EACH ROW EXECUTE FUNCTION require_industry_dependency('electronics');
CREATE TRIGGER industry_warranty_claims BEFORE INSERT OR UPDATE OF status ON warranty_claims
    FOR EACH ROW WHEN (NEW.status IN ('received', 'in_repair')) EXECUTE FUNCTION require_industry_dependency('electronics');

REVOKE ALL ON FUNCTION pos.industry_preset_key(text), pos.business_enabled_modules(uuid),
    pos.set_business_industry_configuration(uuid, text, text[], integer), pos.require_industry_dependency() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION pos.industry_preset_key(text), pos.business_enabled_modules(uuid),
    pos.set_business_industry_configuration(uuid, text, text[], integer) TO pos_runtime;
