CREATE OR REPLACE FUNCTION pos.require_industry_dependency() RETURNS trigger LANGUAGE plpgsql
SECURITY DEFINER SET search_path = pg_catalog, pos, pg_temp AS $$
BEGIN
    PERFORM pg_advisory_xact_lock_shared(hashtextextended('pos:' || NEW.business_id || ':industry-config', 0));
    IF NOT coalesce(TG_ARGV[0] = ANY(business_enabled_modules(NEW.business_id)), false) THEN
        RAISE EXCEPTION 'The industry module is disabled' USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
END;
$$;
