# Database schema

PostgreSQL is the source of truth. The `pos` schema keeps business tables outside the default Supabase Data API schema. Supabase Auth supplies the UUIDs used in `pos.users`. Application queries run under the `pos_runtime` role, which owns no tables and cannot bypass row-level security. Migrations and local demo seed data use a separate connection.

## Foundation and first sales workflow

| Area | Relations | Invariants |
| --- | --- | --- |
| Identity and tenancy | `users`, `organizations`, `businesses`, `business_memberships`, `roles`, `role_permissions` | Identity comes from Supabase Auth. Membership gates business access and grants permissions through one role per user and business. |
| Locations | `branches`, `warehouses` | Composite foreign keys bind warehouses to a branch in the same business. |
| Product catalog | `categories`, `brands`, `units`, `products` | Products retain their stable identity after archival. Names, SKUs and barcodes are scoped as appropriate to the business. Every write advances the record version. |
| Stock | `inventory_balances`, `inventory_movements` | A balance is keyed by business, warehouse and product. Quantities and carrying values stay nonnegative. Immutable movements explain each receipt or sale. |
| Sales | `sale_counters`, `sales`, `sale_items`, `sale_payments` | A locked business counter allocates sale numbers. A unique client transaction UUID per business prevents duplicates, and the request hash detects incompatible retries. A deferred constraint requires matching items, payment, stock movements and a journal entry before commit. |
| General ledger | `chart_of_accounts`, `journal_entries`, `journal_entry_lines` | Each posting identifies its source sale or stock receipt. Deferred constraints reject unbalanced or materially empty journals at commit. |
| Audit | `audit_logs` | Records carry business and actor identifiers. Runtime access is append-only for authorized business contexts. |

Identifiers are UUIDs. Currency amounts are integer minor units and quantity is `numeric(18,3)`. The initial PKR workflow assumes a currency exponent of two. The ledger tracks a balance's carrying value in minor units so that the last sale can consume its full remaining value. Dates are stored as `timestamptz` and displayed in the configured business time zone. Composite business-scoped foreign keys prevent cross-business references even when a record UUID is known.

An API request must verify the Supabase Auth identity before opening a database transaction. The transaction sets `pos.user_id` and, for a business request, `pos.business_id` with transaction-local settings. Policies require active membership and a matching business for operational records. Before the user selects a business, membership policies expose active businesses and their location and role metadata. API permissions narrow actions within the business, and database write policies enforce the product, inventory and sales permissions. Onboarding uses a restricted function to create the business, default branch, warehouse, roles, accounts, and owner membership atomically.

The opt-in demo seed initializes three independent organizations, seven branches and warehouses, and 500 products. The demo owner can switch among those businesses. The cashier belongs to Northstar Retail. Thirty days of sample sales consume inventory and post cash, revenue, inventory and cost of goods sold to the ledger. Opening stock posts to inventory and opening equity.

Migration `0002_catalog_management.sql` adds a version and update timestamp to existing categories, brands, and units without replacing their IDs. Each existing row starts at version 1. New rows created by the API record their creator. The runtime role can insert and edit these records with `products.write`. It can update catalog names and unit abbreviations but cannot move an entry between businesses. Renames preserve product references.

## Planned schema extensions

| Milestone | Relations to add or extend |
| --- | --- |
| Catalog and inventory | Variants, additional barcodes, pictures, subcategories, conversions, price lists, batches, serials, stock counts, adjustments, transfers and reservations |
| Sales and purchases | Sales orders, quotations, held sales, delivery notes, returns, refunds, purchase orders, receipts, supplier invoices, payments and credits |
| Contacts and accounting | Customers, suppliers, groups, loyalty, expenses, income, cash registers, shifts, bank reconciliation, fiscal periods and payment settings |
| Synchronization | Devices, permission leases, incremental events, checkpoints and manager-reviewed conflicts |
| Platform and operations | Plans, entitlements, licenses, subscription and merchant records, notifications, backup metadata, support and feature settings |
| HR | Employees, departments, designations, attendance, shifts, payroll, leave and commissions |

The migration is the canonical schema. Add a forward migration for every database change and document backfill, locking and rollback implications. Financial corrections will use reversal postings, and transaction history will stay available for reconciliation.
