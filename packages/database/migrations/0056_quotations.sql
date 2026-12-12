SET LOCAL search_path = pg_catalog, pos, pg_temp;

-- Quotations (sales documents, Retail v1 Tier 2). A quotation is a priced
-- offer to one customer: quoted unit prices, an optional manual discount, the
-- checkout tax rate at quote time, and a validity date. It posts nothing (no
-- stock movement, journal, or report entry) until an accepted, unexpired
-- quotation converts through the normal sale path, which re-validates stock
-- and charges the quoted prices even if the catalog price moved meanwhile --
-- that is what the validity date promises. Promotions do not apply to a
-- quotation conversion; the quoted discount is the whole concession.
-- Statuses: draft -> sent -> accepted -> converted, or cancelled from any
-- open state. "Expired" is derived from valid_until in the API, never stored,
-- so extending the date on an open quotation revives it. Editing is allowed
-- while draft or sent; accepted quotations are frozen.

CREATE TABLE pos.quotation_counters (
    business_id uuid PRIMARY KEY REFERENCES pos.businesses(id),
    next_number bigint NOT NULL DEFAULT 1 CHECK (next_number > 0)
);

CREATE TABLE pos.quotations (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id uuid NOT NULL REFERENCES pos.businesses(id),
    branch_id uuid NOT NULL,
    warehouse_id uuid NOT NULL,
    customer_id uuid NOT NULL,
    -- Snapshot like sales.customer_name (0003): reading a quotation must not
    -- depend on customers.read RLS, and the printed offer keeps the name as quoted.
    customer_name text NOT NULL CHECK (length(btrim(customer_name)) BETWEEN 1 AND 120),
    quotation_number bigint NOT NULL CHECK (quotation_number > 0),
    number text NOT NULL,
    status text NOT NULL DEFAULT 'draft'
        CHECK (status IN ('draft', 'sent', 'accepted', 'converted', 'cancelled')),
    currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
    discount_minor bigint NOT NULL DEFAULT 0 CHECK (discount_minor >= 0),
    tax_rate_bps integer NOT NULL DEFAULT 0 CHECK (tax_rate_bps BETWEEN 0 AND 10000),
    valid_until date NOT NULL,
    notes text CHECK (notes IS NULL OR (length(notes) BETWEEN 1 AND 2000 AND notes = btrim(notes))),
    sale_id uuid,
    created_by uuid NOT NULL REFERENCES pos.users(id),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (business_id, id),
    UNIQUE (business_id, quotation_number),
    UNIQUE (business_id, number),
    FOREIGN KEY (business_id, branch_id) REFERENCES pos.branches(business_id, id),
    FOREIGN KEY (business_id, branch_id, warehouse_id) REFERENCES pos.warehouses(business_id, branch_id, id),
    FOREIGN KEY (business_id, customer_id) REFERENCES pos.customers(business_id, id),
    FOREIGN KEY (business_id, sale_id) REFERENCES pos.sales(business_id, id),
    CHECK ((status = 'converted') = (sale_id IS NOT NULL))
);
CREATE INDEX quotations_business_idx
    ON pos.quotations (business_id, created_at DESC, id DESC);
CREATE INDEX quotations_customer_idx
    ON pos.quotations (business_id, customer_id, created_at DESC, id DESC);

CREATE TABLE pos.quotation_items (
    business_id uuid NOT NULL,
    quotation_id uuid NOT NULL,
    product_id uuid NOT NULL,
    product_name text NOT NULL CHECK (length(btrim(product_name)) BETWEEN 1 AND 120),
    product_sku text NOT NULL CHECK (length(btrim(product_sku)) BETWEEN 1 AND 64),
    quantity numeric(18,3) NOT NULL CHECK (quantity > 0),
    unit_price_minor bigint NOT NULL CHECK (unit_price_minor >= 0),
    total_minor bigint NOT NULL CHECK (total_minor >= 0),
    PRIMARY KEY (business_id, quotation_id, product_id),
    FOREIGN KEY (business_id, quotation_id) REFERENCES pos.quotations(business_id, id) ON DELETE CASCADE,
    FOREIGN KEY (business_id, product_id) REFERENCES pos.products(business_id, id)
);

-- The converting sale names its quotation; the pair is unique per business so
-- one quotation can never settle into two sales.
ALTER TABLE pos.sales ADD COLUMN quotation_id uuid;
ALTER TABLE pos.sales ADD CONSTRAINT sales_quotation_fk
    FOREIGN KEY (business_id, quotation_id) REFERENCES pos.quotations(business_id, id);
CREATE UNIQUE INDEX sales_quotation_unique_idx
    ON pos.sales (business_id, quotation_id) WHERE quotation_id IS NOT NULL;

ALTER TABLE pos.quotation_counters ENABLE ROW LEVEL SECURITY;
ALTER TABLE pos.quotations ENABLE ROW LEVEL SECURITY;
ALTER TABLE pos.quotation_items ENABLE ROW LEVEL SECURITY;

-- Counter rows are created lazily by the first quotation (upsert), so new
-- businesses need no seeding change in create_business.
CREATE POLICY quotation_counters_read ON pos.quotation_counters FOR SELECT TO pos_runtime
    USING (pos.has_business_permission(business_id, 'sales.write'));
CREATE POLICY quotation_counters_insert ON pos.quotation_counters FOR INSERT TO pos_runtime
    WITH CHECK (pos.has_business_permission(business_id, 'sales.write'));
CREATE POLICY quotation_counters_update ON pos.quotation_counters FOR UPDATE TO pos_runtime
    USING (pos.has_business_permission(business_id, 'sales.write'))
    WITH CHECK (pos.has_business_permission(business_id, 'sales.write'));

-- Reading a quotation needs sales.read or sales.write (a cashier converting
-- one may not hold sales.read); every write needs sales.write.
CREATE POLICY quotations_read ON pos.quotations FOR SELECT TO pos_runtime
    USING (pos.has_business_permission(business_id, 'sales.read')
        OR pos.has_business_permission(business_id, 'sales.write'));
CREATE POLICY quotations_insert ON pos.quotations FOR INSERT TO pos_runtime
    WITH CHECK (pos.has_business_permission(business_id, 'sales.write')
        AND created_by = pos.context_user_id());
CREATE POLICY quotations_update ON pos.quotations FOR UPDATE TO pos_runtime
    USING (pos.has_business_permission(business_id, 'sales.write'))
    WITH CHECK (pos.has_business_permission(business_id, 'sales.write'));
CREATE POLICY quotations_delete ON pos.quotations FOR DELETE TO pos_runtime
    USING (pos.has_business_permission(business_id, 'sales.write'));

CREATE POLICY quotation_items_read ON pos.quotation_items FOR SELECT TO pos_runtime
    USING (pos.has_business_permission(business_id, 'sales.read')
        OR pos.has_business_permission(business_id, 'sales.write'));
CREATE POLICY quotation_items_insert ON pos.quotation_items FOR INSERT TO pos_runtime
    WITH CHECK (pos.has_business_permission(business_id, 'sales.write'));
CREATE POLICY quotation_items_delete ON pos.quotation_items FOR DELETE TO pos_runtime
    USING (pos.has_business_permission(business_id, 'sales.write'));

GRANT SELECT, INSERT, UPDATE ON pos.quotation_counters TO pos_runtime;
GRANT SELECT, DELETE ON pos.quotations TO pos_runtime;
GRANT INSERT (business_id, branch_id, warehouse_id, customer_id, customer_name, quotation_number, number,
    status, currency, discount_minor, tax_rate_bps, valid_until, notes, created_by)
    ON pos.quotations TO pos_runtime;
GRANT UPDATE (customer_id, customer_name, status, discount_minor, tax_rate_bps, valid_until, notes, sale_id, updated_at)
    ON pos.quotations TO pos_runtime;
GRANT SELECT, INSERT, DELETE ON pos.quotation_items TO pos_runtime;
