SET LOCAL search_path = pg_catalog, pos, pg_temp;

-- Held transactions (park/resume sale, Retail v1 Tier 2). A held cart is a
-- server-side draft scoped to one branch so any cashier at that branch can
-- resume it, including from another counter. It posts nothing: no stock
-- movement, journal, or report entry exists until the resumed cart completes
-- through the normal sale path, which re-validates current prices and stock.
-- Prices are deliberately not stored, so a resumed cart can never sell at a
-- stale price.

CREATE TABLE pos.held_transactions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id uuid NOT NULL,
    branch_id uuid NOT NULL,
    warehouse_id uuid NOT NULL,
    customer_id uuid,
    label text CHECK (label IS NULL OR (length(label) BETWEEN 1 AND 120 AND label = btrim(label))),
    discount numeric(19,2) NOT NULL DEFAULT 0 CHECK (discount >= 0),
    created_by uuid NOT NULL REFERENCES pos.users(id),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (business_id, id),
    FOREIGN KEY (business_id, branch_id) REFERENCES pos.branches(business_id, id),
    FOREIGN KEY (business_id, branch_id, warehouse_id) REFERENCES pos.warehouses(business_id, branch_id, id),
    FOREIGN KEY (business_id, customer_id) REFERENCES pos.customers(business_id, id)
);
CREATE INDEX held_transactions_branch_idx
    ON pos.held_transactions (business_id, branch_id, created_at DESC, id DESC);

CREATE TABLE pos.held_transaction_items (
    business_id uuid NOT NULL,
    held_transaction_id uuid NOT NULL,
    product_id uuid NOT NULL,
    quantity numeric(18,3) NOT NULL CHECK (quantity > 0),
    PRIMARY KEY (business_id, held_transaction_id, product_id),
    FOREIGN KEY (business_id, held_transaction_id) REFERENCES pos.held_transactions(business_id, id) ON DELETE CASCADE,
    FOREIGN KEY (business_id, product_id) REFERENCES pos.products(business_id, id)
);

ALTER TABLE pos.held_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE pos.held_transaction_items ENABLE ROW LEVEL SECURITY;

CREATE POLICY held_transactions_read ON pos.held_transactions FOR SELECT TO pos_runtime
    USING (pos.has_business_permission(business_id, 'sales.write'));
CREATE POLICY held_transactions_insert ON pos.held_transactions FOR INSERT TO pos_runtime
    WITH CHECK (pos.has_business_permission(business_id, 'sales.write') AND created_by = pos.context_user_id());
CREATE POLICY held_transactions_delete ON pos.held_transactions FOR DELETE TO pos_runtime
    USING (pos.has_business_permission(business_id, 'sales.write'));

CREATE POLICY held_transaction_items_read ON pos.held_transaction_items FOR SELECT TO pos_runtime
    USING (pos.has_business_permission(business_id, 'sales.write'));
CREATE POLICY held_transaction_items_insert ON pos.held_transaction_items FOR INSERT TO pos_runtime
    WITH CHECK (pos.has_business_permission(business_id, 'sales.write'));
CREATE POLICY held_transaction_items_delete ON pos.held_transaction_items FOR DELETE TO pos_runtime
    USING (pos.has_business_permission(business_id, 'sales.write'));

GRANT SELECT, DELETE ON pos.held_transactions TO pos_runtime;
GRANT INSERT (business_id, branch_id, warehouse_id, customer_id, label, discount, created_by)
    ON pos.held_transactions TO pos_runtime;
GRANT SELECT, INSERT, DELETE ON pos.held_transaction_items TO pos_runtime;
