SET LOCAL search_path = pg_catalog, pos, pg_temp;

DO $$
DECLARE
    relation text;
BEGIN
    FOREACH relation IN ARRAY ARRAY['categories', 'brands', 'units']
    LOOP
        EXECUTE format('ALTER TABLE pos.%I
            ADD COLUMN version integer NOT NULL DEFAULT 1 CHECK (version > 0),
            ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now(),
            ADD COLUMN created_by uuid REFERENCES pos.users(id)', relation);
        EXECUTE format('CREATE POLICY catalog_insert ON pos.%I FOR INSERT TO pos_runtime WITH CHECK (
            pos.has_business_permission(business_id, ''products.write'') AND created_by = pos.context_user_id()
        )', relation);
        EXECUTE format('CREATE POLICY catalog_update ON pos.%I FOR UPDATE TO pos_runtime
            USING (pos.has_business_permission(business_id, ''products.write''))
            WITH CHECK (pos.has_business_permission(business_id, ''products.write''))', relation);
        EXECUTE format('GRANT INSERT (business_id, name, created_by), UPDATE (name, version, updated_at)
            ON pos.%I TO pos_runtime', relation);
    END LOOP;
END;
$$;

GRANT INSERT (abbreviation), UPDATE (abbreviation) ON pos.units TO pos_runtime;
