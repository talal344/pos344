SET LOCAL search_path = pg_catalog, pos, pg_temp;

-- Payment Methods settings (Retail v1 T1.2): which checkout tenders a
-- business accepts. Cash is always enabled because offline checkout is
-- cash-only; disabling it would strand offline sales at synchronization.
-- Card, bank transfer and on-account can be turned off. Enforcement is in
-- the sale_payments insert policy, so every sale path (online, offline
-- replay, restaurant checkout) is covered; returns refund to the original
-- tender and do not insert sale_payments, so they are unaffected.
CREATE TABLE pos.business_payment_methods (
    business_id uuid NOT NULL REFERENCES businesses(id),
    method text NOT NULL CHECK (method IN ('cash', 'card', 'bank_transfer', 'on_account')),
    enabled boolean NOT NULL DEFAULT true,
    PRIMARY KEY (business_id, method),
    CHECK (method <> 'cash' OR enabled)
);

INSERT INTO pos.business_payment_methods (business_id, method)
SELECT businesses.id, methods.method FROM businesses
CROSS JOIN unnest(ARRAY['cash', 'card', 'bank_transfer', 'on_account']) AS methods(method);

CREATE FUNCTION pos.create_business_payment_methods() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, pos, pg_temp AS $$
BEGIN
    INSERT INTO pos.business_payment_methods (business_id, method)
    SELECT NEW.id, method FROM unnest(ARRAY['cash', 'card', 'bank_transfer', 'on_account']) AS methods(method);
    RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION create_business_payment_methods() FROM PUBLIC;
CREATE TRIGGER business_payment_methods_seed AFTER INSERT ON businesses
FOR EACH ROW EXECUTE FUNCTION create_business_payment_methods();

ALTER TABLE pos.business_payment_methods ENABLE ROW LEVEL SECURITY;
CREATE POLICY payment_methods_read ON pos.business_payment_methods FOR SELECT TO pos_runtime USING (
    pos.has_membership(business_id)
    AND (pos.context_business_id() IS NULL OR business_id = pos.context_business_id())
);
CREATE POLICY payment_methods_update ON pos.business_payment_methods FOR UPDATE TO pos_runtime
    USING (pos.has_business_permission(business_id, 'settings.manage'))
    WITH CHECK (pos.has_business_permission(business_id, 'settings.manage'));
GRANT SELECT ON pos.business_payment_methods TO pos_runtime;
GRANT UPDATE (enabled) ON pos.business_payment_methods TO pos_runtime;

CREATE FUNCTION pos.payment_method_enabled(target_business uuid, target_method text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pos, pg_temp AS $$
    SELECT COALESCE((
        SELECT enabled FROM business_payment_methods
        WHERE business_id = target_business AND method = target_method
    ), true)
$$;
REVOKE ALL ON FUNCTION payment_method_enabled(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION payment_method_enabled(uuid, text) TO pos_runtime;

ALTER POLICY sale_payments_insert ON sale_payments WITH CHECK (
    pos.has_business_permission(business_id, 'sales.write')
    AND pos.payment_method_enabled(business_id, method)
    AND (method <> 'on_account' OR (pos.has_business_permission(business_id, 'accounting.write') AND EXISTS (
        SELECT 1 FROM sales WHERE (sales.business_id, sales.id) = (sale_payments.business_id, sale_payments.sale_id)
          AND customer_id IS NOT NULL AND cashier_id = pos.context_user_id()
    )))
);
