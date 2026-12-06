CREATE SCHEMA pos;
REVOKE ALL ON SCHEMA pos FROM PUBLIC;
GRANT USAGE ON SCHEMA pos TO pos_runtime;
SET LOCAL search_path TO pos, pg_catalog;

CREATE TABLE users (
    id uuid PRIMARY KEY,
    email text NOT NULL,
    full_name text,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE organizations (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
    created_by uuid NOT NULL REFERENCES users(id),
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE businesses (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id uuid NOT NULL REFERENCES organizations(id),
    name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
    industry text NOT NULL DEFAULT 'retail',
    country text NOT NULL DEFAULT 'PK' CHECK (country ~ '^[A-Z]{2}$'),
    currency text NOT NULL DEFAULT 'PKR' CHECK (currency ~ '^[A-Z]{3}$'),
    time_zone text NOT NULL DEFAULT 'Asia/Karachi',
    address text,
    phone text,
    email text,
    tax_number text,
    invoice_prefix text NOT NULL DEFAULT 'INV' CHECK (invoice_prefix ~ '^[A-Z0-9-]{1,12}$'),
    created_by uuid NOT NULL REFERENCES users(id),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX businesses_organization_idx ON businesses (organization_id);

CREATE TABLE roles (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id uuid NOT NULL REFERENCES businesses(id),
    name text NOT NULL,
    UNIQUE (business_id, id),
    UNIQUE (business_id, name)
);

CREATE TABLE permissions (key text PRIMARY KEY);
INSERT INTO permissions (key) VALUES ('dashboard.read'), ('products.read'), ('products.write'), ('products.cost'),
    ('inventory.read'), ('inventory.write'), ('sales.read'), ('sales.write'), ('settings.manage');

CREATE TABLE role_permissions (
    business_id uuid NOT NULL,
    role_id uuid NOT NULL,
    permission_key text NOT NULL REFERENCES permissions(key),
    PRIMARY KEY (business_id, role_id, permission_key),
    FOREIGN KEY (business_id, role_id) REFERENCES roles(business_id, id)
);

CREATE TABLE business_memberships (
    business_id uuid NOT NULL REFERENCES businesses(id),
    user_id uuid NOT NULL REFERENCES users(id),
    role_id uuid NOT NULL,
    status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (business_id, user_id),
    FOREIGN KEY (business_id, role_id) REFERENCES roles(business_id, id)
);
CREATE INDEX memberships_user_idx ON business_memberships (user_id, business_id) WHERE status = 'active';

CREATE TABLE branches (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id uuid NOT NULL REFERENCES businesses(id),
    name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
    code text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (business_id, id),
    UNIQUE (business_id, code)
);

CREATE TABLE warehouses (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id uuid NOT NULL REFERENCES businesses(id),
    branch_id uuid NOT NULL,
    name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
    code text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (business_id, id),
    UNIQUE (business_id, branch_id, id),
    UNIQUE (business_id, code),
    FOREIGN KEY (business_id, branch_id) REFERENCES branches(business_id, id)
);

CREATE TABLE categories (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id uuid NOT NULL REFERENCES businesses(id),
    name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
    UNIQUE (business_id, id),
    UNIQUE (business_id, name)
);

CREATE TABLE brands (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id uuid NOT NULL REFERENCES businesses(id),
    name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
    UNIQUE (business_id, id),
    UNIQUE (business_id, name)
);

CREATE TABLE units (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id uuid NOT NULL REFERENCES businesses(id),
    name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
    abbreviation text NOT NULL,
    UNIQUE (business_id, id),
    UNIQUE (business_id, name),
    UNIQUE (business_id, abbreviation)
);

CREATE TABLE products (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id uuid NOT NULL REFERENCES businesses(id),
    name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 180),
    sku text NOT NULL CHECK (length(btrim(sku)) BETWEEN 1 AND 80),
    barcode text CHECK (length(btrim(barcode)) BETWEEN 1 AND 80),
    description text CHECK (length(description) <= 2000),
    category_id uuid,
    brand_id uuid,
    unit_id uuid,
    sale_price_minor bigint NOT NULL CHECK (sale_price_minor >= 0),
    cost_price_minor bigint NOT NULL DEFAULT 0 CHECK (cost_price_minor >= 0),
    reorder_level numeric(18,3) NOT NULL DEFAULT 5 CHECK (reorder_level >= 0),
    status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
    archived_at timestamptz,
    version integer NOT NULL DEFAULT 1 CHECK (version > 0),
    created_by uuid NOT NULL REFERENCES users(id),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (business_id, id),
    UNIQUE (business_id, barcode),
    CHECK ((status = 'archived') = (archived_at IS NOT NULL)),
    FOREIGN KEY (business_id, category_id) REFERENCES categories(business_id, id),
    FOREIGN KEY (business_id, brand_id) REFERENCES brands(business_id, id),
    FOREIGN KEY (business_id, unit_id) REFERENCES units(business_id, id)
);
CREATE UNIQUE INDEX products_business_sku_idx ON products (business_id, lower(sku));
CREATE INDEX products_business_status_name_idx ON products (business_id, status, name, id);

CREATE TABLE inventory_balances (
    business_id uuid NOT NULL,
    warehouse_id uuid NOT NULL,
    product_id uuid NOT NULL,
    quantity numeric(18,3) NOT NULL DEFAULT 0 CHECK (quantity >= 0),
    value_minor bigint NOT NULL DEFAULT 0 CHECK (value_minor >= 0),
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (business_id, warehouse_id, product_id),
    CHECK (quantity <> 0 OR value_minor = 0),
    FOREIGN KEY (business_id, warehouse_id) REFERENCES warehouses(business_id, id),
    FOREIGN KEY (business_id, product_id) REFERENCES products(business_id, id)
);
CREATE INDEX inventory_balances_product_idx ON inventory_balances (business_id, product_id);

CREATE TABLE sale_counters (
    business_id uuid PRIMARY KEY REFERENCES businesses(id),
    next_number bigint NOT NULL DEFAULT 1 CHECK (next_number > 0)
);

CREATE TABLE sales (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id uuid NOT NULL REFERENCES businesses(id),
    branch_id uuid NOT NULL,
    warehouse_id uuid NOT NULL,
    cashier_id uuid NOT NULL REFERENCES users(id),
    client_id uuid NOT NULL,
    payload_hash text NOT NULL,
    sale_number bigint NOT NULL CHECK (sale_number > 0),
    number text NOT NULL,
    currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
    total_minor bigint NOT NULL CHECK (total_minor > 0),
    status text NOT NULL DEFAULT 'completed' CHECK (status = 'completed'),
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (business_id, id),
    UNIQUE (business_id, id, warehouse_id),
    UNIQUE (business_id, client_id),
    UNIQUE (business_id, sale_number),
    UNIQUE (business_id, number),
    FOREIGN KEY (business_id, branch_id, warehouse_id) REFERENCES warehouses(business_id, branch_id, id)
);
CREATE INDEX sales_business_date_idx ON sales (business_id, created_at DESC, id);
CREATE INDEX sales_branch_date_idx ON sales (business_id, branch_id, created_at DESC);

CREATE TABLE sale_items (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id uuid NOT NULL,
    sale_id uuid NOT NULL,
    product_id uuid NOT NULL,
    product_name text NOT NULL,
    product_sku text NOT NULL,
    quantity numeric(18,3) NOT NULL CHECK (quantity > 0),
    unit_price_minor bigint NOT NULL CHECK (unit_price_minor >= 0),
    unit_cost_minor bigint NOT NULL CHECK (unit_cost_minor >= 0),
    total_minor bigint NOT NULL CHECK (total_minor >= 0),
    cost_total_minor bigint NOT NULL CHECK (cost_total_minor >= 0),
    UNIQUE (business_id, sale_id, product_id),
    FOREIGN KEY (business_id, sale_id) REFERENCES sales(business_id, id),
    FOREIGN KEY (business_id, product_id) REFERENCES products(business_id, id)
);
CREATE INDEX sale_items_product_idx ON sale_items (business_id, product_id, sale_id);

CREATE TABLE sale_payments (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id uuid NOT NULL,
    sale_id uuid NOT NULL,
    method text NOT NULL CHECK (method = 'cash'),
    amount_minor bigint NOT NULL CHECK (amount_minor > 0),
    created_at timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (business_id, sale_id) REFERENCES sales(business_id, id)
);
CREATE INDEX sale_payments_sale_idx ON sale_payments (business_id, sale_id);

CREATE TABLE inventory_movements (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id uuid NOT NULL,
    warehouse_id uuid NOT NULL,
    product_id uuid NOT NULL,
    movement_type text NOT NULL CHECK (movement_type IN ('receipt', 'sale')),
    quantity_delta numeric(18,3) NOT NULL,
    unit_cost_minor bigint NOT NULL CHECK (unit_cost_minor >= 0),
    value_delta_minor bigint NOT NULL DEFAULT 0,
    sale_id uuid,
    client_id uuid,
    payload_hash text,
    created_by uuid NOT NULL REFERENCES users(id),
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (business_id, id),
    UNIQUE (business_id, client_id),
    CHECK ((client_id IS NULL) = (payload_hash IS NULL)),
    CHECK ((movement_type = 'receipt' AND quantity_delta > 0 AND value_delta_minor >= 0 AND sale_id IS NULL)
        OR (movement_type = 'sale' AND quantity_delta < 0 AND value_delta_minor <= 0 AND sale_id IS NOT NULL)),
    FOREIGN KEY (business_id, warehouse_id) REFERENCES warehouses(business_id, id),
    FOREIGN KEY (business_id, product_id) REFERENCES products(business_id, id),
    FOREIGN KEY (business_id, sale_id, warehouse_id) REFERENCES sales(business_id, id, warehouse_id)
);
CREATE INDEX inventory_movements_product_date_idx ON inventory_movements (business_id, warehouse_id, product_id, created_at);
CREATE UNIQUE INDEX inventory_movements_sale_product_idx ON inventory_movements (business_id, sale_id, product_id) WHERE sale_id IS NOT NULL;

CREATE TABLE chart_of_accounts (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id uuid NOT NULL REFERENCES businesses(id),
    code text NOT NULL,
    name text NOT NULL,
    type text NOT NULL CHECK (type IN ('asset', 'liability', 'equity', 'revenue', 'expense')),
    UNIQUE (business_id, id),
    UNIQUE (business_id, code)
);

CREATE TABLE journal_entries (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id uuid NOT NULL REFERENCES businesses(id),
    source_sale_id uuid,
    source_inventory_movement_id uuid,
    description text NOT NULL,
    created_by uuid NOT NULL REFERENCES users(id),
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (business_id, id),
    UNIQUE (business_id, source_sale_id),
    UNIQUE (business_id, source_inventory_movement_id),
    CHECK (num_nonnulls(source_sale_id, source_inventory_movement_id) = 1),
    FOREIGN KEY (business_id, source_sale_id) REFERENCES sales(business_id, id),
    FOREIGN KEY (business_id, source_inventory_movement_id) REFERENCES inventory_movements(business_id, id)
);

CREATE TABLE journal_entry_lines (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id uuid NOT NULL,
    journal_entry_id uuid NOT NULL,
    account_id uuid NOT NULL,
    debit_minor bigint NOT NULL DEFAULT 0 CHECK (debit_minor >= 0),
    credit_minor bigint NOT NULL DEFAULT 0 CHECK (credit_minor >= 0),
    CHECK ((debit_minor > 0) <> (credit_minor > 0)),
    FOREIGN KEY (business_id, journal_entry_id) REFERENCES journal_entries(business_id, id),
    FOREIGN KEY (business_id, account_id) REFERENCES chart_of_accounts(business_id, id)
);
CREATE INDEX journal_lines_entry_idx ON journal_entry_lines (business_id, journal_entry_id);
CREATE INDEX journal_lines_account_idx ON journal_entry_lines (business_id, account_id);

CREATE TABLE audit_logs (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id uuid NOT NULL REFERENCES businesses(id),
    actor_id uuid NOT NULL REFERENCES users(id),
    action text NOT NULL,
    entity_type text NOT NULL,
    entity_id uuid,
    details jsonb NOT NULL DEFAULT '{}',
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_logs_business_idx ON audit_logs (business_id, created_at DESC);

CREATE FUNCTION ensure_balanced_journal(target_business uuid, target_entry uuid) RETURNS void
    LANGUAGE plpgsql SET search_path = pg_catalog, pos, pg_temp AS $$
BEGIN
    IF EXISTS (SELECT 1 FROM journal_entries WHERE (business_id, id) = (target_business, target_entry))
        AND NOT EXISTS (
            SELECT 1 FROM journal_entry_lines
            WHERE (business_id, journal_entry_id) = (target_business, target_entry)
            GROUP BY business_id, journal_entry_id
            HAVING count(*) >= 2 AND sum(debit_minor) = sum(credit_minor)
        ) THEN
        RAISE EXCEPTION 'Journal entry % is not balanced', target_entry USING ERRCODE = '23514';
    END IF;
END;
$$;

CREATE FUNCTION check_journal_entry() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pos, pg_temp AS $$
BEGIN
    PERFORM ensure_balanced_journal(NEW.business_id, NEW.id);
    RETURN NULL;
END;
$$;

CREATE FUNCTION check_journal_line() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pos, pg_temp AS $$
BEGIN
    IF TG_OP <> 'INSERT' THEN
        PERFORM ensure_balanced_journal(OLD.business_id, OLD.journal_entry_id);
    END IF;
    IF TG_OP <> 'DELETE' THEN
        PERFORM ensure_balanced_journal(NEW.business_id, NEW.journal_entry_id);
    END IF;
    RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER journal_entries_balanced
AFTER INSERT OR UPDATE ON journal_entries DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION check_journal_entry();

CREATE CONSTRAINT TRIGGER journal_lines_balanced
AFTER INSERT OR UPDATE OR DELETE ON journal_entry_lines DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION check_journal_line();

CREATE FUNCTION ensure_complete_sale(target_business uuid, target_sale uuid) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, pos, pg_temp AS $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM sales AS sale
        JOIN journal_entries AS entry ON (entry.business_id, entry.source_sale_id) = (sale.business_id, sale.id)
        WHERE (sale.business_id, sale.id) = (target_business, target_sale)
            AND sale.total_minor = (SELECT sum(item.total_minor) FROM sale_items AS item
                WHERE (item.business_id, item.sale_id) = (target_business, target_sale))
            AND sale.total_minor = (SELECT sum(payment.amount_minor) FROM sale_payments AS payment
                WHERE (payment.business_id, payment.sale_id) = (target_business, target_sale))
            AND NOT EXISTS (
                SELECT 1 FROM (
                    SELECT product_id, quantity, cost_total_minor FROM sale_items
                    WHERE (business_id, sale_id) = (target_business, target_sale)
                ) AS item FULL JOIN (
                    SELECT product_id, quantity_delta, value_delta_minor FROM inventory_movements
                    WHERE (business_id, sale_id) = (target_business, target_sale)
                ) AS movement USING (product_id)
                WHERE item.quantity IS DISTINCT FROM -movement.quantity_delta
                    OR item.cost_total_minor IS DISTINCT FROM -movement.value_delta_minor
            )
    ) THEN
        RAISE EXCEPTION 'Sale % is missing a matching payment, stock or journal posting', target_sale USING ERRCODE = '23514';
    END IF;
END;
$$;

CREATE FUNCTION check_complete_sale() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pos, pg_temp AS $$
BEGIN
    IF TG_TABLE_NAME = 'sales' THEN
        PERFORM ensure_complete_sale(NEW.business_id, NEW.id);
    ELSIF NEW.sale_id IS NOT NULL THEN
        PERFORM ensure_complete_sale(NEW.business_id, NEW.sale_id);
    END IF;
    RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER complete_sale AFTER INSERT ON sales DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION check_complete_sale();
CREATE CONSTRAINT TRIGGER complete_sale_items AFTER INSERT ON sale_items DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION check_complete_sale();
CREATE CONSTRAINT TRIGGER complete_sale_payments AFTER INSERT ON sale_payments DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION check_complete_sale();
CREATE CONSTRAINT TRIGGER complete_sale_movements AFTER INSERT ON inventory_movements DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION check_complete_sale();

CREATE FUNCTION context_user_id() RETURNS uuid LANGUAGE sql STABLE AS $$
    SELECT nullif(current_setting('pos.user_id', true), '')::uuid
$$;

CREATE FUNCTION context_business_id() RETURNS uuid LANGUAGE sql STABLE AS $$
    SELECT nullif(current_setting('pos.business_id', true), '')::uuid
$$;

-- The owner bypasses membership RLS here so access checks never recurse into their own policies.
CREATE FUNCTION has_membership(target_business uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pos, pg_temp AS $$
    SELECT EXISTS (
        SELECT 1 FROM business_memberships
        WHERE business_id = target_business AND user_id = context_user_id() AND status = 'active'
    )
$$;

CREATE FUNCTION has_business_access(target_business uuid) RETURNS boolean LANGUAGE sql STABLE
SET search_path = pg_catalog, pos, pg_temp AS $$
    SELECT target_business = context_business_id() AND has_membership(target_business)
$$;

CREATE FUNCTION has_business_permission(target_business uuid, target_permission text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pos, pg_temp AS $$
    SELECT target_business = context_business_id() AND EXISTS (
        SELECT 1 FROM business_memberships AS membership
        JOIN role_permissions AS permission USING (business_id, role_id)
        WHERE membership.business_id = target_business AND membership.user_id = context_user_id()
            AND membership.status = 'active' AND permission.permission_key = target_permission
    )
$$;

ALTER TABLE users ENABLE ROW LEVEL SECURITY;
CREATE POLICY users_identity ON users TO pos_runtime USING (id = pos.context_user_id()) WITH CHECK (id = pos.context_user_id());

ALTER TABLE business_memberships ENABLE ROW LEVEL SECURITY;
CREATE POLICY memberships_identity ON business_memberships FOR SELECT TO pos_runtime
    USING (user_id = pos.context_user_id() AND status = 'active'
        AND (pos.context_business_id() IS NULL OR business_id = pos.context_business_id()));

ALTER TABLE businesses ENABLE ROW LEVEL SECURITY;
CREATE POLICY businesses_membership ON businesses FOR SELECT TO pos_runtime USING (
    pos.has_membership(id) AND (pos.context_business_id() IS NULL OR id = pos.context_business_id())
);

ALTER TABLE organizations ENABLE ROW LEVEL SECURITY;
CREATE POLICY organizations_membership ON organizations FOR SELECT TO pos_runtime USING (
    EXISTS (SELECT 1 FROM pos.businesses WHERE organization_id = organizations.id)
);

-- Business metadata can be loaded for all active memberships before a tenant has been selected.
DO $$
DECLARE
    relation text;
BEGIN
    FOREACH relation IN ARRAY ARRAY['roles', 'role_permissions', 'branches', 'warehouses']
    LOOP
        EXECUTE format('ALTER TABLE pos.%I ENABLE ROW LEVEL SECURITY', relation);
        EXECUTE format('CREATE POLICY tenant_metadata ON pos.%I FOR SELECT TO pos_runtime USING (
            pos.has_membership(business_id) AND (pos.context_business_id() IS NULL OR business_id = pos.context_business_id())
        )', relation);
    END LOOP;
END;
$$;

-- Operational records require an explicit active business scope.
DO $$
DECLARE
    relation text;
BEGIN
    FOREACH relation IN ARRAY ARRAY['categories', 'brands', 'units',
        'products', 'inventory_balances', 'sale_counters', 'sales', 'sale_items', 'sale_payments', 'inventory_movements',
        'chart_of_accounts', 'journal_entries', 'journal_entry_lines', 'audit_logs']
    LOOP
        EXECUTE format('ALTER TABLE pos.%I ENABLE ROW LEVEL SECURITY', relation);
        EXECUTE format('CREATE POLICY tenant_read ON pos.%I FOR SELECT TO pos_runtime USING (pos.has_business_access(business_id))', relation);
    END LOOP;
END;
$$;

CREATE POLICY product_insert ON products FOR INSERT TO pos_runtime WITH CHECK (
    pos.has_business_permission(business_id, 'products.write') AND created_by = pos.context_user_id()
);
CREATE POLICY product_update ON products FOR UPDATE TO pos_runtime
    USING (pos.has_business_permission(business_id, 'products.write'))
    WITH CHECK (pos.has_business_permission(business_id, 'products.write'));

CREATE POLICY stock_insert ON inventory_balances FOR INSERT TO pos_runtime WITH CHECK (
    pos.has_business_permission(business_id, 'inventory.write')
);
CREATE POLICY stock_update ON inventory_balances FOR UPDATE TO pos_runtime
    USING (pos.has_business_permission(business_id, 'inventory.write') OR pos.has_business_permission(business_id, 'sales.write'))
    WITH CHECK (pos.has_business_permission(business_id, 'inventory.write') OR pos.has_business_permission(business_id, 'sales.write'));
CREATE POLICY stock_movement_insert ON inventory_movements FOR INSERT TO pos_runtime WITH CHECK (
    created_by = pos.context_user_id() AND (
        (movement_type = 'receipt' AND pos.has_business_permission(business_id, 'inventory.write'))
        OR (movement_type = 'sale' AND pos.has_business_permission(business_id, 'sales.write'))
    )
);

CREATE POLICY counter_update ON sale_counters FOR UPDATE TO pos_runtime
    USING (pos.has_business_permission(business_id, 'sales.write'))
    WITH CHECK (pos.has_business_permission(business_id, 'sales.write'));
CREATE POLICY sale_insert ON sales FOR INSERT TO pos_runtime WITH CHECK (
    cashier_id = pos.context_user_id() AND pos.has_business_permission(business_id, 'sales.write')
);
CREATE POLICY sale_items_insert ON sale_items FOR INSERT TO pos_runtime WITH CHECK (pos.has_business_permission(business_id, 'sales.write'));
CREATE POLICY sale_payments_insert ON sale_payments FOR INSERT TO pos_runtime WITH CHECK (pos.has_business_permission(business_id, 'sales.write'));
CREATE POLICY journal_insert ON journal_entries FOR INSERT TO pos_runtime WITH CHECK (
    created_by = pos.context_user_id() AND (
        (source_sale_id IS NOT NULL AND pos.has_business_permission(business_id, 'sales.write'))
        OR (source_inventory_movement_id IS NOT NULL AND pos.has_business_permission(business_id, 'inventory.write'))
    )
);
CREATE POLICY journal_lines_insert ON journal_entry_lines FOR INSERT TO pos_runtime WITH CHECK (
    pos.has_business_permission(business_id, 'sales.write') OR pos.has_business_permission(business_id, 'inventory.write')
);
CREATE POLICY audit_log_insert ON audit_logs FOR INSERT TO pos_runtime WITH CHECK (
    pos.has_business_access(business_id) AND actor_id = pos.context_user_id()
);

GRANT SELECT, INSERT, UPDATE ON users TO pos_runtime;
GRANT SELECT ON organizations, businesses, business_memberships, roles, permissions, role_permissions, branches, warehouses,
    categories, brands, units, products, inventory_balances, sale_counters, sales, sale_items, sale_payments,
    inventory_movements, chart_of_accounts, journal_entries, journal_entry_lines, audit_logs TO pos_runtime;
GRANT INSERT, UPDATE ON products, inventory_balances TO pos_runtime;
GRANT UPDATE (next_number) ON sale_counters TO pos_runtime;
GRANT INSERT ON sales, sale_items, sale_payments, inventory_movements, journal_entries, journal_entry_lines, audit_logs TO pos_runtime;

CREATE FUNCTION create_business(
    business_name text, business_country text, business_currency text, business_time_zone text,
    business_industry text, branch_name text, warehouse_name text,
    business_address text DEFAULT NULL, business_phone text DEFAULT NULL, business_email text DEFAULT NULL,
    business_tax_number text DEFAULT NULL, business_invoice_prefix text DEFAULT 'INV'
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pos, pg_temp AS $$
DECLARE
    actor uuid := context_user_id();
    new_organization uuid;
    new_business uuid;
    new_branch uuid;
BEGIN
    IF actor IS NULL OR NOT EXISTS (SELECT 1 FROM users WHERE id = actor) THEN
        RAISE EXCEPTION 'An authenticated profile is required' USING ERRCODE = '42501';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_timezone_names WHERE name = business_time_zone) THEN
        RAISE EXCEPTION 'Invalid business time zone' USING ERRCODE = '22023';
    END IF;

    INSERT INTO organizations (name, created_by) VALUES (business_name, actor) RETURNING id INTO new_organization;
    INSERT INTO businesses (organization_id, name, industry, country, currency, time_zone, address, phone, email, tax_number, invoice_prefix, created_by)
        VALUES (new_organization, business_name, business_industry, business_country, business_currency, business_time_zone,
            business_address, business_phone, business_email, business_tax_number, business_invoice_prefix, actor)
        RETURNING id INTO new_business;
    INSERT INTO branches (business_id, name, code) VALUES (new_business, branch_name, 'MAIN') RETURNING id INTO new_branch;
    INSERT INTO warehouses (business_id, branch_id, name, code) VALUES (new_business, new_branch, warehouse_name, 'MAIN');
    INSERT INTO units (business_id, name, abbreviation) VALUES (new_business, 'Piece', 'pc');
    INSERT INTO sale_counters (business_id) VALUES (new_business);
    INSERT INTO chart_of_accounts (business_id, code, name, type) VALUES
        (new_business, '1000', 'Cash', 'asset'), (new_business, '1200', 'Inventory', 'asset'),
        (new_business, '3000', 'Opening Equity', 'equity'), (new_business, '4000', 'Sales', 'revenue'),
        (new_business, '5000', 'Cost of Goods Sold', 'expense');

    INSERT INTO roles (business_id, name)
        SELECT new_business, name FROM unnest(ARRAY['Business Owner', 'Business Admin', 'Branch Manager', 'Accountant', 'Cashier',
            'Salesperson', 'Inventory Manager', 'Purchase Manager', 'HR Manager', 'Auditor', 'Report Viewer']) AS names(name);
    INSERT INTO role_permissions (business_id, role_id, permission_key)
        SELECT new_business, roles.id, permissions.key FROM roles CROSS JOIN permissions
        WHERE roles.business_id = new_business AND (
            roles.name IN ('Business Owner', 'Business Admin')
            OR (roles.name = 'Branch Manager' AND permissions.key <> 'settings.manage')
            OR (roles.name = 'Accountant' AND permissions.key IN ('dashboard.read', 'products.read', 'products.cost', 'sales.read', 'inventory.read'))
            OR (roles.name IN ('Cashier', 'Salesperson') AND permissions.key IN ('dashboard.read', 'products.read', 'sales.read', 'sales.write', 'inventory.read'))
            OR (roles.name IN ('Inventory Manager', 'Purchase Manager') AND permissions.key IN ('dashboard.read', 'products.read', 'products.write', 'products.cost', 'inventory.read', 'inventory.write'))
            OR (roles.name IN ('Auditor', 'Report Viewer') AND permissions.key IN ('dashboard.read', 'products.read', 'sales.read', 'inventory.read'))
        );
    INSERT INTO business_memberships (business_id, user_id, role_id)
        SELECT new_business, actor, id FROM roles WHERE business_id = new_business AND name = 'Business Owner';
    INSERT INTO audit_logs (business_id, actor_id, action, entity_type, entity_id)
        VALUES (new_business, actor, 'business.created', 'business', new_business);
    RETURN new_business;
END;
$$;

REVOKE ALL ON ALL FUNCTIONS IN SCHEMA pos FROM PUBLIC;
GRANT EXECUTE ON FUNCTION context_user_id(), context_business_id(), has_membership(uuid),
    has_business_access(uuid), has_business_permission(uuid, text), ensure_balanced_journal(uuid, uuid),
    ensure_complete_sale(uuid, uuid),
    create_business(text, text, text, text, text, text, text, text, text, text, text, text)
TO pos_runtime;
