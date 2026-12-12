SET LOCAL search_path = pg_catalog, pos, pg_temp;

-- Promotions (Retail v1 Tier 2). A promotion is a standing offer the server
-- applies automatically at checkout: percentage off, a fixed amount off, or
-- buy-X-get-Y-free, scoped to all products, one category, or one product,
-- with an optional validity window and minimum basket. The promotion
-- discount is recorded on the sale separately from the manual discount
-- (sales.promotion_discount_minor plus one sale_promotions snapshot row per
-- applied promotion), so receipts, reports, and returns can tell them apart.
-- Revenue, tax, and the journal stay net of both discounts, exactly as the
-- manual discount already worked. Managing promotions needs the new
-- promotions.manage permission (Owner/Admin/Branch Manager, like
-- sales.discount in 0005; new businesses inherit it through the default role
-- seeding, which grants Branch Manager everything except settings.manage).
-- Applying a promotion at the till needs no extra permission: it is
-- automatic, and the cashier cannot change its amount.

INSERT INTO permissions (key) VALUES ('promotions.manage');
INSERT INTO role_permissions (business_id, role_id, permission_key)
SELECT business_id, id, 'promotions.manage' FROM roles
WHERE name IN ('Business Owner', 'Business Admin', 'Branch Manager');

CREATE TABLE pos.promotions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id uuid NOT NULL REFERENCES pos.businesses(id),
    name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
    kind text NOT NULL CHECK (kind IN ('percent', 'fixed', 'buy_x_get_y')),
    scope text NOT NULL CHECK (scope IN ('all', 'category', 'product')),
    category_id uuid,
    product_id uuid,
    percent_bps integer CHECK (percent_bps BETWEEN 1 AND 10000),
    amount_minor bigint CHECK (amount_minor > 0),
    buy_quantity integer CHECK (buy_quantity BETWEEN 1 AND 1000),
    get_quantity integer CHECK (get_quantity BETWEEN 1 AND 1000),
    min_subtotal_minor bigint NOT NULL DEFAULT 0 CHECK (min_subtotal_minor >= 0),
    starts_at timestamptz,
    ends_at timestamptz,
    is_active boolean NOT NULL DEFAULT true,
    created_by uuid NOT NULL REFERENCES pos.users(id),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (business_id, id),
    FOREIGN KEY (business_id, category_id) REFERENCES pos.categories(business_id, id),
    FOREIGN KEY (business_id, product_id) REFERENCES pos.products(business_id, id),
    CHECK ((scope = 'all') = (category_id IS NULL AND product_id IS NULL)),
    CHECK ((scope = 'category') = (category_id IS NOT NULL)),
    CHECK ((scope = 'product') = (product_id IS NOT NULL)),
    CHECK ((kind = 'percent') = (percent_bps IS NOT NULL)),
    CHECK ((kind = 'fixed') = (amount_minor IS NOT NULL)),
    CHECK ((kind = 'buy_x_get_y') = (buy_quantity IS NOT NULL AND get_quantity IS NOT NULL)),
    CHECK (kind <> 'buy_x_get_y' OR scope = 'product'),
    CHECK (starts_at IS NULL OR ends_at IS NULL OR ends_at > starts_at)
);
CREATE INDEX promotions_business_idx ON pos.promotions (business_id, is_active, created_at, id);

ALTER TABLE pos.sales
    ADD COLUMN promotion_discount_minor bigint NOT NULL DEFAULT 0 CHECK (promotion_discount_minor >= 0);

CREATE TABLE pos.sale_promotions (
    business_id uuid NOT NULL,
    sale_id uuid NOT NULL,
    promotion_id uuid NOT NULL,
    promotion_name text NOT NULL CHECK (length(btrim(promotion_name)) BETWEEN 1 AND 120),
    discount_minor bigint NOT NULL CHECK (discount_minor > 0),
    PRIMARY KEY (business_id, sale_id, promotion_id),
    FOREIGN KEY (business_id, sale_id) REFERENCES pos.sales(business_id, id),
    FOREIGN KEY (business_id, promotion_id) REFERENCES pos.promotions(business_id, id)
);
CREATE INDEX sale_promotions_promotion_idx ON pos.sale_promotions (business_id, promotion_id);

ALTER TABLE pos.promotions ENABLE ROW LEVEL SECURITY;
ALTER TABLE pos.sale_promotions ENABLE ROW LEVEL SECURITY;

-- Checkout reads the active offers with sales.write; managers read all.
CREATE POLICY promotions_read ON pos.promotions FOR SELECT TO pos_runtime
    USING (pos.has_business_permission(business_id, 'sales.write')
        OR pos.has_business_permission(business_id, 'promotions.manage'));
CREATE POLICY promotions_insert ON pos.promotions FOR INSERT TO pos_runtime
    WITH CHECK (pos.has_business_permission(business_id, 'promotions.manage')
        AND created_by = pos.context_user_id());
CREATE POLICY promotions_update ON pos.promotions FOR UPDATE TO pos_runtime
    USING (pos.has_business_permission(business_id, 'promotions.manage'))
    WITH CHECK (pos.has_business_permission(business_id, 'promotions.manage'));
CREATE POLICY promotions_delete ON pos.promotions FOR DELETE TO pos_runtime
    USING (pos.has_business_permission(business_id, 'promotions.manage'));

CREATE POLICY sale_promotions_read ON pos.sale_promotions FOR SELECT TO pos_runtime
    USING (pos.has_business_permission(business_id, 'sales.read')
        OR pos.has_business_permission(business_id, 'sales.write'));
CREATE POLICY sale_promotions_insert ON pos.sale_promotions FOR INSERT TO pos_runtime
    WITH CHECK (pos.has_business_permission(business_id, 'sales.write'));

GRANT SELECT, DELETE ON pos.promotions TO pos_runtime;
GRANT INSERT (business_id, name, kind, scope, category_id, product_id, percent_bps,
    amount_minor, buy_quantity, get_quantity, min_subtotal_minor, starts_at, ends_at,
    is_active, created_by) ON pos.promotions TO pos_runtime;
GRANT UPDATE (name, kind, scope, category_id, product_id, percent_bps, amount_minor,
    buy_quantity, get_quantity, min_subtotal_minor, starts_at, ends_at, is_active, updated_at)
    ON pos.promotions TO pos_runtime;
GRANT SELECT, INSERT ON pos.sale_promotions TO pos_runtime;

-- The deferred sale-completeness check (0005) must count the promotion
-- discount in the subtotal equation and require the snapshot rows to add up
-- to it, so a promoted sale can neither commit unbalanced nor lose the
-- record of which offers applied.
CREATE OR REPLACE FUNCTION pos.ensure_complete_sale(target_business uuid, target_sale uuid) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, pos, pg_temp AS $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM sales AS sale
        JOIN journal_entries AS entry ON (entry.business_id, entry.source_sale_id) = (sale.business_id, sale.id)
        WHERE (sale.business_id, sale.id) = (target_business, target_sale)
            AND sale.total_minor::numeric - sale.tax_minor + sale.discount_minor + sale.promotion_discount_minor =
                (SELECT sum(item.total_minor) FROM sale_items AS item
                WHERE (item.business_id, item.sale_id) = (target_business, target_sale))
            AND sale.promotion_discount_minor = COALESCE(
                (SELECT sum(applied.discount_minor) FROM sale_promotions AS applied
                WHERE (applied.business_id, applied.sale_id) = (target_business, target_sale)), 0)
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

-- Partial returns prorate the manual and promotion discounts together so a
-- returned promoted item refunds what was actually paid for it. This is the
-- 0016 quote body (renamed internal in 0017) with only the discount math
-- widened; the recorded return discount is the combined share.
CREATE OR REPLACE FUNCTION pos.quote_partial_return_internal(scope_id uuid, original_sale uuid, requested jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pos, pg_temp AS $$
DECLARE
    sale sales%ROWTYPE;
    line record;
    sold sale_items%ROWTYPE;
    used numeric;
    tag record;
    tag_available numeric;
    tracked numeric;
    untracked_available numeric;
    returned_lines jsonb := '[]';
    paid_lines jsonb := '[]';
    return_count int;
    prior_subtotal bigint;
    prior_discount bigint;
    prior_tax bigint;
    prior_quantity numeric;
    subtotal bigint := 0;
    discount bigint;
    tax bigint;
    total bigint;
    original_subtotal numeric;
    remaining bigint;
    tender record;
    portion bigint;
BEGIN
    IF NOT COALESCE(has_business_permission(scope_id, 'sales.return'), false) THEN
        RAISE EXCEPTION 'Sale return permission required' USING ERRCODE = '42501';
    END IF;
    SELECT * INTO sale FROM sales WHERE (business_id, id) = (scope_id, original_sale);
    IF NOT FOUND THEN RAISE EXCEPTION 'Sale not found' USING ERRCODE = 'P0002'; END IF;
    IF EXISTS (SELECT 1 FROM sale_returns WHERE (business_id, sale_id) = (scope_id, original_sale) AND closes_sale) THEN
        RAISE EXCEPTION 'Sale already returned' USING ERRCODE = 'P0431';
    END IF;
    IF jsonb_typeof(requested) IS DISTINCT FROM 'array' OR jsonb_array_length(requested) NOT BETWEEN 1 AND 100 THEN
        RAISE EXCEPTION 'Select items to return' USING ERRCODE = 'P0432';
    END IF;
    IF EXISTS (SELECT 1 FROM jsonb_to_recordset(requested) AS x(product uuid) GROUP BY product HAVING count(*) <> 1) THEN
        RAISE EXCEPTION 'Duplicate return item' USING ERRCODE = 'P0432';
    END IF;
    SELECT count(*), COALESCE(sum(subtotal_minor), 0), COALESCE(sum(discount_minor), 0), COALESCE(sum(tax_minor), 0)
    INTO return_count, prior_subtotal, prior_discount, prior_tax
    FROM sale_returns WHERE (business_id, sale_id) = (scope_id, original_sale);
    SELECT COALESCE(sum(m.quantity_delta), 0) INTO prior_quantity
    FROM sale_returns r JOIN inventory_movements m ON (m.business_id, m.sale_return_id) = (r.business_id, r.id)
    WHERE (r.business_id, r.sale_id) = (scope_id, original_sale);

    FOR line IN SELECT * FROM jsonb_to_recordset(requested) AS x(product uuid, quantity numeric, tags jsonb) ORDER BY product
    LOOP
        SELECT * INTO sold FROM sale_items WHERE (business_id, sale_id, product_id) = (scope_id, original_sale, line.product);
        IF NOT FOUND OR line.quantity IS NULL OR line.quantity <= 0 OR scale(line.quantity) > 3
           OR jsonb_typeof(line.tags) IS DISTINCT FROM 'array' THEN
            RAISE EXCEPTION 'Invalid return item' USING ERRCODE = 'P0432';
        END IF;
        IF NOT EXISTS (SELECT 1 FROM products WHERE (business_id, id) = (scope_id, line.product) AND status = 'active') THEN
            RAISE EXCEPTION 'An item is archived' USING ERRCODE = 'P0433';
        END IF;
        SELECT COALESCE(sum(m.quantity_delta), 0) INTO used
        FROM sale_returns r JOIN inventory_movements m ON (m.business_id, m.sale_return_id) = (r.business_id, r.id)
        WHERE (r.business_id, r.sale_id, m.product_id) = (scope_id, original_sale, line.product);
        IF line.quantity > sold.quantity - used THEN
            RAISE EXCEPTION 'Return quantity exceeds the remaining quantity' USING ERRCODE = 'P0432';
        END IF;
        IF EXISTS (SELECT 1 FROM jsonb_to_recordset(line.tags) AS x(tag uuid) GROUP BY x.tag HAVING count(*) <> 1) THEN
            RAISE EXCEPTION 'Duplicate return tag' USING ERRCODE = 'P0434';
        END IF;

        SELECT sold.quantity - used + COALESCE((
            SELECT sum(a.quantity_delta) FROM inventory_movements m
            JOIN stock_tag_movements a ON (a.business_id, a.movement_id) = (m.business_id, m.id)
            WHERE (m.business_id, m.sale_id, m.product_id) = (scope_id, original_sale, line.product)
        ), 0) + COALESCE((
            SELECT sum(a.quantity_delta) FROM sale_returns r
            JOIN inventory_movements m ON (m.business_id, m.sale_return_id) = (r.business_id, r.id)
            JOIN stock_tag_movements a ON (a.business_id, a.movement_id) = (m.business_id, m.id)
            WHERE (r.business_id, r.sale_id, m.product_id) = (scope_id, original_sale, line.product)
        ), 0) INTO untracked_available;
        tracked := 0;
        FOR tag IN SELECT * FROM jsonb_to_recordset(line.tags) AS x(tag uuid, quantity numeric)
        LOOP
            SELECT -a.quantity_delta - COALESCE((
                SELECT sum(back.quantity_delta) FROM sale_returns r
                JOIN inventory_movements move ON (move.business_id, move.sale_return_id) = (r.business_id, r.id)
                JOIN stock_tag_movements back ON (back.business_id, back.movement_id) = (move.business_id, move.id)
                WHERE (r.business_id, r.sale_id, back.tag_id) = (scope_id, original_sale, tag.tag)
            ), 0) INTO tag_available
            FROM inventory_movements m JOIN stock_tag_movements a ON (a.business_id, a.movement_id) = (m.business_id, m.id)
            WHERE (m.business_id, m.sale_id, m.product_id, a.tag_id) = (scope_id, original_sale, line.product, tag.tag);
            IF NOT FOUND OR tag.quantity IS NULL OR tag.quantity <= 0 OR scale(tag.quantity) > 3 OR tag.quantity > tag_available THEN
                RAISE EXCEPTION 'Invalid batch or serial quantity' USING ERRCODE = 'P0434';
            END IF;
            IF EXISTS (SELECT 1 FROM stock_tags t
                WHERE (t.business_id, t.id) = (scope_id, tag.tag) AND t.kind = 'serial' AND (
                    tag.quantity <> 1 OR EXISTS (SELECT 1 FROM stock_tag_balances b
                        WHERE (b.business_id, b.tag_id) = (scope_id, tag.tag) AND b.quantity > 0))) THEN
                RAISE EXCEPTION 'Serial is already in stock or its quantity is invalid' USING ERRCODE = 'P0434';
            END IF;
            tracked := tracked + tag.quantity;
        END LOOP;
        IF tracked > line.quantity OR line.quantity - tracked > untracked_available THEN
            RAISE EXCEPTION 'Select the original batch or serial for the returned units' USING ERRCODE = 'P0434';
        END IF;
        subtotal := subtotal + round(sold.total_minor::numeric * (used + line.quantity) / sold.quantity)
            - round(sold.total_minor::numeric * used / sold.quantity);
        returned_lines := returned_lines || jsonb_build_array(jsonb_build_object('product', line.product, 'quantity', line.quantity,
            'tags', line.tags, 'unitCost', sold.unit_cost_minor::text, 'cost', (
                round(sold.cost_total_minor::numeric * (used + line.quantity) / sold.quantity)
                - round(sold.cost_total_minor::numeric * used / sold.quantity)
            )::text));
        prior_quantity := prior_quantity + line.quantity;
    END LOOP;

    -- Manual and promotion discounts prorate together (0055): the recorded
    -- return discount is their combined share, so refunds net exactly.
    original_subtotal := sale.total_minor::numeric - sale.tax_minor + sale.discount_minor + sale.promotion_discount_minor;
    discount := round((sale.discount_minor + sale.promotion_discount_minor)::numeric * (prior_subtotal + subtotal) / original_subtotal) - prior_discount;
    tax := round(sale.tax_minor::numeric * (prior_subtotal + subtotal - prior_discount - discount)
        / (original_subtotal - sale.discount_minor - sale.promotion_discount_minor)) - prior_tax;
    total := subtotal - discount + tax;
    remaining := total;
    FOR tender IN SELECT p.id, p.method, p.reference AS original_reference, p.amount_minor - COALESCE((
        SELECT sum(COALESCE(r.amount_minor, p.amount_minor))
        FROM sale_return_payments r WHERE (r.business_id, r.payment_id) = (p.business_id, p.id)
    ), 0) AS available FROM sale_payments p
    WHERE (p.business_id, p.sale_id) = (scope_id, original_sale)
    ORDER BY CASE p.method WHEN 'cash' THEN 0 WHEN 'card' THEN 1 ELSE 2 END, p.reference COLLATE "C", p.id
    LOOP
        EXIT WHEN remaining = 0;
        portion := LEAST(remaining, tender.available);
        IF portion <= 0 THEN CONTINUE; END IF;
        paid_lines := paid_lines || jsonb_build_array(jsonb_build_object('id', tender.id, 'method', tender.method,
            'amount', portion::text, 'reference', tender.original_reference));
        remaining := remaining - portion;
    END LOOP;
    IF remaining <> 0 THEN RAISE EXCEPTION 'Return does not reconcile to original tenders' USING ERRCODE = '23514'; END IF;
    RETURN jsonb_build_object('version', return_count, 'subtotal', subtotal::text, 'discount', discount::text, 'tax', tax::text,
        'total', total::text, 'items', returned_lines, 'refunds', paid_lines,
        'closesSale', prior_quantity = (SELECT sum(quantity) FROM sale_items WHERE (business_id, sale_id) = (scope_id, original_sale)));
END;
$$;
