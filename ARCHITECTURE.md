# POS Pro architecture

POS Pro is a pnpm and Turborepo workspace. The React client supplies the workspace for the browser, Electron, and Android. A NestJS REST API is the business boundary, Supabase Auth is the identity authority, and PostgreSQL is the system of record. Installed clients package the shared workspace with platform-specific adapters.

## Identity and ownership

Supabase issues user sessions and verifies email. The API resolves the bearer token with Supabase and derives the acting user from its response. Business selection identifies the requested scope. PostgreSQL checks membership, persistent role assignments and permissions. The API uses a dedicated login role with no RLS bypass, scopes every business transaction to an authenticated user and a business, and uses composite foreign keys so related rows cannot cross businesses. Transaction-local context prevents pooled connections from carrying scope into a later request. Migration and seed privileges are separate from runtime privileges.

Platform administration uses a separate browser route and an operator-managed allowlist of verified Auth user IDs. Restricted database functions return business subscription metadata and audit history. Tenant operations continue to require business membership and permissions. Subscription changes use optimistic versions and write the audit event in the same transaction.

Support cases give managers with `settings.manage` an in-app conversation with platform administrators. The platform scope exposes the case and its business name. Operational data still requires tenant membership. Each reply, resolution and reopening increments the version and appends an event in the same transaction. Client-generated request IDs allow safe retries.

## Data and APIs

Feature modules own validation and application rules. SQL is parameterized through node-postgres so permission evaluation, locking, row-level security and transaction order are explicit. The catalog uses paginated queries and optimistic record versions. PostgreSQL uses precise decimal values for monetary quantities. Transport contracts carry decimals as strings. See [database schema](DATABASE_SCHEMA.md) and [API documentation](API_DOCUMENTATION.md).

Sales Forecast reads the dashboard's branch-scoped net-revenue series for the 28 completed business-local dates. Each estimate averages the same weekday over those four weeks. The forecast requires an existing sale on or before the first date in the window and sales on at least seven dates in the window. The API computes estimates using integer minor units. The workspace displays estimates alongside actuals and makes exact daily values available in tables.

The custom sales report and transaction feed use one read model over posted sales and returns. The report groups exact amounts by a user-selected period or branch. The feed orders events by UTC timestamp, event type and record ID. It supplies financial amounts to an authorized importer without customer or tender reference fields.

Payment Method Reports use the same business-local sales and return events to summarize posted tender lines. Split payments and partial refunds contribute their exact recorded amounts. Tenant and sales permissions govern access, and the report exposes aggregate amounts by method with date and branch filters.

## Checkout and synchronization

A sale has a client-generated command ID and a separate canonical receipt ID. The server owns pricing, stock validation, numbering, accounting, and final acceptance. It handles retries using a unique business-scoped command ID and rejects attempts to reuse an ID with a different payload. Sale, stock, payment and journal writes share one database transaction. Card and bank transfer checkout record externally confirmed payments. The browser requires a connection to initiate noncash checkout and can retry an already submitted command after an interruption. The outbox retains a command until an authenticated server acknowledgement, isolates local data by API origin, user and business, and keeps rejected commands available for review. Device authorization and an offline lease are separate from transport retries. Each planned action is recorded in [the roadmap](ROADMAP.md).

Checkout locks the selected business rate against concurrent settings changes while posting. The browser keeps the accepted rate and fixed discount in the queued request. Replaying a completed command returns its historical receipt, while posting a queued sale at a stale rate sends it to review. Tax is calculated once on the discounted subtotal, and revenue reporting excludes tax.

Split checkout records each tender and reference in the same sale transaction. PostgreSQL checks that payment rows sum to the sale total and that each tender account receives its corresponding debit. The outbox checks the complete payment breakdown before acknowledging a queued command. Single-payment commands retain their original retry identity.

An outbox acknowledgement saves the server's receipt ID, invoice number, and synchronization time in the same IndexedDB transaction that removes the command. The browser retains the latest 20 receipt references per API, user, and business. The synchronization dialog opens the official receipt through the existing authenticated sales endpoint with `sales.read`. A rejected command retains the original checkout and the server's reason for review.

An approved browser keeps a non-extractable P-256 device key in IndexedDB. The server signs the selected warehouse's checkout snapshot and lease. The browser verifies the signed snapshot at restart and exposes walk-in cash checkout for that warehouse until the lease expires. The outbox retains each signed cash command for authenticated replay. The server verifies the device key, membership, lease, warehouse, and signature, then applies ordinary pricing, stock, tax and idempotency checks. Managers record a disposition for rejected commands, and the cashier's queue retains the original command and resolution. The server locks resolved command IDs against later posting.

Checkout reads and locks the subscription for each new sale. A paused or expired subscription blocks new postings. The Standard plan allows connected checkout, and the Offline checkout plan adds signed offline leases and replay. Existing receipts, idempotent acknowledgements and correction workflows remain available. A new offline lease ends by the earliest of eight hours, business-local midnight, or subscription expiry.

Restaurant tables belong to a branch. Each table can hold one open order in a warehouse from that branch. Holding an order saves its SKU quantities and revision. Inventory remains available until checkout. Connected table checkout uses the ordinary pricing, tender, stock and journal rules. Before commit, PostgreSQL checks that the order revision and line quantities match the receipt and links the sale to the table order. Concurrent edits and cancellations use the same version check. The table list can reopen the last paid receipt after a reconnect.

Table positions belong to a dining area within the branch. A table transfer advances the order revision and retains the warehouse. Kitchen dispatch captures an exact order revision at one station. Editing, moving, or canceling the order updates outstanding tickets in the same database transaction. A revised ticket shows quantities from the prior dispatch for comparison. Payment settles the financial order while kitchen staff continue preparing its food.

Receipt email requires an authorized cashier to confirm the recipient. The API saves the delivery request and stable provider key before making the external call. It stores provider acceptance and an audit entry in a separate transaction. A transport retry uses the same request and payload within the provider's idempotency window. Receipt delivery leaves checkout and accounting independent.

## Interface

The shared interface uses a single horizontal menu, a quick-access strip, working tabs and a status bar. Module controls depend on server-granted permissions. Workspace state is keyed by identity and business context. Consult [the design system](DESIGN_SYSTEM.md) for interaction and styling patterns.

The workspace navigation catalog defines the requested hierarchy and registers working destinations with icons, routes, permissions, industry rules, entitlements and shortcuts. The same access check applies to menu actions, quick access, search, keyboard shortcuts and restored tabs. Destination URLs select a workspace tab through `/?view=`. Workflows that still need implementation are tracked as pending catalog entries and omitted from runtime menus. API permissions and tenant-scoped database access remain authoritative.

PostgreSQL stores the available industry presets and module codes. A workspace profile identifies enabled modules and the existing navigation registry uses those codes to expose working industry destinations. Business settings changes use a revision. Database guards coordinate changes with new dependencies such as an open restaurant order or warranty claim. Historical records remain in the business after an industry change.

The Electron desktop shell bundles the same compiled workspace under a dedicated application origin. Its sandboxed renderer uses a context-isolated preload to access printing and checkout storage. The main process checks the sender's window, top frame and origin. It stores pending checkout commands, recent receipt references and review decisions in SQLite within the desktop profile. Importing the previous IndexedDB queue and marking the scope imported share one transaction. Acknowledging a receipt and removing its command also share one transaction. The desktop renderer retains the shared checkout transport and keeps its device key in Web Crypto storage. The browser workspace uses IndexedDB for its queue and continues to use its own print dialog.

The Windows x64 NSIS installer contains the Electron runtime, bundled renderer, sandboxed preload and bundled main process. Preview and signed release installations have separate identities and user profiles. Signed Windows builds carry the release HTTPS feed and expected certificate subject. The main process checks for newer versions from that feed, verifies downloaded installers with Windows Authenticode, and checks the publisher again before starting a user-requested update. An update preserves the installed profile and its SQLite queue.

The Android app bundles the workspace with Capacitor on the local origin `https://pos-pro.android.invalid`. Web assets are loaded from the app package. Supabase session storage uses AES-GCM with an Android Keystore key. Checkout uses the shared product search and accepts camera scan results from the native scanner. The offline catalog remains in IndexedDB. A native SQLite snapshot keeps each checkout scope's commands and receipt references under one revision. The bridge compares revisions before replacing a snapshot, so concurrent queue events can retry without overwriting each other. The first SQLite commit imports existing WebView checkout data.

Android builds with an HTTPS App Link callback can request account confirmation and password recovery. The native bridge checks the configured host and path, then passes the authorization code to the shared Supabase PKCE client. The requesting installation holds the encrypted verifier. The browser fallback removes the callback parameters and tells the reader to open the link on the Android device.

Android sale and return receipts use the amounts already returned by the API. The app lists paired Bluetooth Classic devices after the operator grants access. After the operator chooses a printer and paper width, the native adapter rasterizes the receipt and sends it over the printer's paired RFCOMM connection. Printing has no effect on posting or synchronization.

## Purchasing and inventory

Purchase orders reserve no stock. Only posted goods received notes change inventory. Receiving holds a lock on its order, and checkout and posting share business-scoped product locks. Warehouse balances carry weighted-average inventory value. Batches and serials identify physical stock and expire on business-local dates. Transfers preserve that identity and value, and checkout automatically allocates eligible tracked stock. The stock valuation view compares warehouse movements and balances and reconciles the business-wide Inventory account.

Clothing businesses can group SKUs by apparel style and size/color. Creating a variant creates and links an ordinary product in one transaction. A variant uses its own SKU, barcode, price and warehouse balances, so sales, offline catalog preparation and stock movements use the existing product identity. The apparel view reads physical stock from the selected warehouse.

Apparel style metadata uses an expected version on updates. Linking an existing product preserves its SKU and inventory. Multi-variant creation uses the same catalog checks in one transaction for the whole batch.

An electronics product can carry a warranty duration in days. When checkout posts a serial allocation, PostgreSQL saves that duration and the business-local receipt date in the same transaction as the sale. A scoped lookup follows the original serial allocation to the sale receipt and its matching return. A partial return changes the status of the serials it restores. A resale can record a new warranty for the same serial.

Warranty claim intake shares the original sale's return lock and checks the saved term and the selected serial's return status. A claim stays linked to the original stock allocation and records each service transition with a note and actor. Repair history and financial returns are separate workflows.

## Sale returns

An authorized database transaction restores returned quantities and tracked stock to the original warehouse, with journal amounts derived from the original sale. Partial returns allocate revenue, discounts, tax and carrying value on cumulative quantities to reconcile the final return exactly. The posting checks the quote version and remaining quantities under a sale lock. External refunds carry their own references. Credit-sale returns apply to the outstanding receivable. Dashboard revenue applies each return on its posting date.

Connected checkout for a recipe item uses available prepared stock first. PostgreSQL prepares the remaining whole items against the current recipe revision, consuming unexpired batch or untracked ingredients under the normal product locks. The ingredient issue and prepared item movements transfer the exact carrying value within the Inventory account. The sale then posts ordinary stock and cost-of-goods lines. Preparation and the sale commit together. A return restores the prepared item through the standard return workflow. The offline catalog excludes active recipe items until its synchronization model can account for shared ingredient availability.

Standalone production plans record a date, a target quantity and the reviewed recipe version for one warehouse. Posting consumes the ingredients for the planned quantity and moves their exact carrying value into the actual positive whole-unit yield. The ingredient issue, finished stock receipt and posted order commit together. Checkout uses that prepared stock before making any additional units. Plans leave inventory available to other operations until posting and cancellation preserves the plan history.

## Accounting

Supplier invoices match received notes from one supplier and transfer their posted value from Goods Received Not Invoiced to Accounts Payable. Customer credit sales post to Accounts Receivable. Settlements and reversals have their own immutable journals linked to the invoice or original payment. Cash register shifts associate posted sale and return journals with the cashier's open drawer. Financial statements aggregate journal debits and credits in the business time zone. Period closing serializes with posting and prevents changes to closed journal dates.

Journal Entries and General Ledger drill into the posted account lines. PostgreSQL computes each account's opening balance from earlier postings and its running balance in chronological order before paging. Cashbook uses the same query for Cash account `1000`. Restricted readers check the accounting grant in PostgreSQL and consume the same posted journal data as financial statements.

Manual journals post balanced debit and credit lines on an open business-local date. The API and PostgreSQL require accounting read and write grants. The chart distinguishes accounts that accept manual postings from accounts maintained by operational workflows. A posting, its account lines and its audit entry commit together. One linked reversal can swap the original debit and credit lines on an eligible date. The original posting date and the actual recording timestamp are saved separately.

Bank reconciliation matches posted Bank Transfers account `1020` movements to statement balances entered by the operator. The first statement sets an opening balance and the earliest eligible posting date. Later statements use consecutive dates, carry forward the ending balance and can match earlier uncleared movements. PostgreSQL serializes statement changes per business and records exact matched amounts. The latest statement can be reopened with a reason, restoring its movements to the available list and retaining the original evidence.

Drawer transfers represent physical movements to or from the reserve. PostgreSQL posts an immutable transfer, an audit record and a balanced journal between Cash `1000` and Cash Drawer Transfer Clearing `1005` in one transaction. A reversal records the opposite direction for the original amount. Transfer posting and register closing use the same lock as sales and returns, so the recorded closing count includes every transfer that committed to the shift.

Cash Reserve Reconciliation tracks one physical reserve per branch. The first count sets opening cash. New drawer transfers link to that count and advance the branch reserve revision in the posting transaction. Each subsequent count verifies the reviewed revision, stores expected and counted cash, and uses the new physical count as the next opening balance. Variances require a reason. The count and audit event commit together. Drawer transfers and reversals supply the ledger entries, while reserve counts record physical observations.
