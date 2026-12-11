SET LOCAL search_path = pg_catalog, pos, pg_temp;

-- Invoice and Receipt Settings (Retail v1 T1.2). Only fields with a real
-- consumer are stored: header/footer text and the contact block render on the
-- sale and return receipts and in the receipt email; the paper width is the
-- Android Bluetooth printer default. There is no logo storage in the product
-- yet, so no logo setting is invented here.
ALTER TABLE businesses
    ADD COLUMN receipt_header text CHECK (receipt_header IS NULL OR length(btrim(receipt_header)) BETWEEN 1 AND 200),
    ADD COLUMN receipt_footer text CHECK (receipt_footer IS NULL OR length(btrim(receipt_footer)) BETWEEN 1 AND 500),
    ADD COLUMN receipt_show_contact boolean NOT NULL DEFAULT false,
    ADD COLUMN receipt_paper_width smallint NOT NULL DEFAULT 58 CHECK (receipt_paper_width IN (58, 80)),
    ADD COLUMN receipt_version integer NOT NULL DEFAULT 0 CHECK (receipt_version >= 0);

GRANT UPDATE (receipt_header, receipt_footer, receipt_show_contact, receipt_paper_width,
    receipt_version, updated_at) ON businesses TO pos_runtime;
