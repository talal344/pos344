ALTER TABLE pos.restaurant_tables
    ADD COLUMN area text CHECK (length(area) BETWEEN 1 AND 80 AND area = btrim(area)),
    ADD COLUMN layout_column smallint CHECK (layout_column BETWEEN 1 AND 8),
    ADD COLUMN layout_row smallint CHECK (layout_row BETWEEN 1 AND 30),
    ADD COLUMN version integer NOT NULL DEFAULT 1 CHECK (version > 0),
    ADD CHECK ((layout_column IS NULL) = (layout_row IS NULL));

CREATE UNIQUE INDEX restaurant_floor_position_idx ON pos.restaurant_tables (
    business_id, branch_id, lower(coalesce(area, '')), layout_column, layout_row
) WHERE layout_column IS NOT NULL;

CREATE POLICY restaurant_tables_update ON pos.restaurant_tables FOR UPDATE TO pos_runtime
    USING (pos.is_restaurant_business(business_id) AND pos.has_business_permission(business_id, 'settings.manage'))
    WITH CHECK (pos.is_restaurant_business(business_id) AND pos.has_business_permission(business_id, 'settings.manage'));
GRANT UPDATE (name, area, layout_column, layout_row, version) ON pos.restaurant_tables TO pos_runtime;
