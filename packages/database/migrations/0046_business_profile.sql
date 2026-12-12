SET LOCAL search_path = pg_catalog, pos, pg_temp;

-- Business Profile settings (Retail v1 T1.2): the profile fields captured at
-- onboarding become editable after onboarding. Currency stays fixed because
-- stored minor units would otherwise change meaning; industry stays with the
-- Industry Modules screen. profile_version gives the same optimistic
-- concurrency the industry configuration uses.
ALTER TABLE businesses ADD COLUMN profile_version integer NOT NULL DEFAULT 0 CHECK (profile_version >= 0);

GRANT UPDATE (name, country, time_zone, address, phone, email, tax_number, invoice_prefix,
    profile_version, updated_at) ON businesses TO pos_runtime;

-- The checkout-tax update policy from 0005 already restricts row updates to
-- settings.manage; rename it now that it also covers profile and receipt
-- settings columns granted by later migrations.
DROP POLICY businesses_tax_update ON businesses;
CREATE POLICY businesses_settings_update ON businesses FOR UPDATE TO pos_runtime
    USING (pos.has_business_permission(id, 'settings.manage'))
    WITH CHECK (pos.has_business_permission(id, 'settings.manage'));
