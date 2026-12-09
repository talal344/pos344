SET LOCAL search_path = pg_catalog, pos, pg_temp;

ALTER TABLE payable_documents ADD COLUMN supplier_name text;
UPDATE payable_documents AS document SET supplier_name = supplier.name FROM suppliers AS supplier
WHERE (supplier.business_id, supplier.id) = (document.business_id, document.supplier_id);
ALTER TABLE payable_documents ALTER COLUMN supplier_name SET NOT NULL;

CREATE FUNCTION pos.snapshot_payable_supplier() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pos, pg_temp AS $$
BEGIN
    IF NEW.kind = 'invoice' THEN
        SELECT name INTO STRICT NEW.supplier_name FROM suppliers
        WHERE (business_id, id) = (NEW.business_id, NEW.supplier_id);
    ELSE
        SELECT supplier_name INTO STRICT NEW.supplier_name FROM payable_documents
        WHERE (business_id, id) = (NEW.business_id, NEW.target_id);
    END IF;
    RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION snapshot_payable_supplier() FROM PUBLIC;
CREATE TRIGGER payable_supplier_snapshot BEFORE INSERT ON payable_documents
FOR EACH ROW EXECUTE FUNCTION snapshot_payable_supplier();
