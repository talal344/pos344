ALTER TABLE pos.apparel_styles ADD COLUMN version integer NOT NULL DEFAULT 1 CHECK (version > 0);

CREATE POLICY apparel_style_update ON pos.apparel_styles FOR UPDATE TO pos_runtime
    USING (pos.is_apparel_business(business_id) AND pos.has_business_permission(business_id, 'products.write'))
    WITH CHECK (pos.is_apparel_business(business_id) AND pos.has_business_permission(business_id, 'products.write'));
GRANT UPDATE (name, code, version) ON pos.apparel_styles TO pos_runtime;
