SET LOCAL search_path = pg_catalog, pos, pg_temp;

-- Branch Management (Retail v1 T1.2). Branches gain address and phone for
-- receipts and administration. There is deliberately no activate/deactivate
-- flag: the model has no branch-status concept, and inventing one without
-- enforcing it across checkout, registers and offline devices would be a
-- dead setting. Creating a branch also creates its first warehouse in the
-- same API transaction, mirroring onboarding, so a new branch is usable
-- immediately.
ALTER TABLE branches
    ADD COLUMN address text CHECK (address IS NULL OR length(btrim(address)) BETWEEN 1 AND 500),
    ADD COLUMN phone text CHECK (phone IS NULL OR length(btrim(phone)) BETWEEN 1 AND 40);

CREATE POLICY branch_create ON branches FOR INSERT TO pos_runtime
    WITH CHECK (pos.has_business_permission(business_id, 'settings.manage'));
CREATE POLICY branch_update ON branches FOR UPDATE TO pos_runtime
    USING (pos.has_business_permission(business_id, 'settings.manage'))
    WITH CHECK (pos.has_business_permission(business_id, 'settings.manage'));
GRANT INSERT ON branches TO pos_runtime;
GRANT UPDATE (name, code, address, phone) ON branches TO pos_runtime;
