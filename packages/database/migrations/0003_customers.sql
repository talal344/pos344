SET LOCAL search_path = pg_catalog, pos, pg_temp;

INSERT INTO permissions (key) VALUES ('customers.read'), ('customers.write');

INSERT INTO role_permissions (business_id, role_id, permission_key)
SELECT business_id, id, permission_key
FROM roles
CROSS JOIN (VALUES ('customers.read'), ('customers.write')) AS grants(permission_key)
WHERE name IN ('Business Owner', 'Business Admin', 'Branch Manager')
   OR (permission_key = 'customers.read' AND name IN ('Cashier', 'Salesperson', 'Accountant', 'Auditor'));

-- Business onboarding grants all permissions to its administrative roles.
-- Extend the read-only defaults for new roles without changing onboarding's grants.
CREATE FUNCTION pos.grant_customer_read_to_staff() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, pos, pg_temp AS $$
BEGIN
    INSERT INTO role_permissions (business_id, role_id, permission_key)
    VALUES (NEW.business_id, NEW.id, 'customers.read');
    RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION grant_customer_read_to_staff() FROM PUBLIC;
CREATE TRIGGER default_staff_customer_read AFTER INSERT ON roles
FOR EACH ROW WHEN (NEW.name IN ('Cashier', 'Salesperson', 'Accountant', 'Auditor'))
EXECUTE FUNCTION grant_customer_read_to_staff();

CREATE TABLE pos.customers (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id uuid NOT NULL REFERENCES businesses(id),
    name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
    phone text CHECK (length(phone) BETWEEN 1 AND 40),
    email text CHECK (length(email) BETWEEN 1 AND 254),
    address text CHECK (length(address) BETWEEN 1 AND 500),
    tax_number text CHECK (length(tax_number) BETWEEN 1 AND 120),
    notes text CHECK (length(notes) BETWEEN 1 AND 2000),
    status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
    version integer NOT NULL DEFAULT 1 CHECK (version > 0),
    created_by uuid NOT NULL REFERENCES users(id),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (business_id, id)
);
CREATE INDEX customers_business_name_idx ON customers (business_id, name, id);

ALTER TABLE customers ENABLE ROW LEVEL SECURITY;
CREATE POLICY customer_read ON customers FOR SELECT TO pos_runtime
    USING (pos.has_business_permission(business_id, 'customers.read'));
CREATE POLICY customer_insert ON customers FOR INSERT TO pos_runtime
    WITH CHECK (pos.has_business_permission(business_id, 'customers.write') AND created_by = pos.context_user_id());
CREATE POLICY customer_update ON customers FOR UPDATE TO pos_runtime
    USING (pos.has_business_permission(business_id, 'customers.write'))
    WITH CHECK (pos.has_business_permission(business_id, 'customers.write'));

GRANT SELECT, INSERT (business_id, name, phone, email, address, tax_number, notes, created_by),
    UPDATE (name, phone, email, address, tax_number, notes, status, version, updated_at)
ON customers TO pos_runtime;

ALTER TABLE sales
    ADD COLUMN customer_id uuid,
    ADD COLUMN customer_name text,
    ADD CONSTRAINT sale_customer_scope FOREIGN KEY (business_id, customer_id) REFERENCES customers(business_id, id),
    ADD CONSTRAINT sale_customer_snapshot CHECK (
        (customer_id IS NULL AND customer_name IS NULL) OR
        (customer_id IS NOT NULL AND customer_name IS NOT NULL AND length(btrim(customer_name)) BETWEEN 1 AND 120)
    );
CREATE INDEX sales_customer_history_idx ON sales (business_id, customer_id, created_at DESC, id DESC)
    WHERE customer_id IS NOT NULL;
