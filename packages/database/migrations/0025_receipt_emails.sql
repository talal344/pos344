CREATE TABLE pos.receipt_emails (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id uuid NOT NULL,
    sale_id uuid NOT NULL,
    recipient text NOT NULL CHECK (length(recipient) BETWEEN 3 AND 254 AND recipient = btrim(recipient)),
    sender text NOT NULL CHECK (length(sender) BETWEEN 3 AND 254),
    subject text NOT NULL,
    body text NOT NULL,
    created_by uuid NOT NULL REFERENCES pos.users(id),
    created_at timestamptz NOT NULL DEFAULT now(),
    provider_id text CHECK (length(provider_id) BETWEEN 1 AND 128),
    accepted_at timestamptz,
    UNIQUE (business_id, sale_id, recipient),
    FOREIGN KEY (business_id, sale_id) REFERENCES pos.sales(business_id, id),
    CHECK ((provider_id IS NULL) = (accepted_at IS NULL))
);

ALTER TABLE pos.receipt_emails ENABLE ROW LEVEL SECURITY;
CREATE POLICY receipt_email_read ON pos.receipt_emails FOR SELECT TO pos_runtime USING (
    pos.has_business_permission(business_id, 'sales.read') AND pos.has_business_permission(business_id, 'sales.write')
);
CREATE POLICY receipt_email_insert ON pos.receipt_emails FOR INSERT TO pos_runtime WITH CHECK (
    pos.has_business_permission(business_id, 'sales.read') AND pos.has_business_permission(business_id, 'sales.write')
    AND created_by = pos.context_user_id()
);
CREATE POLICY receipt_email_accept ON pos.receipt_emails FOR UPDATE TO pos_runtime
    USING (provider_id IS NULL AND pos.has_business_permission(business_id, 'sales.read')
        AND pos.has_business_permission(business_id, 'sales.write'))
    WITH CHECK (provider_id IS NOT NULL AND pos.has_business_permission(business_id, 'sales.read')
        AND pos.has_business_permission(business_id, 'sales.write'));

GRANT SELECT ON pos.receipt_emails TO pos_runtime;
GRANT INSERT (business_id, sale_id, recipient, sender, subject, body, created_by),
    UPDATE (provider_id, accepted_at) ON pos.receipt_emails TO pos_runtime;
