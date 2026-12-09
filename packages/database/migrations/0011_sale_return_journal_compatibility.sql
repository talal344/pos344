SET LOCAL search_path = pg_catalog, pos, pg_temp;

-- A legacy stock entry can insert its movement and journal in the same statement.
-- The sibling insert is visible to a deferred check after that statement completes.
ALTER POLICY journal_insert ON journal_entries WITH CHECK (
    source_sale_return_id IS NULL AND created_by = pos.context_user_id() AND (
        (source_sale_id IS NOT NULL AND pos.has_business_permission(business_id, 'sales.write'))
        OR (source_inventory_movement_id IS NOT NULL AND pos.has_business_permission(business_id, 'inventory.write'))
    )
);

CREATE FUNCTION pos.check_return_movement_journal_source() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pos, pg_temp AS $$
BEGIN
    IF EXISTS (SELECT 1 FROM inventory_movements m
        WHERE (m.business_id, m.id) = (NEW.business_id, NEW.source_inventory_movement_id) AND m.sale_return_id IS NOT NULL)
    THEN
        RAISE EXCEPTION 'Return movements use the sale return journal' USING ERRCODE = '23514';
    END IF;
    RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION check_return_movement_journal_source() FROM PUBLIC;
CREATE CONSTRAINT TRIGGER sale_return_movement_journal_source AFTER INSERT ON journal_entries
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.source_inventory_movement_id IS NOT NULL)
EXECUTE FUNCTION check_return_movement_journal_source();
