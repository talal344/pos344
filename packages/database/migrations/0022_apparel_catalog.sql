CREATE TABLE pos.apparel_styles (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id uuid NOT NULL REFERENCES pos.businesses(id),
    code text NOT NULL CHECK (code = btrim(code) AND char_length(code) BETWEEN 1 AND 48),
    name text NOT NULL CHECK (name = btrim(name) AND char_length(name) BETWEEN 1 AND 70),
    created_by uuid NOT NULL REFERENCES pos.users(id),
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (business_id, id)
);
CREATE UNIQUE INDEX apparel_style_code_unique ON pos.apparel_styles (business_id, lower(code));

CREATE TABLE pos.apparel_variants (
    business_id uuid NOT NULL,
    style_id uuid NOT NULL,
    product_id uuid NOT NULL,
    size text NOT NULL CHECK (size = btrim(size) AND char_length(size) BETWEEN 1 AND 20),
    color text NOT NULL CHECK (color = btrim(color) AND char_length(color) BETWEEN 1 AND 24),
    PRIMARY KEY (business_id, product_id),
    FOREIGN KEY (business_id, style_id) REFERENCES pos.apparel_styles (business_id, id),
    FOREIGN KEY (business_id, product_id) REFERENCES pos.products (business_id, id)
);
CREATE UNIQUE INDEX apparel_variant_options_unique ON pos.apparel_variants (business_id, style_id, lower(size), lower(color));

CREATE FUNCTION pos.is_apparel_business(target uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, pos, pg_temp AS $$
    SELECT target = pos.context_business_id() AND EXISTS (
        SELECT 1 FROM businesses WHERE id = target AND lower(btrim(industry)) IN ('clothing', 'apparel')
    )
$$;
REVOKE ALL ON FUNCTION pos.is_apparel_business(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION pos.is_apparel_business(uuid) TO pos_runtime;

ALTER TABLE pos.apparel_styles ENABLE ROW LEVEL SECURITY;
ALTER TABLE pos.apparel_variants ENABLE ROW LEVEL SECURITY;
CREATE POLICY apparel_style_read ON pos.apparel_styles FOR SELECT TO pos_runtime
    USING (pos.is_apparel_business(business_id) AND pos.has_business_permission(business_id, 'products.read'));
CREATE POLICY apparel_style_write ON pos.apparel_styles FOR INSERT TO pos_runtime
    WITH CHECK (pos.is_apparel_business(business_id) AND pos.has_business_permission(business_id, 'products.write')
        AND created_by = pos.context_user_id());
CREATE POLICY apparel_variant_read ON pos.apparel_variants FOR SELECT TO pos_runtime
    USING (pos.is_apparel_business(business_id) AND pos.has_business_permission(business_id, 'products.read'));
CREATE POLICY apparel_variant_write ON pos.apparel_variants FOR INSERT TO pos_runtime
    WITH CHECK (pos.is_apparel_business(business_id) AND pos.has_business_permission(business_id, 'products.write'));

GRANT SELECT, INSERT ON pos.apparel_styles, pos.apparel_variants TO pos_runtime;
