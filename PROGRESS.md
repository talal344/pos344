# Progress

## Foundation

- Initialized a pnpm and Turborepo workspace with strict TypeScript, Supabase local configuration, and a dependency lockfile.
- Implemented registration, email verification and recovery integration, business onboarding, and tenant-scoped roles and permissions.
- Implemented a responsive workspace with a horizontal menu, nested menus, compact top navigation, quick actions, global search across available modules and products, tab persistence, draft protection, dark mode, and a live dashboard.
- Created a PostgreSQL migration and guarded demo seed. Verified 3 separate businesses, 500 products, and 1,233 seeded sales. Product inventory reconciled to stock movements and the inventory account in all three businesses.
- Chose node-postgres for explicit transaction control, tenant scope, and accounting locks. Production connection instructions use a dedicated restricted PostgreSQL login.

## Early cash POS and browser synchronization

- Added opening stock, precise cash checkout, weighted-average inventory costing, receipt history, browser printing and balanced journal posting.
- Added a versioned PWA shell and an IndexedDB command outbox. An authenticated workspace with an available cart can enqueue a cash command after connectivity drops. The browser retains it across reloads and resumes after it reconnects and the session is verified. A receipt is issued after the server accepts the transaction.
- The outbox retains rejected commands for review. New offline sessions, offline catalog access, device-bound authorization, and guided conflict resolution remain future work.

## Verification

- Workspace linting, strict type checking, unit tests, production builds, and the `pnpm dev` startup smoke check passed. The production dependency audit reported zero known advisories after updating React Router and Zod.
- Native PostgreSQL 17.9 database checks passed for tenant and role isolation, cross-tenant references, incomplete sales, and unbalanced journals. Reapplying migrations and demo seeds preserved the database state.
- HTTP integration against local Supabase Auth and native PostgreSQL verified onboarding, product versions, role-based cost visibility, tenant isolation, duplicate requests, concurrent checkout, and exact journal postings.
- All five Chrome end-to-end tests passed against the built application, local Supabase Auth, NestJS, and PostgreSQL. They covered desktop and mobile navigation, product draft protection, catalog editing and assignment, onboarding, cash checkout, and offline app-shell and sale recovery after a reload. A separate Chrome smoke test passed signup, email confirmation, onboarding, password recovery, and sign-in with the new password.
- The packaged Node API started independently and disabled public Swagger in production mode. Verification used native services on this host. Docker image and hosted deployment verification remain pending.

## Catalog management

- Added searchable category, brand, and unit-of-measure tabs under Products. Users with `products.write` can create and rename entries. Product forms use the updated catalog without changing existing product references.
- Applied the forward migration to an existing seeded database. It adds version checks, creator attribution for new entries, and tenant-scoped write policies. Catalog writes are audited.
- API and PostgreSQL tests verified role enforcement, cross-business isolation, duplicate handling, stale-version rejection, and valid unit abbreviations. Chrome verified that a renamed category can be saved on a product and remains selected in the product editor.

## Initial GitHub publication
- Linting, type checking, unit tests, and production builds passed on Node.js 22.23.0 and pnpm 10.34.9. The web build reported two non-fatal Rollup warnings about comments in Zod.

## Local verification - 2026-12-06
- pnpm 10.34.9 was activated through Corepack on Node.js 22.23.0.
- `pnpm lint`, `pnpm typecheck`, `pnpm test`, and `pnpm build` passed. Unit tests passed across the API, database package, and synchronization engine; the native PostgreSQL integration case was skipped because no integration database was configured.
- The initial pass used workspace checks only. The Core POS verification below used the native loopback services available on this host.

## Core POS customer and tender milestone - 2026-12-06

- Verified the existing customer feature and corrected the schema qualification in migration `0003_customers.sql`. PostgreSQL had rejected the migration and rolled it back because the unqualified table creation targeted `pg_catalog`. The corrected migration applied to a seeded database previously at `0002`.
- Added card and bank transfer recording to New POS Sale. A cashier verifies payment externally and supplies the transaction reference. Receipts and history show the method and reference. Cash checkout still supports offline queuing and reconnection.
- Migration `0004_sale_tenders.sql` provisions Card Clearing and Bank Transfers accounts for existing and new businesses. It enforces a single tender per sale, rejects duplicate external references within a business and method, and validates the assigned debit account at commit. A duplicate reference rolls back the stock, counter and posting changes. Existing cash command hashes and receipt payloads are preserved.
- Linting, strict type checking, workspace tests, and production builds passed on Node.js 22.23.0 and pnpm 10.34.9. The web build continues to report two non-fatal Rollup warnings about Zod annotations.
- PostgreSQL integration passed all seven tests. HTTP integration with local Supabase Auth verified tenant and role isolation, customer purchase history, cash concurrency, external reference validation, tender idempotency, duplicate-reference rollback, exact account postings, and rejection of a balanced journal with an invalid tender line.
- All six Playwright tests passed in installed Chrome with the built web client, API, local Supabase Auth and PostgreSQL. They covered nested top menus, mobile overflow navigation, catalog edits, onboarding, cash checkout and offline restart recovery, and card and bank transfer receipt details.

### Verification commands

Use the isolated database and Auth environment in [TESTING.md](TESTING.md). This run used native loopback services and installed Chrome.

```bash
pnpm lint
pnpm typecheck
pnpm test
pnpm build
pnpm db:provision
pnpm db:migrate
pnpm db:seed
POS_DATABASE_INTEGRATION=1 pnpm --filter @pos-pro/database test:integration
pnpm --filter @pos-pro/api test:integration
CI=1 PLAYWRIGHT_CHANNEL=chrome pnpm test:e2e
git diff --check
```

The upgrade ran on a previously seeded database. A repeat run reported current migrations and recognized the existing seed data. The original Master Development Prompt was unavailable in the project documentation. The roadmap and architecture guided the milestone selection.

Payment-provider processing, settlement reconciliation, split payments, and guided resolution of rejected payments are pending. A payment confirmed externally can still require manual reconciliation if POS Pro rejects checkout after a stock or price change. Hosted deployment, Docker image verification and physical printing require their target environments.

## Core POS tax and discount milestone - 2026-12-06

- Added a business-wide tax-exclusive rate under Settings → Checkout → Checkout Tax. Users with `settings.manage` can update it, and changes are audited. Business Owners, Business Admins, and Branch Managers can apply a fixed checkout discount through `sales.discount`.
- Checkout rounds each extended product line to minor units, subtracts the permitted discount, and rounds tax on that subtotal. The API validates the quoted rate and payment amount before posting. Receipts preserve the applied rate and discount. Dashboard revenue excludes collected tax.
- Migration `0005_sale_pricing.sql` gives previous sales zero tax and discount and provisions Sales Tax Payable. PostgreSQL restricts tax settings and discounts by role and rejects mismatched tender, tax, or revenue postings. Retrying an accepted command returns its original receipt. An unposted command with a stale rate is retained for review.
- The forward migration applied to the existing seeded database. A second migration and seed pass reported current migrations and reused the existing demo records. Native PostgreSQL integration passed all eight tests, and API integration passed all three tests with local Supabase Auth. Coverage included stale-rate rejection, permission boundaries, half-cent rounding, exact journal postings, and replay after rate changes.
- All seven Chrome tests passed with the built client and loopback services. Coverage included desktop nested menus, mobile top overflow, cash and offline recovery, card and bank transfer receipts, and the tax and discount breakdown in screen and print layouts. Linting, type checking, workspace tests, and production builds passed. The build still reports two non-fatal Rollup warnings about Zod annotations.

### Verification commands

Run with the isolated Auth and PostgreSQL settings described in [TESTING.md](TESTING.md). This run used native loopback services, Node.js 22.23.0, pnpm 10.34.9, and installed Chrome.

```bash
pnpm lint
pnpm typecheck
pnpm test
pnpm build
pnpm db:provision
pnpm db:migrate
pnpm db:seed
POS_DATABASE_INTEGRATION=1 pnpm --filter @pos-pro/database test:integration
pnpm --filter @pos-pro/api test:integration
CI=1 PLAYWRIGHT_CHANNEL=chrome pnpm test:e2e
git diff --check
```

The repository roadmap guided this milestone because the original Master Development Prompt is unavailable. This release uses one business-wide rate and fixed discounts. Product tax classes, exemptions, tax-inclusive prices, percentage discounts, promotion rules, and guided review of rejected payments remain pending. Hosted deployment, Docker images, and physical printing still require verification in their target environments.

## Core POS split payments milestone - 2026-12-06

- Added **Split payment** in New POS Sale. Operators can combine cash, card, and bank transfers across up to ten payments, including several externally confirmed payments of the same method. The editor shows the exact amount left to allocate, and printable receipts show each payment and applicable reference.
- Migration `0006_split_tenders.sql` preserves historical payment rows and reconciles each method to its tender account. Duplicate external references or mismatched allocations roll back the sale, inventory, numbering, and ledger work together. Existing single-payment commands retain their retry identity. Split commands can safely replay with the same allocations in a different order.
- Applied the forward migration to the seeded integration database and to the localhost development database. The repeat seed recognized its existing data. All eight PostgreSQL checks and four API checks passed. The API covered tax and discount reconciliation, repeated methods, concurrent retry, duplicate-reference rollback, and rejection of extra payments or incorrect tender postings.
- All eight Chrome tests passed. Coverage included desktop nested menus, mobile top overflow, offline cash recovery, single payments, exact split allocation, and the split breakdown in sales history and print layout.
- Linting, type checking, workspace tests, and production builds passed on Node.js 22.23.0 and pnpm 10.34.9. The web build still reports two non-fatal Rollup warnings about Zod annotations.

### Verification commands

Use the isolated Auth and PostgreSQL environment in [TESTING.md](TESTING.md). Separate test ports kept the development app available.

```bash
pnpm lint
pnpm typecheck
pnpm test
pnpm build
pnpm db:provision
pnpm db:migrate
pnpm db:seed
POS_DATABASE_INTEGRATION=1 pnpm --filter @pos-pro/database test:integration
pnpm --filter @pos-pro/api test:integration
CI=1 PLAYWRIGHT_CHANNEL=chrome POS_E2E_WEB_PORT=5181 POS_E2E_API_PORT=3011 pnpm test:e2e
pnpm --filter @pos-pro/web build
git diff --check
```

Split payment entry requires a connection. Submitted commands use the existing retry queue after interruptions. Card and bank transfer authorization and settlement take place outside POS Pro. Guided reconciliation, provider integrations, physical printing, Docker image verification and hosted staging remain open.

## Phase 3 inventory and purchases - 2026-12-06

- Completed the Phase 3 purchase and inventory workflows. The Purchases menu contains suppliers, purchase orders and goods received notes. Orders support partial receipts, exact unit costs and cancellation of unreceived quantities. The Inventory menu contains warehouse transfers, adjustments, counts, movement history, batch and serial history, expiry filters, and valuation. Administrators can add warehouses from Settings.
- Posted receiving, transfers, adjustments and counts now update warehouse balances and immutable movements in the same transaction. Purchasing posts Inventory against Goods Received Not Invoiced. Transfers preserve carrying value, and adjusting counts post only their variance. Checkout automatically uses eligible batches and serials and records the chosen identifiers on the receipt.
- Migrations `0007_inventory_purchases.sql`, `0008_stock_traceability.sql` and `0009_inventory_reconciliation.sql` applied to a test database seeded through `0006` and to the localhost development database. Reapplying migrations and rerunning the seed preserved existing data. The local API health check passed.
- Linting, type checking, unit tests, and production builds passed. All eight PostgreSQL checks, five API checks and nine Chrome tests passed. API coverage includes retrying a receipt, rejecting over-receipts and stale counts, blocking expired sales, tracing transferred serials, rejecting extra journal lines, and reconciling both warehouses to movements and the general ledger. Chrome verified the purchase-to-valuation workflow, existing nested top menus and mobile overflow navigation, and offline cash recovery.

### Verification commands

Use the isolated Auth and PostgreSQL environment in [TESTING.md](TESTING.md). The upgrade fixture was seeded at migration `0006` before applying Phase 3. Browser checks used installed Chrome and separate ports alongside the local development app.

```bash
pnpm lint
pnpm typecheck
pnpm test
pnpm db:provision
pnpm db:migrate
pnpm db:seed
POS_DATABASE_INTEGRATION=1 pnpm --filter @pos-pro/database test:integration
pnpm --filter @pos-pro/api test:integration
CI=1 PLAYWRIGHT_CHANNEL=chrome POS_E2E_WEB_PORT=5181 POS_E2E_API_PORT=3011 pnpm test:e2e
pnpm build --force
curl -fsS http://127.0.0.1:3000/api/health
git diff --check
```

Checkout allocates traceable stock automatically, and each inventory document accepts one allocation group per product. Enter separate receipts for additional batches of the same product. Supplier invoicing, settlement and financial reversals remain in Phase 4. The build still reports two non-fatal Rollup warnings about Zod annotations. Physical printing, hosted staging and Docker image verification remain open release checks.

## Phase 4 full-sale returns - 2026-12-07

- Added full returns from the original sale receipt and a printable return receipt under Sales → Transactions → Sale Returns. A return restores quantities, original carrying value, and batch or serial allocations in the selling warehouse. The original receipt remains available and shows its returned status.
- Migrations `0010_full_sale_returns.sql` and `0011_sale_return_journal_compatibility.sql` add authorized, idempotent posting of a separate reversal journal. The original cash, card, bank transfer, revenue, tax, inventory, and cost postings are reversed exactly. Noncash refunds require recorded external references. The second migration preserves same-statement stock movement and journal creation.
- Verified migration and seed repeatability on the isolated Phase 3 database. Applied both migrations to the localhost development database and verified API health.
- Linting, type checking, unit tests, nine PostgreSQL checks and six API checks passed. Integration coverage includes refunded tax from the original sale, restored serials, repeated requests, rejected duplicate references, permission checks, protected reversal journals, and updated dashboard revenue.
- All ten Chrome tests passed. The browser verified posting a cash return from Sales History, the printable return receipt, the new nested Sales menu, and the prior checkout and inventory workflows.

### Verification commands

Use the isolated Auth and PostgreSQL environment in [TESTING.md](TESTING.md).

```bash
pnpm lint
pnpm typecheck
pnpm test
pnpm db:provision
pnpm db:migrate
pnpm db:seed
POS_DATABASE_INTEGRATION=1 pnpm --filter @pos-pro/database test:integration
pnpm --filter @pos-pro/api test:integration
CI=1 PLAYWRIGHT_CHANNEL=chrome POS_E2E_WEB_PORT=5181 POS_E2E_API_PORT=3011 pnpm test:e2e
pnpm build --force
curl -fsS http://127.0.0.1:3000/api/health
git diff --check
```

The first Phase 4 workflow supports a full return per sale. Archived products and serials already in stock block posting. Cash and external refunds are confirmed by the operator before recording. The production web build still reports two non-fatal Rollup warnings about Zod annotations. Provider automation, partial returns, payables and receivables, registers, closing, statements, and exports remain pending.

## Phase 5 synchronization and receipt recovery - 2026-12-07

- The sale status button opens Sale Synchronization. Its recent receipts can be reopened and printed after the browser restarts and reconnects. Each lookup uses the existing receipt endpoint and its sales permission.
- Upgraded the IndexedDB outbox in place. The latest 20 receipt references per API, user, and business contain an ID, invoice number, and synchronization time. Saving a reference and removing the accepted command share one transaction. Existing pending commands and the previous last synchronization time survive the upgrade.
- Verified that a queued cash sale survived restart and opened its official receipt after reconnection. A separate Chrome test changed the product price before replay and verified that the original command and server reason remained available after restart. The rejected command created no sale.
- Lint, type checking, unit tests, and the production build passed. All 9 PostgreSQL checks, 6 API checks, and 11 Chrome tests passed, including desktop nested menus and mobile top navigation. Database provisioning, migration status, and seeding passed on the isolated test database. The localhost API reported a healthy database.
- Cash checkout during an interruption requires an open, previously verified workspace and an available product. A fresh launch requires a connection to verify the session. Authorized offline catalog caching, device authorization, offline leases, and manager reconciliation remain open.
- The production build emitted two known non-fatal Rollup warnings about Zod annotations. The milestone used local browser and service checks. Hosted deployments and physical devices remain release checks.

### Verification commands

Use the isolated Auth and PostgreSQL environment in [TESTING.md](TESTING.md). Chrome ran on separate ports alongside the localhost development app.

```bash
pnpm lint
pnpm typecheck
pnpm test
pnpm db:provision
pnpm db:migrate
pnpm db:seed
POS_DATABASE_INTEGRATION=1 pnpm --filter @pos-pro/database test:integration
pnpm --filter @pos-pro/api test:integration
CI=1 PLAYWRIGHT_CHANNEL=chrome POS_E2E_WEB_PORT=5181 POS_E2E_API_PORT=3011 pnpm test:e2e
pnpm build --force
curl -fsS -o /dev/null -w 'Web HTTP %{http_code}\n' http://127.0.0.1:5173/
curl -fsS http://127.0.0.1:3000/api/health
git diff --check
```

## Phase 4 and 5 completion - 2026-12-07

- Completed full and partial returns, supplier invoicing and payables, credit checkout and customer receivables, cash register shifts, period closing, financial statements, and CSV export. Supplier invoices match posted goods receipts. Corrections post linked reversal journals. Partial returns restore the original warehouse's tracked stock and allocate exact tax, discount, tender and cost amounts across return receipts.
- Completed approved browser enrollment, warehouse catalog preparation, signed leases and cash sale commands, restart recovery, and manager dispositions for rejected sales. The outbox preserves the original command and disposition. A server transaction prevents a resolved command from posting later.
- The browser saves one prepared warehouse per account. The lease permits walk-in cash checkout for up to eight hours and ends by business-local midnight. The server applies current pricing and stock rules at replay. A cashier reconnects with the same verified account to post and open an official receipt. Register shifts reconcile cash from sale and return journals posted while the drawer was open.
- Applied migrations `0012` through `0019` to the existing localhost development database and the isolated upgrade database. Verified a clean install and demo seed in a separate database. Repeat migration and seed checks preserved the seeded records.
- Fixed the Settings submenu placement, the credit tender validator used by existing journals, and the test sequencing for saved product setup. Desktop and mobile navigation checks passed.
- All 9 PostgreSQL checks, 11 API checks, and 14 Chrome tests passed. Browser coverage includes catalog preparation, offline startup, signed cash replay, receipt recovery, and price-conflict resolution.

## Phase 6 Electron desktop shell - 2026-12-07

- Added a bundled Electron preview of the workspace, an isolated renderer, and a system print bridge for sale receipts, return receipts and inventory documents. The bundled shell runs on the dedicated `pos-pro://app` origin and the development mode can use the running loopback web app.
- Verified the Electron shell launch and secure print IPC on macOS with a simulated printer response. Unit tests cover asset routing and blocked navigation origins.
- Lint, type checking, unit tests, the forced production build, the desktop smoke test, and the final diff check passed. The existing localhost web server returned HTTP 200 and the API reported a healthy PostgreSQL connection.
- SQLite, the Windows NSIS installer and updates, production signing, and physical Windows printer and scanner checks remain pending. Windows release acceptance requires a Windows test host and the release signing credentials.

### Verification commands

Run database and browser tests against the isolated services described in [TESTING.md](TESTING.md). Browser checks use separate localhost ports alongside the development app. The web build reports two existing non-fatal Rollup warnings about Zod annotations.

```bash
pnpm lint
pnpm typecheck
pnpm test
pnpm db:provision
pnpm db:migrate
pnpm db:seed
POS_DATABASE_INTEGRATION=1 pnpm --filter @pos-pro/database test:integration
pnpm --filter @pos-pro/api test:integration
CI=1 PLAYWRIGHT_CHANNEL=chrome POS_E2E_WEB_PORT=5181 POS_E2E_API_PORT=3011 pnpm test:e2e
pnpm build --force
pnpm --filter @pos-pro/desktop test:smoke
curl -fsS http://127.0.0.1:3000/api/health
git diff --check
```

## Phase 6 SQLite checkout queue - 2026-12-07

- Routed Electron checkout to SQLite in the desktop profile. The main process validates the origin, sender frame and input for each storage operation. The shared renderer still submits the same sale command to the API. Browser checkout continues to use IndexedDB.
- Desktop checkout imports each API, account and business scope from the previous IndexedDB queue once. The import preserves commands and retry state, manager resolutions, receipt references and the last synchronization time. The import marker and its records commit together. The SQLite acknowledgement stores the receipt reference and removes the command in one transaction.
- The local database contains checkout commands and receipt references. The renderer manages Supabase sessions, device signing keys and the signed warehouse catalog.
- Lint, type checking, unit tests, and the production build passed. All 9 PostgreSQL checks, 11 API checks and 14 Chrome tests passed. The Electron checkout test passed on rerun after correcting the receipt locator. It verified automatic IndexedDB import, offline cash persistence, and the official receipt after restart. The packaged Electron smoke test verified SQLite reopen, application-origin IPC and print dispatch.

### Verification commands

Use the isolated Auth and PostgreSQL setup from [TESTING.md](TESTING.md). Build the desktop bundle before running the Electron checkout test. The full browser command enables that test alongside the Chrome regression suite on separate localhost ports.

```bash
pnpm lint
pnpm typecheck
pnpm test
pnpm build --force
POS_DATABASE_INTEGRATION=1 pnpm --filter @pos-pro/database test:integration
pnpm --filter @pos-pro/api test:integration
POS_E2E_DESKTOP=1 CI=1 PLAYWRIGHT_CHANNEL=chrome POS_E2E_WEB_PORT=5181 POS_E2E_API_PORT=3011 pnpm test:e2e
POS_E2E_DESKTOP=1 CI=1 PLAYWRIGHT_CHANNEL=chrome POS_E2E_WEB_PORT=5181 POS_E2E_API_PORT=3011 pnpm test:e2e tests/e2e/desktop-checkout.spec.ts
pnpm --filter @pos-pro/desktop test:smoke
curl -fsS http://127.0.0.1:3000/api/health
git diff --check
```

At this milestone the Windows NSIS installer and updates were still pending. The local Electron checks used macOS. The Node.js test runner emits an experimental SQLite warning, and the web build reports two non-fatal Rollup warnings about Zod.

## Phase 6 Windows installer and updates - 2026-12-07

- Built the unsigned Windows x64 NSIS installer at `apps/desktop/dist/windows/preview/POS-Pro-Preview-0.1.0-Windows-x64-Setup.exe`. It installs per user with a separate preview identity and profile. The unpacked Windows executable is x86-64. Inspection of its application archive confirmed the sandboxed preload, bundled main process and renderer. The preview archive contains no update configuration or environment files.
- Added signed release packaging and manual update check, download, and restart in **Help → About**. The updater is enabled in signed Windows builds with a configured HTTPS feed. Windows Authenticode and the configured publisher are checked before installation. Restart is disabled while there are unsaved workspace changes. The installer preserves the SQLite profile.
- Added a manual Windows workflow to build and install the preview, launch its smoke test, and retain the installer. Fixed the existing browser CI setup to generate the server-only test key used by approved offline device workflows.
- Lint, type checking, unit tests, production build, dependency audit, 9 PostgreSQL checks, 11 API checks, 14 Chrome tests and the Electron checkout test passed. The browser tests verified nested horizontal navigation and the mobile top overflow menu. The staged Electron preview opened, dispatched simulated printing, rejected the update command, and kept pending sales, recent receipts and manager dispositions across restarts.
- The Master Development Prompt is absent from this checkout. The implementation used the scope and acceptance criteria in the roadmap, architecture, testing and deployment docs.
- Pending release checks require a Windows host, a signing identity, an HTTPS update feed and physical peripherals. The preview was cross-built on macOS. Installed Windows startup, an upgrade between two signed versions, and printer and scanner output await verification. The manual Windows workflow awaits its first runner execution. The preview embeds the public endpoints from the build environment. This local build expects the configured local services. Known build messages are the Zod Rollup annotation warnings and the default Electron icon for the installer. Desktop unit tests emit Node's experimental SQLite warning.

### Verification commands

Use the isolated database and Auth setup in [TESTING.md](TESTING.md) for the integration and browser commands. The release build command and Windows verification procedure are in [DEPLOYMENT.md](DEPLOYMENT.md).

```bash
pnpm lint
pnpm typecheck
pnpm test
pnpm build --force
pnpm audit --prod --audit-level=high
POS_DATABASE_INTEGRATION=1 pnpm --filter @pos-pro/database test:integration
pnpm --filter @pos-pro/api test:integration
POS_E2E_DESKTOP=1 CI=1 PLAYWRIGHT_CHANNEL=chrome POS_E2E_WEB_PORT=5181 POS_E2E_API_PORT=3011 pnpm test:e2e
pnpm --filter @pos-pro/desktop package:win
POS_DESKTOP_SMOKE_APP_DIR="$PWD/apps/desktop/dist/windows-app/preview" pnpm --filter @pos-pro/desktop test:smoke
file apps/desktop/dist/windows/preview/*-Setup.exe
file 'apps/desktop/dist/windows/preview/win-unpacked/POS Pro Preview.exe'
curl -fsS http://127.0.0.1:3000/api/health
git diff --check
```

The signed packaging command also rejected a non-HTTPS feed before building.

```bash
POS_WINDOWS_UPDATE_URL=http://updates.example.test/ pnpm --filter @pos-pro/desktop package:win --signed
```

## Phase 7 Android preview - 2026-12-07

- Added the Capacitor Android app with the shared POS workspace and horizontal menus. It targets Android 16 (API 36) and has a minimum API of 26. The initial Android build uses separate local app data and serves its bundled workspace over the reserved app origin.
- Supabase sessions use AES-GCM in private Android preferences with a key generated in Android Keystore. The emulator smoke test verified encryption on disk, persistence through a process restart, and deletion using a synthetic marker and public placeholder endpoint values.
- Checkout opens the native camera scanner and sends the decoded barcode to product search. Android requires an already verified account. Account creation and recovery continue through the web app. The shared IndexedDB catalog and checkout queue are included in the APK.
- Built the debug APK at `apps/android/android/app/build/outputs/apk/debug/app-debug.apk` and the unsigned release bundle at `apps/android/android/app/build/outputs/bundle/release/app-release.aab`. APK signature verification, AAB archive verification, native lint, and the emulator smoke test passed. The smoke test opened and dismissed the native camera scanner. Lint, type checking, unit tests, production build, dependency audit, 9 PostgreSQL checks, 11 API checks, 14 Chrome tests and the Electron checkout test passed. Desktop nested menus and the mobile top overflow menu passed their regressions. The Electron smoke test passed.
- The verification APK contains placeholder public endpoints. Build with reachable HTTPS configuration to sign in and test live checkout. Native SQLite, Bluetooth printing, native email redirects, physical barcode decoding, and signed Android release acceptance remain open. Windows installation, signed upgrade and physical peripheral verification remain open alongside Android work.

### Verification commands

Set JDK 21 and Android SDK 36 as described in [DEPLOYMENT.md](DEPLOYMENT.md). For the isolated Android build and emulator smoke test the public renderer settings were `VITE_API_URL=https://api.example.invalid/api`, `VITE_SUPABASE_URL=https://auth.example.invalid`, and `VITE_SUPABASE_PUBLISHABLE_KEY=sb_publishable_android_build_check`. Use the isolated Auth and PostgreSQL environment in [TESTING.md](TESTING.md) for browser and API tests.

```bash
pnpm lint
pnpm typecheck
pnpm test
pnpm build --force
pnpm audit --prod --audit-level=high
POS_DATABASE_INTEGRATION=1 pnpm --filter @pos-pro/database test:integration
pnpm --filter @pos-pro/api test:integration
POS_E2E_DESKTOP=1 CI=1 PLAYWRIGHT_CHANNEL=chrome POS_E2E_WEB_PORT=5181 POS_E2E_API_PORT=3011 pnpm test:e2e
pnpm --filter @pos-pro/desktop test:smoke
pnpm --filter @pos-pro/android apk:debug
pnpm --filter @pos-pro/android bundle:release
pnpm --filter @pos-pro/android exec node scripts/gradle.mjs lintDebug
ANDROID_SERIAL=emulator-5580 pnpm --filter @pos-pro/android test:smoke
"$ANDROID_HOME/build-tools/36.0.0/apksigner" verify --verbose apps/android/android/app/build/outputs/apk/debug/app-debug.apk
unzip -tq apps/android/android/app/build/outputs/bundle/release/app-release.aab
"$JAVA_HOME/bin/jarsigner" -verify apps/android/android/app/build/outputs/bundle/release/app-release.aab
curl -fsS http://127.0.0.1:3000/api/health
git diff --check
```

## Phase 8 platform subscriptions - 2026-12-07

- Added a separate `/admin` console with horizontal navigation, a nested Businesses menu, subscription search, versioned editing, and recent change history. The operator grants and revokes platform administration by verified Supabase user ID.
- Existing businesses and new onboarding receive the active Offline checkout plan with no expiry. The Standard plan supports connected checkout. A manual pause or expiration blocks new sales. Signed offline authorization requires the Offline checkout plan and expires by the earlier subscription boundary.
- PostgreSQL applies each subscription change and its audit event atomically. Tenant memberships still control operational data access. Original receipts and retry acknowledgements stay available when checkout is paused. Offline devices can retain an already issued lease until expiry or reconnection. The server applies the current subscription when the device replays a new sale.
- Applied migrations `0020` and `0021` to the local development database and verified API health. Verified an isolated upgrade and a clean install with repeatable migration and seeding. The clean check exercised idempotent administrator grants and revocation.
- Lint, type checking, unit tests, production build, 10 PostgreSQL checks, 12 API checks, all 16 end-to-end tests and the Electron smoke test passed. The platform Chrome test saved a pause, opened its audit history and denied an ordinary tenant account. Browser tests also verified the desktop nested menus and mobile top overflow menu. The production build still reports the known non-fatal Zod annotations from Rollup.
- Pending Phase 8 work includes payment provider billing events, wider plan entitlements, marketing and support. The operator must grant the intended administrator before using the console with a real account. Windows and Android release acceptance remain open.

### Verification commands

Use the isolated PostgreSQL and Auth environment from [TESTING.md](TESTING.md). For a clean database check begin with a new local database, point both database URLs at it, and repeat provisioning, migration and seed commands. The platform grant test uses `TEST_PLATFORM_USER_ID` set to an isolated test UUID.

```bash
pnpm lint
pnpm typecheck
pnpm test
pnpm build --force
pnpm db:provision
pnpm db:migrate
pnpm db:seed
pnpm platform:admin grant "$TEST_PLATFORM_USER_ID"
pnpm platform:admin revoke "$TEST_PLATFORM_USER_ID"
POS_DATABASE_INTEGRATION=1 pnpm --filter @pos-pro/database test:integration
pnpm --filter @pos-pro/api test:integration
POS_E2E_DESKTOP=1 CI=1 PLAYWRIGHT_CHANNEL=chrome POS_E2E_WEB_PORT=5181 POS_E2E_API_PORT=3011 pnpm test:e2e
pnpm --filter @pos-pro/desktop test:smoke
curl -fsS http://127.0.0.1:3000/api/health
git diff --check
```

## Phase 9 apparel catalog - 2026-12-07

- Added **Products → Product Catalog → Apparel Styles** for Clothing businesses. Staff can create and search styles, add size/color SKUs with independent barcodes and prices, view each SKU's stock in the selected warehouse, and open its ordinary product record.
- Each variant and its product commit together. PostgreSQL rejects duplicate size/color combinations and cross-business references. Catalog permissions gate writes and purchase cost. Receiving, barcode search, checkout and receipts use the existing SKU and product ID.
- Applied migration `0022` to the isolated test database and the localhost development database. Provisioning, repeatable seeding and localhost API health passed. Existing product and inventory records remain available.
- Lint, type checking, unit tests, production build, 11 PostgreSQL checks, 13 API checks, all 17 end-to-end tests and the Electron smoke test passed. The apparel browser test received three units for one size, sold it by barcode, verified the SKU on the receipt, and checked that the other size's stock stayed at zero. Desktop nested menus and mobile top navigation passed. The web build reports the existing non-fatal Zod annotation warnings.
- Corrected the apparel browser receipt assertion to match the product and SKU as rendered. The external-payment regression now creates and stocks its own SKU so repeated test runs can complete both payments.
- Later apparel work covers editing style details, grouping existing SKUs and bulk variant creation. Specialized retail, pharmacy, restaurant, electronics, wholesale, services and HR workflows remain open. Earlier Windows, Android and SaaS release work remains listed in [ROADMAP.md](ROADMAP.md).

### Verification commands

Use the isolated Auth and PostgreSQL setup from [TESTING.md](TESTING.md).

```bash
pnpm lint
pnpm typecheck
pnpm test
pnpm build --force
pnpm db:provision
pnpm db:migrate
pnpm db:seed
POS_DATABASE_INTEGRATION=1 pnpm --filter @pos-pro/database test:integration
pnpm --filter @pos-pro/api test:integration
POS_E2E_DESKTOP=1 CI=1 PLAYWRIGHT_CHANNEL=chrome POS_E2E_WEB_PORT=5181 POS_E2E_API_PORT=3011 pnpm test:e2e
pnpm --filter @pos-pro/desktop test:smoke
curl -fsS http://127.0.0.1:3000/api/health
git diff --check
```

## Phase 9 electronics serial warranties - 2026-12-07

- Electronics businesses can set a warranty period in the product editor and use **Sales → Transactions → Serial Warranties** to find the sold serial and open its receipt.
- A serialized sale saves the warranty duration and business-local receipt date in the same transaction as its stock allocation. Changing the product term applies to future sales. The lookup compares the saved end date against the business-local day and checks return allocations for the selected serial and original sale. Reselling a returned serial creates a separate history entry.
- Migration `0023` ran on the isolated PostgreSQL database and the localhost development database. Local API health, provisioning and repeatable seeding passed. Existing receipts stay available, and historical sales without a saved warranty appear as unrecorded.
- Lint, type checking, unit tests, production build, 12 PostgreSQL checks, 14 API checks, all 18 end-to-end tests and the Electron smoke test passed. The API verified that product edits and sale retries preserve the original term, a partial return affects only its selected serial, and a resale saves the updated term. Chrome configured a term, sold a serialized device, opened its receipt, and posted a return that updated the displayed status. The browser suite verified the desktop nested menus and the mobile top navigation. The build reports the existing non-fatal Zod annotation warnings.
- Pending Phase 9 work includes warranty claims and repair history, along with specialized retail, pharmacy, restaurant, wholesale, services and HR workflows.

### Verification commands

Use the isolated Auth and PostgreSQL setup from [TESTING.md](TESTING.md).

```bash
pnpm lint
pnpm typecheck
pnpm test
pnpm build --force
pnpm db:provision
pnpm db:migrate
pnpm db:seed
POS_DATABASE_INTEGRATION=1 pnpm --filter @pos-pro/database test:integration
pnpm --filter @pos-pro/api test:integration
POS_E2E_DESKTOP=1 CI=1 PLAYWRIGHT_CHANNEL=chrome POS_E2E_WEB_PORT=5181 POS_E2E_API_PORT=3011 pnpm test:e2e
pnpm --filter @pos-pro/desktop test:smoke
curl -fsS http://127.0.0.1:3000/api/health
git diff --check
```

## Phase 9 restaurant table orders - 2026-12-07

- Restaurant businesses can add tables by branch and use **Sales → Transactions → Table Orders** to hold, edit, reopen, cancel or settle an order. The table shows its active order warehouse and opens the last posted receipt. The workspace keeps its horizontal navigation and nested menus.
- An open order stores exact product quantities and a revision. It reserves no inventory. Connected checkout checks current catalog price, sellable stock and ordinary sale rules. PostgreSQL validates the order revision and quantities and links the paid receipt in the same transaction as stock, tender and ledger posting.
- Migration `0024` ran on the isolated PostgreSQL database and the existing localhost development database. Local API health passed. The 13 PostgreSQL checks verified role restrictions and cross-business isolation. The 15 API checks verified stale edits, mismatch rollback, one receipt across concurrent requests, exact inventory and receipt replay.
- All 19 Chrome and Electron end-to-end checks passed. Chrome verified that a held order survives reload, that reopening checkout loads edited quantities, and that the table list opens the paid receipt. Existing desktop nested menus, mobile top navigation and offline checkout also passed.
- Lint, type checking, unit tests, the forced production build and the Electron smoke test passed. The build reports the existing non-fatal Zod annotation warnings.
- Table checkout needs a connection. Kitchen tickets and routing, recipe inventory, table layout and order transfers remain open. The repository roadmap and architecture supplied the scope because the original Master Development Prompt is unavailable in this checkout.

### Verification commands

Use the isolated Auth and PostgreSQL setup from [TESTING.md](TESTING.md).

```bash
pnpm lint
pnpm typecheck
pnpm test
pnpm build --force
pnpm db:provision
pnpm db:migrate
pnpm db:seed
POS_DATABASE_INTEGRATION=1 pnpm --filter @pos-pro/database test:integration
pnpm --filter @pos-pro/api test:integration
POS_E2E_DESKTOP=1 CI=1 PLAYWRIGHT_CHANNEL=chrome POS_E2E_WEB_PORT=5181 POS_E2E_API_PORT=3011 pnpm test:e2e
pnpm --filter @pos-pro/desktop test:smoke
curl -fsS http://127.0.0.1:3000/api/health
git diff --check
```

## Phase 10 sales forecast - 2026-12-08

- **Dashboard → Analytics → Sales Forecast** shows the selected branch's estimated net revenue for 7 or 14 days. The chart distinguishes recorded and estimated amounts, and the daily tables show exact currency values.
- The forecast uses 28 completed business-local dates, includes zero-sales days and deducts returns on their posting date. It requires a full window and at least seven days with recorded sales. A branch with limited history sees the history and a message explaining what is needed.
- The read-only forecast uses the existing tenant-scoped schema. Its weekday averages treat holidays, promotions and unusual sales days like other dates in the window.
- Lint, type checking, unit tests, the production build, and Electron smoke passed. The isolated database was current at migration `0024`. All 13 PostgreSQL and 16 API checks passed, including branch authorization, business-local date boundaries, and an exact 14-day estimate that excludes tax and accounts for returns. The localhost API health check passed.
- All 20 Chrome and Electron end-to-end checks passed. They covered the nested forecast menu, horizon selection, daily history, the new-business empty state, and the existing mobile top navigation and checkout flows. The production build reports the existing non-fatal Zod annotation warnings.
- Custom reports, communication providers and transaction integrations remain open in Phase 10. The remaining industry work and earlier release gates are listed in [ROADMAP.md](ROADMAP.md).

### Verification commands

Use the isolated Auth and PostgreSQL setup from [TESTING.md](TESTING.md).

```bash
pnpm lint
pnpm typecheck
pnpm test
pnpm build --force
pnpm db:provision
pnpm db:migrate
pnpm db:seed
POS_DATABASE_INTEGRATION=1 pnpm --filter @pos-pro/database test:integration
pnpm --filter @pos-pro/api test:integration
POS_E2E_DESKTOP=1 CI=1 PLAYWRIGHT_CHANNEL=chrome POS_E2E_WEB_PORT=5181 POS_E2E_API_PORT=3011 pnpm test:e2e
pnpm --filter @pos-pro/desktop test:smoke
curl -fsS http://127.0.0.1:3000/api/health
git diff --check
```

## Phase 10 reporting and integrations - 2026-12-08

- **Dashboard → Analytics → Sales Report** supports an inclusive date range, one or all branches, day, week, month or branch grouping, and CSV. Reports use posted sales and return amounts and business-local dates. The transaction feed shares that read model and exposes a stable cursor for authorized imports.
- Sale receipts offer **Email receipt** when the server has a provider configured and the cashier can read and write sales. The cashier reviews the address before sending. PostgreSQL records the request and provider acceptance. Retrying the same address reuses the provider request. Migration `0025` was applied to the test and localhost development databases.
- All 13 PostgreSQL, 17 API and 21 Chrome/Electron end-to-end checks passed. The API verified all four report groupings, exact grouped returns, a cursor across eight transactions, and stable email retries through a loopback Resend-compatible fixture. Chrome verified the default daily report, branch grouping, CSV download and explicit receipt email confirmation. The desktop, mobile and offline regression checks passed.
- Resend was chosen for the receipt email transport. Live inbox delivery still requires a verified sender and deployment credentials. Merchant authorization, settlement and reconciliation need a selected merchant provider, its contract and sandbox access.

## Phase 11 local release verification - 2026-12-08

- The release smoke command uses a production-mode API and local Auth. It validates security headers, tenant access, Swagger visibility and bounded concurrent reporting reads.
- The restore drill takes PostgreSQL logical snapshots in an isolated environment, restores them to disposable databases, and validates migration checksums, sales, inventory, ledger reconciliation, restored tenant controls and Auth identities. It supports separate application and Auth databases.
- Lint, type checking, unit tests, the production build, the localhost API health check and Electron smoke passed. The production dependency audit reported no known vulnerabilities. The production-mode smoke passed 160 authenticated reads across eight workers with p95 of 919 ms. The final PostgreSQL 17.9 drill restored the application and Auth snapshots in 4.6 seconds, checked 267 businesses and reconciled 1,754 receipts and their counters. These timings describe the seeded localhost environment. The production build reports the existing non-fatal Zod annotation warnings.
- Production-equivalent load and independent security review, hosted deployment, scheduled encrypted backup and point-in-time recovery acceptance, and physical Windows and Android certification remain open. They require a staging target, backup infrastructure and access to the target devices.

### Verification commands

Use the isolated PostgreSQL and Auth setup from [TESTING.md](TESTING.md). Start the smoke API with the test environment and the production settings below. Use PostgreSQL tools that match the test server and supply the separate loopback Auth database for the restore drill if applicable.

```bash
pnpm lint
pnpm typecheck
pnpm test
pnpm build --force
pnpm db:provision
pnpm db:migrate
pnpm db:seed
POS_DATABASE_INTEGRATION=1 pnpm --filter @pos-pro/database test:integration
pnpm --filter @pos-pro/api test:integration
POS_E2E_DESKTOP=1 CI=1 PLAYWRIGHT_CHANNEL=chrome POS_E2E_WEB_PORT=5181 POS_E2E_API_PORT=3011 pnpm test:e2e
pnpm --filter @pos-pro/desktop test:smoke
pnpm audit --prod --audit-level=high
NODE_ENV=production HOST=127.0.0.1 PORT=3012 pnpm --filter @pos-pro/api start
POS_RELEASE_API_URL=http://127.0.0.1:3012/api pnpm test:release
pnpm db:restore:drill
curl -fsS http://127.0.0.1:3000/api/health
git diff --check
```

## Android checkout, commercial support and industry workflows - 2026-12-08

- **Phase 7** stores Android checkout commands, review outcomes and receipt references in private native SQLite. The first successful import preserves the existing WebView queue for the same scope. Native lint, the debug APK signature check and the unsigned release AAB archive check passed. The emulator verified encrypted session read and removal, stale SQLite revision rejection, a multibyte queue snapshot across process restart, receipt acknowledgement and camera activity return. The final smoke passed after restarting the emulator to clear an unresponsive System UI prompt when the scanner opened. The emulator used placeholder HTTPS endpoints. Physical checkout and offline replay still need staging credentials and devices.
- **Phase 8** adds in-app support. Business managers use **Help → Support → Support Cases** to open cases, reply, resolve and reopen. Platform administrators use **Platform → Businesses → Support Cases** to review conversations and reply. Authorization is enforced in the API and PostgreSQL. Event versions and request IDs preserve the thread across concurrent changes and retries.
- **Phase 9** adds dining areas and table positions, floor-plan order access, branch-scoped table transfer and a kitchen board with exact item revisions, superseded tickets and preparation status. Clothing managers can edit styles, attach existing SKUs and create a batch of size and color variants in one transaction. Electronics managers can open an eligible sold-serial claim and retain its repair notes and status history.
- Migrations `0026` through `0031` were applied in the isolated test database and verified on the local development database. All 13 database checks and 17 API checks passed, including permission boundaries, case lifecycle, kitchen revisions, apparel rollback, and warranty intake and history. The running localhost API reported healthy. The production build still reports two non-fatal Zod annotation warnings.
- The Chrome and Electron suite passed 21 checks on its first run with the new support screens. It caught a malformed business support URL. After fixing the URL, the focused browser rerun passed both the business and platform support workflows. All 22 distinct checks passed across the full run and focused rerun.
- The production dependency audit reported no known vulnerabilities. The loopback production-mode smoke check completed 160 authenticated reads across eight workers with p95 of 703.7 ms. The PostgreSQL 17.9 restore drill checked 315 businesses and 1,854 reconciled receipts, including restored support and industry record summaries. Application and Auth snapshots restored and verified in 3.9 seconds.
- The Windows x64 preview installer was rebuilt. The staged preview and standard Electron app both passed SQLite restart and print-bridge smoke tests on macOS. Windows installation and signed-upgrade acceptance require a Windows host and signing identity.

### Verification commands

Use the isolated PostgreSQL and Auth setup in [TESTING.md](TESTING.md). Use the Android SDK, Java and public renderer environment in [DEPLOYMENT.md](DEPLOYMENT.md). For a split local Auth database, set `POS_RESTORE_AUTH_DATABASE_URL` and use matching PostgreSQL client tools.

```bash
pnpm lint
pnpm typecheck
pnpm test
pnpm build --force
pnpm db:provision
pnpm db:migrate
pnpm db:seed
POS_DATABASE_INTEGRATION=1 pnpm --filter @pos-pro/database test:integration
pnpm --filter @pos-pro/api test:integration
POS_E2E_DESKTOP=1 CI=1 PLAYWRIGHT_CHANNEL=chrome POS_E2E_WEB_PORT=5181 POS_E2E_API_PORT=3011 pnpm test:e2e
CI=1 PLAYWRIGHT_CHANNEL=chrome POS_E2E_WEB_PORT=5181 POS_E2E_API_PORT=3011 pnpm test:e2e --grep 'nested Help menu|separate platform console'
pnpm audit --prod --audit-level=high
NODE_ENV=production HOST=127.0.0.1 PORT=3012 node apps/api/dist/main.js
POS_RELEASE_API_URL=http://127.0.0.1:3012/api pnpm test:release
pnpm db:restore:drill
pnpm --filter @pos-pro/desktop package:win
POS_DESKTOP_SMOKE_APP_DIR="$PWD/apps/desktop/dist/windows-app/preview" pnpm --filter @pos-pro/desktop test:smoke
pnpm --filter @pos-pro/desktop test:smoke
pnpm --filter @pos-pro/android apk:debug
pnpm --filter @pos-pro/android exec node scripts/gradle.mjs bundleRelease
pnpm --filter @pos-pro/android exec node scripts/gradle.mjs lintDebug
ANDROID_SERIAL=emulator-5580 pnpm --filter @pos-pro/android test:smoke
"$ANDROID_HOME/build-tools/36.0.0/apksigner" verify --verbose apps/android/android/app/build/outputs/apk/debug/app-debug.apk
unzip -tq apps/android/android/app/build/outputs/bundle/release/app-release.aab
curl -fsS http://127.0.0.1:3000/api/health
git diff --check
```

## Horizontal navigation catalog - 2026-12-08

- The shared catalog records 12 top-level categories, 93 entries wired to working destinations and 119 entries pending their underlying workflows. Multiple menu entries can open one destination. HR and Employees still needs its first working workflow before it appears in the runtime menu.
- Desktop measures the width of its available menus and moves excess categories into **More**. Nested flyouts retain keyboard focus and highlight the selected path. Appearance and Themes offers optional desktop hover. Phones use expandable header dialogs. Packaged Android also has a compact scrollable category rail.
- The header, workspace search, quick actions, shortcuts and `/?view=` routes share permission, industry and subscription rules. Backend authorization remains on the API and in PostgreSQL. The catalog exposes the original workflows under the requested module names while preserving older workspace tab IDs.
- This milestone adds product CSV export, warehouse low-stock and out-of-stock filters, read-only chart of accounts, daily, monthly, yearly and branch sales views, statement-specific reports, active and closing register views, and workspace help and diagnostics. Existing purchase orders, opening-stock receipts, credit sales, payable and receivable management and support forms have direct menu entries. The update action is shown when the signed Windows updater is available.
- All 13 PostgreSQL and 17 API checks passed. A local pointer check reached three nested flyout levels through More at 860 and 1280 pixels after the screen-edge fix. Android debug build and native lint passed. The emulator verified the compact category rail, nested More dialog and active highlighting with mocked test responses. Native smoke passed after the test waited for the scanner to have a focused window before sending Back.
- A browser probe verified that paused checkout hides the menu entry, quick action and shortcut. The same probe verified opt-in pointer hover and Escape dismissal.
- Lint, type checking, unit tests and the production build passed. The main Chrome and Electron run passed 19 cases. The five affected cases passed on rerun after correcting flyout placement and updating the purchasing test to the new menu paths. All 24 distinct cases passed across those runs. The build still emits the two non-fatal Zod annotation warnings.
- Pending menu workflows include sales orders, quotations and exchanges, cash drawer movements, advanced catalog and purchasing operations, banking and general ledger, HR, expanded administration and advanced reports. The catalog tracks the remaining actions individually. The Android APK still needs authenticated staging and physical-device acceptance.

### Verification commands

Use the isolated PostgreSQL and Auth setup in [TESTING.md](TESTING.md) and the Android environment in [DEPLOYMENT.md](DEPLOYMENT.md).

```bash
pnpm lint
pnpm typecheck
pnpm test
pnpm build --force
POS_DATABASE_INTEGRATION=1 pnpm --filter @pos-pro/database test:integration
pnpm --filter @pos-pro/api test:integration
POS_E2E_DESKTOP=1 CI=1 PLAYWRIGHT_CHANNEL=chrome POS_E2E_WEB_PORT=5181 POS_E2E_API_PORT=3011 pnpm test:e2e
CI=1 PLAYWRIGHT_CHANNEL=chrome POS_E2E_WEB_PORT=5181 POS_E2E_API_PORT=3011 pnpm test:e2e --last-failed --workers=2
pnpm --filter @pos-pro/android apk:debug
pnpm --filter @pos-pro/android exec node scripts/gradle.mjs lintDebug
ANDROID_SERIAL=emulator-5580 pnpm --filter @pos-pro/android test:smoke
git diff --check
```

## Posted journals, General Ledger and Cashbook - 2026-12-08

- The horizontal **Accounts** menu opens **Journal Entries**, **General Ledger** and **Cashbook**. The General Ledger also appears under **Reports → Financial Reports**. The catalog now has 97 entries wired to working destinations and 115 pending entries.
- Journal Entries lists posted transactions and opens each balanced entry with its account lines. General Ledger selects an account and shows opening, period debits and credits, running balances and closing balance. Cashbook uses the posted Cash account `1000` across the business. Each view can export the current page as CSV.
- Migration `0032` adds restricted read functions for existing postings. The API and PostgreSQL require `accounting.read`. Business-local date boundaries and integer minor-unit aggregates match the financial statements. Journal and ledger pages use a timestamp and journal ID order. Reports reflect newly posted entries when rerun.
- The migration was applied in the isolated integration database and the localhost development database. The localhost API reports healthy. No new posting or data migration is required.
- Lint, type checking, unit tests, production build, Android debug packaging and Electron smoke passed. All 13 PostgreSQL and 18 API checks passed, including the exact opening and second-page balances and a cash sale and refund returning Cashbook to zero. The build still emits the existing two non-fatal Zod annotation warnings.
- All 25 distinct Chrome and Electron checks passed across the full suite and a focused rerun. The ledger scenario passed after updating its test locator to select the account by accessible combobox name.
- Manual journals, cash drawer movements, bank accounts and reconciliation, and dedicated cash-flow reporting remain pending.

### Verification commands

Use the isolated database and Auth setup in [TESTING.md](TESTING.md) and the Android environment in [DEPLOYMENT.md](DEPLOYMENT.md).

```bash
pnpm lint
pnpm typecheck
pnpm test
pnpm build --force
pnpm db:provision
pnpm db:migrate
pnpm db:seed
POS_DATABASE_INTEGRATION=1 pnpm --filter @pos-pro/database test:integration
pnpm --filter @pos-pro/api test:integration
POS_E2E_DESKTOP=1 CI=1 PLAYWRIGHT_CHANNEL=chrome POS_E2E_WEB_PORT=5181 POS_E2E_API_PORT=3011 pnpm test:e2e
CI=1 PLAYWRIGHT_CHANNEL=chrome POS_E2E_WEB_PORT=5181 POS_E2E_API_PORT=3011 pnpm test:e2e --last-failed
pnpm --filter @pos-pro/desktop test:smoke
pnpm --filter @pos-pro/android apk:debug
curl -fsS http://127.0.0.1:3000/api/health
git diff --check
```

## Cash drawer transfers and closing - 2026-12-09

- **Sales → Cash Register → Cash In / Cash Out** records cash moved between the reserve and the operator's open drawer. Each movement has a reason and a history entry. A correction posts an equal, opposite movement linked to the original. The navigation catalog has 99 working entries and 113 pending entries.
- The Daily Closing Report includes gross Cash In and Cash Out, expected cash, the count and variance. Each movement posts a balanced journal between Cash `1000` and Cash Drawer Transfer Clearing `1005`. PostgreSQL serializes posting with shift closing and rejects withdrawals above expected cash. Retrying with the original command ID returns the previously posted movement.
- Migration `0033` is current on the isolated integration and localhost development databases. The development API health and route checks passed. All 13 PostgreSQL and 19 API checks passed, including parallel withdrawals, a transfer racing with closing, tenant isolation, and exact journal reconciliation.
- All 26 Chrome and Electron end-to-end checks passed. The drawer test passed after scoping its form locators to the active workspace tab. It recorded two identical Cash In movements, reversed a Cash Out, and verified zero closing variance and the retained movement history.
- Lint, type checking, unit tests and a clean production build passed. The build still emits the two non-fatal Zod annotation warnings.
- The bundled Electron smoke test passed. Android debug packaging, native lint and APK signature verification passed with placeholder HTTPS endpoints. The PostgreSQL 17.9 drill restored the isolated application and Auth snapshots and reconciled 2,053 receipts across 419 businesses.
- Reserve reconciliation, manual journals, bank reconciliation and a dedicated cash-flow statement remain open. Android authenticated staging and physical-device verification remain part of release acceptance.

## Branch cash reserve reconciliation - 2026-12-09

- **Accounts → Controls → Cash Reserve Reconciliation** records one physical reserve per branch. The first count sets opening cash. The report shows amounts received from and issued to drawers, expected cash, physical count, variance and the movement history for each period. The last physical count becomes the next opening cash. The catalog has 100 working entries and 113 pending entries.
- Migration `0034` links new drawer movements to the latest reserve count. PostgreSQL serializes transfers and counts by branch and rejects a count reviewed before a later transfer or count. Users with accounting read access can view the report. Recording requires accounting write access and a reason for differences. Counts preserve audit history and leave the general ledger to the existing transfer and reversal postings.
- All 14 PostgreSQL, 20 API and 27 Chrome and Electron end-to-end checks passed. Coverage includes same-branch concurrent posting, cross-branch isolation, stale revisions even after offsetting transfers, exact balances, idempotent retries, and viewing the movements behind a saved variance. Migration `0034` is current on the isolated integration and localhost development databases, and the development API health and route checks passed.
- Lint, type checking, unit tests, the production build and packaged Electron smoke passed. The build still emits the two non-fatal Zod annotation warnings.
- The PostgreSQL 17.9 restore drill restored the isolated application and Auth snapshots and reconciled 2,089 receipts across 443 businesses. Android debug packaging, native lint and APK signature verification passed with placeholder HTTPS endpoints. Staging and physical Android verification remain release checks.
- The reserve covers drawer movements after the opening count. Manual journals, bank reconciliation and a separate cash-flow statement remain open.

## Manual journals and reversals - 2026-12-09

- **Accounts → Journal Entries → New manual journal** posts balanced debit and credit lines using an open business-local posting date. Accounting readers can open posted entries. Accounting writers can post a manual journal and record one linked reversal with a reason. The journal detail links the original to its opposite entry and shows when the record was made.
- Migration `0035` adds manual posting and recording details, business-scoped command IDs and reversal links. Operational control accounts continue to use their own posting workflows. Other Income `4200` and Operating Expenses `5200` are available for manual entries. Existing register and cash reserve balances still come from their drawer workflows.
- Migration `0035` is current on the isolated integration and localhost development databases. The development API health and route checks passed. All 15 PostgreSQL and 21 API checks passed, including restricted accounts, exact account totals, blocked closed dates and direct writes, idempotent replay and competing reversals.
- The full run passed 27 Chrome and Electron checks. The manual journal test passed on a focused rerun after switching its account selectors to their accessible combobox names, for 28 distinct checks passed. Android debug packaging, native lint and APK signature verification passed with placeholder HTTPS endpoints. The isolated PostgreSQL restore drill reconciled 2,127 receipts across 469 businesses.
- Lint, type checking, unit tests, the production build and packaged Electron smoke passed. The build still emits the existing two non-fatal Zod annotation warnings.
- **Remaining work.** The top menu has 100 working entries and 113 pending. The roadmap has five completed phases and six open phases. Bank reconciliation and a separate cash-flow statement remain open in the accounting extension.

## Android and local release acceptance - 2026-12-09

- **Phase 6 Windows.** The x64 preview installer was rebuilt. The standard Electron app and staged preview both passed SQLite restart and print-bridge smoke on macOS. Relevant pull requests now have a Windows runner job that installs the preview and runs its smoke test with placeholder endpoints. A Windows runner result, a signed upgrade and physical hardware acceptance remain open.
- **Phase 7 Android.** Configured builds handle HTTPS App Links for signup confirmation and password recovery. The acceptance fixture checked a same-device PKCE verifier, rejection of unrelated hosts and a cold-start callback. The emulator also verified camera activity, encrypted sessions, SQLite restart and invalid printer input. A clean emulator restart cleared the System UI hang that blocked the first camera checks.
- Sale and return receipts can be sent to paired Bluetooth Classic ESC/POS printers with 58 or 80 mm paper. Debug APK signature and unsigned AAB archive checks passed. Signed installation, verified association with the hosted callback domain, real email delivery and physical printer output still require target devices and staging.
- **Phase 11 local release.** All 15 PostgreSQL and 21 API checks passed. The main browser run passed 28 checks and found a delay retaining a manager's offline-sale resolution on the same device. The workspace now saves the accepted decision to checkout storage before acknowledging it. All four affected tests passed on rerun, for 29 distinct Chrome and Electron checks across the runs.
- The local production-mode smoke passed 160 authenticated reads across eight workers at p95 of 1,463.7 ms. The dependency audit reported no known vulnerabilities. The PostgreSQL 17.9 drill restored both application and Auth snapshots and reconciled 2,144 receipts across 485 businesses.
- Lint, type checking, unit tests and the production build passed. The build emits the existing non-fatal Zod annotations. The Windows workflow YAML parsed locally.
- **Remaining work.** The navigation catalog has 100 working entries and 113 pending entries. Five roadmap phases are complete and six remain open. The local runs supply release evidence for Windows, Android and the application. The release gate still requires its staging services, signing identities, provider configuration and physical acceptance.

## Bank reconciliation - 2026-12-09

- **Accounts → Bank Reconciliation** matches posted entries in account `1020` (Bank Transfers) to statement balances entered by the operator. The first statement sets opening balance and the start of coverage. Subsequent statements carry forward the ending balance and can match earlier uncleared entries. The latest statement can be reopened with a reason, and its original matches remain visible in history.
- Migration `0036` records statements, exact signed movements and reopening events in PostgreSQL. Accounting writers can save or reopen statements, and accounting readers can review history. Commands retry safely, concurrent writers use a business-scoped revision, and reconciliation leaves journal entries as posted. The migration is current on the isolated and localhost databases. The signed-in localhost API returned statement history.
- All 16 PostgreSQL, 22 authenticated API and 30 Chrome and Electron end-to-end checks passed. The API suite used a database-created fixture after its initial run hit the onboarding endpoint's existing rate limit. Chrome confirmed that a difference blocks saving, reopening retains the evidence and the original posting becomes available to match again. Lint, type checking, unit tests and the production build passed. The build emits the existing non-fatal Zod annotation warnings.
- **Remaining work.** The navigation catalog has 101 working entries and 112 pending. Five roadmap phases are complete and six remain open. The workflow covers one ledger account and up to 2,000 matched journal entries per statement. Multiple bank accounts, merchant-provider settlement and a separate cash-flow statement remain open.

## Payment method reports - 2026-12-09

- **Reports → Sales Reports → Payment Method Reports** shows sale amounts, return amounts and net totals by tender. Filter by business-local dates and branch, or select all branches, and export the same results to CSV.
- The report uses exact posted amounts from sales and returns, including split tenders, partial refunds and older full-return records. On-account activity covers credit sales and return credits. Customer collections use the Receivables workflow. The API uses the existing tenant and sales permissions. The signed-in localhost report returned HTTP 200. No database migration was needed.
- All 16 PostgreSQL, 22 API and 30 Chrome and Electron checks passed. Chrome opened the report after split checkout, switched to all branches and verified the CSV. Lint, type checking, unit tests and the production build passed. The build still emits the existing non-fatal Zod annotation warnings.
- **Remaining work.** The navigation catalog has 102 working entries and 111 pending. Five roadmap phases are complete and six remain open. Phase 10 still needs live receipt delivery verification and merchant-provider integration.

## Phase 9 implementation scope - 2026-12-09

- The user-supplied [Phase 9 specification](docs/PHASE_9_REQUIREMENTS.md) defines the current scope and acceptance criteria. The [Phase 9 checklist](docs/PHASE_9_CHECKLIST.md) records working features and the remaining work by module.
- **Sales → Transactions → Recipes** configures ingredient quantities per whole menu item. Connected checkout uses existing prepared stock and makes up a shortfall from eligible ingredients. Preparation transfers exact carrying value through the existing inventory. A return restores the prepared item, and the original ingredient movements remain auditable. Standalone production, nested recipes and offline recipe sales remain open.
- **Administration → Industry Modules** changes the primary industry and enables compatible modules together. The registry includes 22 onboarding presets. The workspace reads active modules from PostgreSQL. Existing restaurant, apparel and electronics workflows use the same setting. Open orders, kitchen tickets, recipes and warranty dependencies restrict disabling their modules.
- Forward migrations `0037` through `0039` are current on the isolated and localhost databases. Migration `0039` preserves the existing permission error for writes in a disabled industry. Local health and signed-in industry configuration checks passed.
- The dedicated local demo seed creates a separate **Kettle Cafe Demo** business with a two-ingredient recipe, opening ingredient stock, a restaurant table and a queued kitchen ticket. Running the seed twice preserved one demo business.
- All 17 PostgreSQL, 22 authenticated API and 30 Chrome and Electron checks passed. Browser coverage includes enabling Restaurant in a supermarket, posting a recipe sale and viewing ingredient consumption. Lint, type checking, unit tests and the production build passed. Unit tests include recipe quantity and industry configuration validation. The initial browser locator failures were corrected before the final run. The existing Zod build warnings remain.
- **Remaining work.** The navigation catalog has 104 working entries and 110 pending. Five roadmap phases are complete and six remain open. Phase 9 still requires the remaining recipe production and costing work and the industry capabilities tracked in its checklist.

## Phase 9 standalone production - 2026-12-09

- **Inventory → Stock Operations → Production Orders** schedules a recipe at its current version for a warehouse. Operators can cancel unposted plans or post the actual whole-unit yield and view both sides of the stock movement. Cost readers see the exact production value.
- Migration `0040` shares ingredient allocation and costing between standalone production and checkout. Planning leaves stock available. Posting consumes the planned ingredients, transfers their carrying value into the actual output and updates the plan atomically. Sales use the prepared stock before consuming more ingredients. The migration is current on the isolated and local POS databases. The signed-in Cafe recipe picker and production list returned HTTP 200.
- All 18 PostgreSQL, 22 API and 30 Chrome and Electron checks passed. The production browser flow posts a yield below plan, shows the ingredient movement and sells the resulting item without a second deduction. Lint, type checking, unit tests and the production build passed. The existing non-fatal Zod build warnings remain.
- **Remaining work.** The catalog contains 105 working entries and 110 pending. Five phases are complete and six remain open. Phase 9 still needs nested recipes and semi-finished stock workflows, wastage, production corrections, wider planning and production reports, and the remaining industry features in its checklist.

## Remaining release work

| Phase | Remaining work and dependencies |
| --- | --- |
| 6. Windows | Install the preview on Windows and confirm printing and scanning. A signed upgrade requires a signing identity, an HTTPS release feed and two signed releases. |
| 7. Android | Associate the staging App Link domain with the signed app, verify live signup and recovery email, and test Bluetooth receipt output. Sign the release with the distribution identity and verify checkout, restart and peripherals on target Android hardware. |
| 8. Commercial SaaS | Implement wider entitlements and marketing workflows. Billing integration depends on provider selection, an agreed plan and price map, and sandbox credentials. |
| 9. Industry modules | Finish the industry, restaurant, retail, pharmacy, wholesale, services, fashion, electronics and HR workflows listed in the [Phase 9 checklist](docs/PHASE_9_CHECKLIST.md). |
| 10. Integrations | Verify receipt delivery with a configured sender domain and test inbox. Merchant authorization, settlement and reconciliation depend on provider selection and sandbox access. |
| 11. Release | Verify staging load, independent security review, physical devices, encrypted hosted backups and point-in-time restore. The acceptance run requires a production-equivalent deployment and access to the target devices. |

### Phase 10 closure check - 2026-12-09

All 22 authenticated API checks passed against the isolated local stack. The reporting checks covered branch scope and exact tender totals. The receipt email check covered explicit confirmation and retry against the loopback provider fixture. The configured workspace uses localhost endpoints. No verified receipt sender or merchant sandbox is configured. Phase 10 remains open for live inbox delivery and implementation and sandbox verification of merchant authorization, settlement and reconciliation.

See [ROADMAP.md](ROADMAP.md) for phase gates.

## GitHub publication checks - 2026-12-10

- On Node.js 22.23.0 and pnpm 10.34.9, `pnpm lint`, `pnpm typecheck`, `pnpm test`, and `pnpm build` passed. The build emitted the existing Rollup warnings for two Zod comments.
- The local development database is current through migration `0040`. The PostgreSQL and API integration suites and browser tests for this snapshot are pending the isolated setup in the GitHub Actions workflow.

## Retail v1 Tier 1: expense management - 2026-12-11

- Retail is the launch vertical. **Accounts → Expense Management** records an expense by branch, business-local date, category account, payee and optional note, paid from cash (`1000`) or bank (`1020`). Migration `0042` seeds retail categories `5210`–`5280` (rent, utilities, salaries, transport, marketing, repairs, supplies, bank charges) alongside `5200` Operating Expenses, and `pos.record_expense` posts the balanced journal atomically with idempotent command IDs. Corrections are recorded reversals with a reason; the original stays in history. COGS and inventory losses cannot be recorded as expenses. The list filters by date range and branch and shows the net period total.
- Verification on Node.js 24.22.1 and pnpm 10.34.9: `pnpm lint`, `pnpm typecheck` and `pnpm test` passed, including two new expense contract unit tests (API unit tests 9 → 11). All 42 migrations applied cleanly to an isolated embedded PostgreSQL, and a runtime-role smoke check verified category seeding, recording, idempotent replay, command-reuse rejection, category guard, reversal, double-reversal rejection, balanced journals with ledger source `expense`, and RLS hiding expenses from a non-member.
- **Remaining work.** The catalog has 112 working entries and 109 pending. Income management, petty cash and customer/supplier ledgers are the next money-out slices. The PostgreSQL/API integration and browser suites still need the isolated Supabase setup; expense coverage should be added there. Production deployment, backups and hardware acceptance remain gated on hosting, domain and device decisions.

## Retail v1 Tier 1: income management - 2026-12-11

- **Accounts → Income Management** records other income by branch, business-local date, category account, payer and optional note, received into cash (`1000`) or bank (`1020`). Migration `0043` seeds retail categories `4210`–`4240` (commission income, scrap and waste sales, interest income, rental income) alongside `4200` Other Income, and `pos.record_income` posts the balanced journal (Dr cash/bank, Cr income) atomically with idempotent command IDs. Corrections are recorded reversals with a reason; the original stays in history. Sales revenue (`4000`) and inventory gains (`4100`) cannot be recorded as other income. The list filters by date range and branch and shows the net period total.
- Verification on Node.js 24.22.1 and pnpm 10.34.9: `pnpm lint`, `pnpm typecheck` and `pnpm test` passed, including two new income contract unit tests (API unit tests 11 → 13). All 43 migrations applied cleanly to an isolated embedded PostgreSQL, and a runtime-role smoke check verified category seeding, recording, idempotent replay, command-reuse rejection, category guards, reversal, double-reversal rejection, balanced journals with ledger source `income`, and RLS hiding income from a non-member.
- **Remaining work.** The catalog has 113 working entries and 108 pending. Petty cash and customer/supplier ledgers are the next money-out slices. The PostgreSQL/API integration and browser suites still need the isolated Supabase setup; expense and income coverage should be added there. Production deployment, backups and hardware acceptance remain gated on hosting, domain and device decisions.

## Retail v1 Tier 1: petty cash - 2026-12-11

- **Accounts → Petty Cash** manages a simple per-branch float (not a fixed imprest): top-ups establish or replenish it from cash (`1000`) or bank (`1020`), spending draws it down against expense categories with a payee, and returns move cash back to cash or bank. The chart's `1005` (Cash Drawer Transfer Clearing) and `1010` (Card Clearing) are clearing accounts, not floats, so migration `0044` adds a dedicated `1030` Petty Cash asset account (seeded for existing businesses and by trigger for new ones) and excludes it from manual journals so the float only moves through this workflow. `pos.record_petty_cash` posts the balanced journal atomically with idempotent command IDs; spending, returns and top-up reversals cannot overdraw the branch float; corrections are recorded reversals with a reason. The screen shows every branch float balance plus filterable transaction history.
- Verification on Node.js 24.22.1 and pnpm 10.34.9: `pnpm lint`, `pnpm typecheck` and `pnpm test` passed, including two new petty cash contract unit tests (API unit tests 13 → 15). All 44 migrations applied cleanly to an isolated embedded PostgreSQL, and a runtime-role smoke check verified `1030` seeding, top-up, idempotent replay, command-reuse rejection, spending, replenish, return, balance correctness per branch, overspend/over-return/overdrawing-reversal guards, category guard, reversal, double-reversal rejection, balanced journals with ledger source `petty_cash`, float journal balance matching the branch float, and RLS hiding petty cash from a non-member.
- **Remaining work.** The catalog has 114 working entries and 107 pending. Customer/supplier ledgers are the next money-out slice. The PostgreSQL/API integration and browser suites still need the isolated Supabase setup; expense, income and petty cash coverage should be added there. Production deployment, backups and hardware acceptance remain gated on hosting, domain and device decisions.

## Retail v1 Tier 1: customer and supplier ledgers - 2026-12-11

- **Contacts → Customer Ledger** and **Contacts → Supplier Ledger** are read-only per-contact statements over the posted journals, closing the money-out slice. Migration `0045` adds `pos.list_contact_ledgers` and `pos.read_contact_ledger` (SECURITY DEFINER, `accounting.read` enforced in API and database, business-time-zone periods like the general ledger). A customer movement is an Accounts Receivable (`1100`) journal line whose source document belongs to that customer (credit sale, receivable payment or sale return); a supplier movement is an Accounts Payable (`2000`) line from a payable document (invoice, payment or reversal, referenced to the supplier invoice). Balances use the amount-owed direction (positive means the customer owes the business, or the business owes the supplier); debit and credit columns stay literal. The contact list shows every customer/supplier with outstanding balance, last activity and total outstanding, searchable by name, phone or email; the statement shows opening balance, dated entries oldest first with running balance, period debit/credit totals and closing balance, with CSV export of the full period. Customer statements filter by branch through the originating sale; payable documents carry no branch, so supplier statements have no branch filter. No new posting workflow was needed.
- Verification on Node.js 24.22.1 and pnpm 10.34.9: `pnpm lint`, `pnpm typecheck` and `pnpm test` passed, including two new contact-ledger contract unit tests (API unit tests 15 → 17). All 45 migrations applied cleanly to an isolated embedded PostgreSQL, and a runtime-role smoke check seeded credit sales on two branches, a sale return and supplier invoices, posted customer/supplier payments and reversals through the real `post_receivable_payment`/`post_payable` functions, and verified list balances and search, December and full-range statements (opening, running and closing balances, pagination carry), branch filtering, ledger totals tying exactly to the raw `1100`/`2000` journal lines, CSV row content, unknown-contact and invalid-filter handling, and permission denial for a non-member.
- **Remaining work.** The catalog has 116 working entries and 105 pending. Money-out is complete; the v1-critical settings screens (Business Profile, User Management and Roles, Invoice and Receipt Settings, Payment Methods, Activity/Audit Logs, Branch Management) are next, then deployment, which remains gated on hosting, domain and device decisions. The PostgreSQL/API integration and browser suites still need the isolated Supabase setup; expense, income, petty cash and contact-ledger coverage should be added there.

## Retail v1 Tier 1: business profile settings - 2026-12-11

- **Settings → Business Profile** makes the onboarding identity editable: name, address, phone, email, tax number, invoice prefix, country and time zone. Migration `0046` adds `profile_version` for optimistic concurrency (stale saves return `409 PROFILE_CHANGED`, like industry settings) and grants column-scoped updates on `businesses` under the existing `settings.manage` row policy, renamed `businesses_settings_update` because it now also covers profile and later receipt-settings columns. Currency is read-only because recorded amounts are stored in its minor units; a new invoice prefix applies to future sales only. Saves write an audit-log entry.
- Verification is recorded with the settings-screens milestone below once all six T1.2 screens land.
- **Remaining work.** The catalog has 117 working entries and 104 pending. Invoice and Receipt Settings, Payment Methods, Activity/Audit Logs, Branch Management and User Management/Roles are the remaining T1.2 screens.

## Retail v1 Tier 1: invoice and receipt settings - 2026-12-11

- **Settings → Invoice and Receipt Settings** stores only fields with real consumers (migration `0047`): header and footer text, an optional contact block (address, phone, email and tax number from Business Profile), and the default paper width. They render on the sale and return receipt dialogs, in the printed receipt text, and in the receipt email body; the paper width seeds the Android Bluetooth print dialog and can still be changed per print. The workspace scope (`GET /me`) now carries the profile contact fields and receipt settings so receipts render without extra requests. No logo setting exists because the product has no logo storage yet. Saves are version-checked (`409 RECEIPT_SETTINGS_CHANGED`) and audited.
- **Remaining work.** The catalog has 118 working entries and 103 pending. Payment Methods, Activity/Audit Logs, Branch Management and User Management/Roles are the remaining T1.2 screens.

## Retail v1 Tier 1: payment methods settings - 2026-12-11

- **Settings → Payment Methods** controls which checkout tenders a business accepts (migration `0048`, `business_payment_methods` seeded for existing and new businesses). Cash is always enabled — offline checkout is cash-only, so disabling it would strand offline sales at synchronization; the database check constraint enforces this too. Card, bank transfer and on-account can be disabled: they disappear from the checkout and split-payment selectors (the workspace scope now carries the enabled methods), the sales API rejects them with `400 PAYMENT_METHOD_DISABLED`, and the `sale_payments` insert policy enforces the same rule on every sale path including offline replay and restaurant checkout. Refunds still return to the original tender because returns do not insert sale payments. Saves are audited.
- **Remaining work.** The catalog has 119 working entries and 102 pending. Activity/Audit Logs, Branch Management and User Management/Roles are the remaining T1.2 screens.

## Retail v1 Tier 1: activity and audit logs viewer - 2026-12-11

- **Administration → Activity Logs / Audit Logs** is a read-only viewer over the existing `audit_logs` trail (written since the foundation migration by sales, returns, journals, settings saves and other workflows). Migration `0049` tightens the `audit_logs` read policy from any member to `settings.manage` and adds `pos.list_audit_logs`, which enforces the same permission in the database, filters by business-local date range, actor, action and record type, paginates newest first, and returns the actor/action/record-type lists that populate the filter choices. Both catalog entries open the same screen.
- **Remaining work.** The catalog has 121 working entries and 100 pending. Branch Management and User Management/Roles are the remaining T1.2 screens.

## Retail v1 Tier 1: branch management - 2026-12-11

- **Administration → Branch Management** lists branches with warehouse counts and creates or edits them (migration `0050` adds branch address and phone plus `settings.manage` insert/update policies). Creating a branch also creates its first warehouse in the same transaction, mirroring onboarding, so a new branch is usable immediately; codes stay unique per business (`409 BRANCH_CODE_USED`). There is deliberately no activate/deactivate flag: the model has no branch-status concept, and adding one without enforcing it across checkout, registers and offline devices would be a dead setting. Creates and edits are audited and refresh the workspace scope.
- **Remaining work.** The catalog has 122 working entries and 99 pending. User Management and Roles & Permissions are the last T1.2 screens.

## Retail v1 Tier 1: user management and roles - 2026-12-11

- **Administration → User Management** lists members with role and status, adds an existing POS Pro user by email, changes roles, and suspends or reactivates memberships. **Administration → Roles and Permissions** lists built-in and custom roles with member counts, creates custom roles, edits permission sets from the catalog, and deletes unused custom roles. Migration `0051` implements this as `settings.manage`-checked database functions with audit entries. Email invites are not possible because the API holds only the Supabase publishable key, so a person creates their account first and is then added by email (`404 USER_NOT_FOUND` otherwise). Built-in roles cannot be renamed or deleted because migrations grant new permissions by role name; Business Owner must keep `settings.manage`, you cannot suspend yourself, and no change may leave the business without an active member who can manage settings.
- **Remaining work.** The catalog has 124 working entries and 97 pending, closing the T1.2 settings subset. Deployment and staging acceptance (T1.3) and installable-client acceptance (T1.4) remain, gated on hosting, Supabase, domain, email, signing and hardware decisions.

## Retail v1 Tier 1: settings screens verification - 2026-12-11

- Verification on Node.js 24.22.1 and pnpm 10.34.9: `pnpm lint`, `pnpm typecheck` and `pnpm test` passed after every screen, including eleven new contract unit tests (API unit tests 17 → 28). All 51 migrations applied cleanly to an isolated embedded PostgreSQL 19, and a 47-check runtime-role smoke test covered: onboarding seeding of payment methods, profile and receipt-settings update round-trips with stale-version and paper-width rejection, non-member and non-admin write denial, card-tender disable with `sale_payments` policy enforcement (disabled tender `42501`, enabled tender passes policy), cash-disable rejection, member add by email with unknown-email/duplicate/bogus-role errors, role-change and suspend/reactivate effects on permission checks, self-suspend and last-settings-holder guards, owner demotion once a second admin exists, built-in role rename/delete and owner-permission guards, custom role create/rename/delete lifecycle, branch creation with first warehouse, duplicate branch code, and audit-log listing with actor/action/entity filters plus non-admin denial.
- The smoke run caught and fixed three defects before commit: migration `0048` created its table unqualified (resolving to `pg_catalog` under the migration search path), migration `0051` used the reserved name `current_role` as a variable, and branch creation reused warehouse code `MAIN`, which collides because warehouse codes are unique per business — the first warehouse now takes the branch code, suffixed if needed.
- **Remaining work.** The catalog has 124 working entries and 97 pending; T1.1 money-out and the T1.2 settings subset are complete on the local branch. Next is T1.3 deployment and staging acceptance, gated on Talal's hosting, Supabase, domain, email and signing decisions, then T1.4 installable-client acceptance on real hardware. The PostgreSQL/API integration and browser suites still need the isolated Supabase setup; settings coverage should be added there.

## Retail v1 Tier 1: deployment preparation (Vercel + Supabase free) - 2026-12-12

- Talal's deployment decisions: Supabase free tier to start, no domain yet (`*.vercel.app` subdomain first), deploy on Vercel, no pilot shop yet. The web app deploys as a static Vite bundle (`apps/web/vercel.json`: monorepo build, SPA rewrites, cache/security headers). The NestJS API runs as a Vercel serverless function (`apps/api/vercel.json` + `apps/api/api/index.js` importing the tsc build) — viable because the API has no websockets, cron jobs or long-running work; trade-offs are cold starts, a per-instance in-memory rate limiter, and Vercel Hobby's non-commercial restriction (paying customers need Pro or the existing Docker image on a container host; the same build runs unchanged as a long-lived server).
- Supabase free-tier compatibility: the 51 migrations use no extensions, pg_cron, storage or realtime — only built-in `gen_random_uuid()` — so nothing blocks the free plan. Connection handling now supports hosted Supabase: the runtime role check accepts the shared-pooler username form `pos_runtime.<project-ref>`, `DATABASE_POOL_MAX` caps per-instance connections, and `DATABASE_CA_CERT` (the public Supabase root CA) enables proper TLS verification in the API pool, migrator, provisioner and backup script instead of disabling verification. Provision/migrate go through the session pooler (direct connections are IPv6-only); the API uses the transaction pooler. `pnpm db:backup` takes a `pg_dump` logical snapshot because the free plan has no automated backups; free projects also pause after a week of inactivity and cap the database at 500 MB.
- Verification on Node.js 24.22.1 and pnpm 10.34.9: production builds of web and API passed (web main bundle ~320 kB / ~104 kB gzip, charts chunk lazy), the serverless handler was exercised locally (`/api/health` routed and returned the expected database-unavailable response against a dummy database; unknown routes 404), and `pnpm lint`, `pnpm typecheck` and `pnpm test` passed, including a new database test for the pooler username form. Migrations were not changed, so the earlier 51-migration embedded-PostgreSQL verification stands. No hosted environment has been provisioned yet; account creation and secret entry stay with Talal, following the deployment guide.
- **Remaining work.** Talal creates the Supabase and Vercel accounts and follows the guide (provision, migrate, two Vercel projects, env vars, Auth URLs, smoke test). Domain, receipt-email sender, Supabase Pro/PITR, Windows signing and Android acceptance follow when he arranges them. The PostgreSQL/API integration and browser suites still need the isolated Supabase setup.

## Retail v1 Tier 1: hosted Supabase database provisioned - 2026-12-12

- Talal created the Supabase free project `pos-pro` (ap-northeast-1) and asked Muse to run provisioning and migrations from its own machine instead of his computer. `pnpm db:provision` created the `pos_runtime` login, and all 51 migrations applied cleanly to the hosted database through the session pooler with CA-verified TLS.
- Hosted deployment exposed a latent schema bug the embedded-PostgreSQL smoke tests could not catch because they ran as superuser: migrations `0004`, `0005`, `0006`, `0009` and `0041` created replacement functions unqualified under `search_path = pg_catalog, pos, pg_temp`, so they landed in `pg_catalog` instead of `pos` (migration `0019` even maintained the `pg_catalog` copy deliberately). Supabase's `postgres` role cannot create objects in `pg_catalog`, so `0004` failed with `42501`. The six statements are now qualified with `pos.`, which also means the `0009`/`0041` `apply_document_movement` replacements now actually replace the trigger function instead of shadowing it. Any database that applied the old migration text will report checksum mismatches and must be recreated or have its `pos_metadata.schema_migrations` checksums updated deliberately.
- The migrator's connection timeout rose from 5s to 60s: hosted pooler connections (and operator approval prompts in Muse's environment) can exceed 5 seconds.
- **Remaining work.** Vercel projects for web and API, environment variables, Supabase Auth URLs, and the smoke-test checklist from the deployment guide. Talal should reset the Supabase database password now that provisioning is done, since it was shared in chat for this one-time setup; the runtime password stays as the API's `DATABASE_URL` credential.

## Retail v1 Tier 1: Vercel deployment and CA certificate hardening - 2026-12-12

- Both Vercel projects were created and deployed to Production from `feat/retail-v1-tier1` at Talal's request (web `pos-pro-web-one.vercel.app` — `pos-pro-web.vercel.app` was taken — and API `pos-pro-api.vercel.app`, root directories `apps/web`/`apps/api`, production branch set to the feature branch, all environment variables entered). The web app loads the sign-in page; the API health check returned `DATABASE_UNAVAILABLE` with no underlying error in platform logs.
- The API build needed dashboard overrides (framework preset Other instead of the auto-detected NestJS preset, which failed compiling `helmet` without `esModuleInterop`; output directory `dist`; Node 24.x). `apps/api/vercel.json` now encodes `framework: null` and `outputDirectory: "dist"` so the repo carries those settings.
- `DATABASE_CA_CERT` handling is hardened against hosting-dashboard formatting: `normalizeCaCert` accepts the PEM as-is, with escaped `\n` newlines, or base64-encoded (the migrator accepts the same forms), covered by a unit test. The health endpoint now logs the underlying database error server-side while keeping the client response generic, so a misconfigured connection is diagnosable from platform logs.
- Verification: database and API builds, lint and tests passed (database 3 pass/1 integration skip, API 28 pass).
- **Remaining work.** Redeploy the API with the base64 form of `DATABASE_CA_CERT` and re-check `/api/health`; then Supabase Auth URLs and the smoke-test checklist. Talal should still reset the Supabase database password shared during provisioning.

## Retail v1 Tier 1: live smoke test findings - 2026-12-12

- First live smoke test on the deployed app (Talal's business "Talal Super Mart"): sign-in, onboarding and product creation work; opening-stock receipt, stock adjustment and expense recording return HTTP 500, so no sale could be rung yet. Reads and catalog writes are healthy; the failing writes all post through database functions (journal/movement posting).
- `ApiExceptionFilter` logged only the exception name, which for PostgreSQL errors is the literal string `error`, hiding the cause. It now logs the message plus pg `code`/`detail`/`constraint`/`table`/`routine` and the stack server-side; client responses stay generic.
- **Remaining work.** Redeploy, reproduce one failing write, read the real pg error from logs, fix the root cause, and finish the smoke test (stock → sale → expense → dashboard).

## Retail v1 Tier 1: missing journal validator restored - 2026-12-12

- The improved exception logging named the smoke-test failure: `function ensure_balanced_journal(uuid, uuid) does not exist` (42883). Root cause was the earlier schema-qualification fix: migration `0019` originally maintained the validator in `pg_catalog` and dropped the `pos` copy; pointing its `CREATE` at `pos` while leaving the `DROP` deleted the only copy on hosted Supabase, so every journal-posting write failed. The foundation triggers resolve the validator under `search_path = pg_catalog, pos`, so a `pos` copy is sufficient.
- Migration `0052` recreates `pos.ensure_balanced_journal` with the `0019` body and the foundation execute grant for `pos_runtime`. It is idempotent (`CREATE OR REPLACE`), so applying it directly and later through the migrator is safe.
- **Remaining work.** Apply `0052` to the hosted database, rerun the smoke test end to end (opening stock, sale, expense, dashboard), and add a migration-verification step that runs as a non-superuser so `pg_catalog` assumptions cannot pass locally again.

## Retail v1 Tier 1: live smoke test passed - 2026-12-12

- Migration `0052` was applied to the hosted Supabase database (SQL Editor, recorded in `pos_metadata.schema_migrations` with its checksum) and the function verified present in the `pos` schema.
- Full smoke test on https://pos-pro-web-one.vercel.app (business "Talal Super Mart"): expense recorded (PKR 200, Operating, Cash), opening stock received (Test Item, 10 units), cash sale completed (Invoice `INV-000001`, PKR 500, change 0, receipt preview correct), dashboard shows net sales revenue PKR 500, 1 transaction, 1 active product, 0 low stock. POS Pro Retail v1 is deployed and working end to end on Supabase free + Vercel Hobby.
- **Remaining work.** Talal to change the app password shared in chat and reset the Supabase database password; merge `feat/retail-v1-tier1` to `main` when satisfied (Vercel production branch then switches back to `main`); domain + receipt email/SMTP; weekly `db:backup`; T1.4 installable acceptance (Windows/Android, printer hardware) when a pilot shop exists; Supabase Pro/PITR and Vercel Pro when paying customers arrive.

## Phase A: bulk product import - 2026-12-13

- **Products → Bulk Import** is now a working screen (catalog 125/221 working, 96 pending), replacing the placeholder. It offers the CSV template download (`Name, SKU, Barcode, Retail price, Cost, Opening stock, Category, Brand, Unit, Status`), parses the chosen file in the browser (quoted cells, CRLF, BOM; export-style `Retail price (PKR)` headers also accepted), and shows a server-validated preview table with per-row status and errors before anything is written. Confirm imports into the selected warehouse; opening stock is received there.
- API: `POST /businesses/:id/products/import/preview` (writes nothing) and `POST /businesses/:id/products/import` (re-validates, then one transaction), both `products.write`, up to 1,000 rows per file. Duplicate SKUs — in the file or already in the catalog, case-insensitive — are skipped and reported, never overwritten; duplicate barcodes, bad prices/quantities, missing name/SKU and unknown status are row errors with CSV line numbers. Category/brand/unit names auto-create (units match by name or abbreviation, abbreviation derived with collision suffixing) and map to IDs server-side. Prices are major-unit strings converted exactly like product create. Setting cost requires `products.cost` and receiving opening stock requires `inventory.write`, enforced as row errors. Archived rows import without stock.
- Opening stock posts through the same path as Inventory → Opening Stock, extracted as `postOpeningStockReceipt` in `stock.ts` (balance, movement, balanced 1200/3000 journal, audit), inside the import transaction, so quantities cannot silently stay zero. Movement client IDs are deterministic per batch + SKU, and a retried confirm skips existing SKUs, so stock cannot double-post. Each product, catalog entry and receipt is audited, plus one `product_import` batch audit entry with counts.
- Verification: root `pnpm lint`, `pnpm typecheck`, `pnpm test` and `pnpm build` all passed (API unit tests 28 → 36, including import contract bounds, valid file, duplicate SKU in-file/catalog, bad price/quantity, duplicate barcode, cost/stock permission rows, archived rows and deterministic movement IDs). Database/API integration and Playwright suites were not run — they need the isolated Supabase setup, still outstanding.
- **Remaining work.** Deploy, then live-test with a small mixed file on Talal Super Mart (valid rows, one duplicate SKU, one bad price, opening stock) and verify stock, journal and dashboard; add import coverage to the integration suite when the isolated Supabase setup exists. Phase A remainder: password changes (Talal), offline-key test, weekly backup routine.

## Phase A: bulk import live, offline key verified, backup workflow - 2026-12-13

- Bulk import merged to `main` (PR #2, merge `b84a856`) and deployed on Vercel. Live test on Talal Super Mart with a 5-row mixed file: preview showed 2 ready / 2 skip (duplicate SKU in file, existing SKU) / 1 error (bad price) exactly as designed.
- Confirm initially failed: `column "created_at" does not exist` (42703) in `resolveCatalogEntry` — categories/brands/units have no `created_at`. Fix (PR #3) ordered matches by `id` but also dropped `created_by`, which migration `0002` requires for the catalog insert RLS policy, so confirm then failed 403. Restoring `created_by` (PR #4, merge `42f33b1`) fixed it. Lesson: check later migrations, not only the foundation schema, before changing column lists.
- Retest passed end to end: "Imported 2 products with 2 opening-stock receipts; 2 skipped, 1 with errors." Product list shows Import Test Soap stock 20, Import Test Tea stock 15, Test Item stock 9; dashboard Active products = 3. Note: the production origin initially served the stale service-worker shell without the Bulk Import menu; closing all tabs for the origin activated the update.
- Offline checkout: `POS_OFFLINE_SIGNING_KEY` verified present in Vercel production env (all 8 API settings present); Settings → Offline Devices opens with device registration available and no plan blocker. No device registered yet.
- Weekly backup: `.github/workflows/db-backup.yml` added — Sundays 21:00 UTC (Monday 02:00 PKT) plus manual dispatch, `pg_dump` custom format in a `postgres:17` container, uploaded as a private-repo artifact with 90-day retention. Needs the `POS_BACKUP_DATABASE_URL` repository secret (session-pooler URL for the `postgres` role) before the first run; Talal adds it after resetting the database password.
- **Remaining Phase A work.** Talal: change the app password shared in chat, reset the Supabase database password, add the backup secret in GitHub. Then run the backup workflow once manually to verify. Phase B (T1.4 Windows/Android acceptance) and Phase C (domain, receipt email, paid tiers) follow.

## Phase B: Windows installer and Android APK built - 2026-12-13

- Windows preview installer built on GitHub Actions with production API/Supabase inputs (run 49018588321, commit `0d48fbb`): build, silent install and smoke test passed; artifact `pos-pro-windows-preview-x64` (116 MB). Unsigned preview — Windows may warn about unknown publisher; signing certificate needed before public launch.
- The Muse GitHub App cannot push `.github/workflows/*` (403, no workflows permission, and installation permissions cannot be extended by the user). Both workflow files were therefore created through the GitHub web editor on `main`: `android-preview.yml` (`b4c3886`) and `db-backup.yml` (`af7a5c3`). Future workflow changes need the same route.
- Android preview APK built successfully (run 49019423857): debug APK artifact `pos-pro-android-preview` (25.4 MB) with production API/Supabase inputs. Debug-signed; a release keystore (backed up by Talal) is required before Play Store / public distribution.
- Weekly backup workflow is now on `main` and will run Sundays 21:00 UTC; it still needs the `POS_BACKUP_DATABASE_URL` secret, otherwise the run fails with a clear message.
- **Remaining Phase B work.** Talal to install the Windows preview and Android APK on real devices and confirm sign-in + a sale; Bluetooth printer/hardware tests need a pilot shop. Password changes and backup secret still pending (Talal deferred passwords on 2026-12-13).

## Tier 2: reports pack - 2026-12-13

- Four pending catalog entries are now working screens (catalog 129/221 working, 92 pending): **Product-wise Sales**, **Category-wise Sales** and **Cashier-wise Sales** under Reports → Sales Reports (`sales.read`), and **Expense Reports** under Reports → Financial Reports (`accounting.read`). All are online-only, use the shared report filters (from/through/branch, default current month and current branch), show totals, and export CSV like the existing sales report.
- API: `GET /reports/sales-by-product`, `/reports/sales-by-category`, `/reports/sales-by-cashier` and `/reports/expenses`, same 366-day range and branch filter as existing reports, tenant isolation via `inBusiness`. Product/category rows show sold/returned/net quantity and amounts on the undiscounted, pre-tax line-total basis used by receipts; full returns reverse every line and partial returns prorate the line total by returned quantity, matching the partial-return quote. Returns use their posting date. Products without a category group under `Uncategorized`. The cashier report reuses the sales-report amounts and attributes returns to the cashier who made the original sale, consistent with branch reporting. The expense report groups by expense account over `expense_date`, counts original entries, and subtracts reversals for the net.
- Migration `0053` adds a SELECT policy so the runtime can read identity rows of active members of the context business (the foundation policy only exposed the caller's own row, which would have dropped other cashiers from the report join); a cashier who left is labelled `Former team member`.
- Verification: root `pnpm lint` (9 tasks), `pnpm typecheck` (8), `pnpm test` (7) and `pnpm build` (5) all passed; API unit tests 36 → 40 with new report query/aggregation tests. Database/API integration and Playwright suites were not run — they need the isolated Supabase setup, still outstanding.
- **Remaining work.** Apply migration `0053` to the hosted database on deploy, then live-test all four reports on Talal Super Mart against the known data (Test Item sale PKR 500, imported Soap/Tea stock, PKR 200 test expense) and reconcile cashier totals with the daily sales report. Customer-wise Sales and Income Reports remain pending in the catalog.

## Tier 2: barcode label printing and price lists - 2026-12-13

- **Products → Pricing and Barcodes → Barcode Label Printing** and **Price Lists** are now working screens (catalog 131/221 working, 90 pending), replacing their placeholders. Both are `products.read`, online-only, and reuse the existing product export endpoint (active products, tenant-scoped by `inBusiness`); no API or schema change.
- Label printing: search products by name/SKU/barcode, select with a per-product label quantity (select-shown/clear helpers), toggle price and business name, preview the first page, and print. The label shows product name, price, SKU and a Code 128 barcode of the product barcode, falling back to SKU. Layouts: A4 sheets of 24 (63.5 × 33.9 mm), 65 (38.1 × 21.2 mm) and 14 (99.1 × 38.1 mm) labels with a skip-used-positions offset for partly used sheets, plus single-label thermal rolls at 50 × 30 mm and 40 × 30 mm via print CSS `@page` sizing. Caps: 500 labels per product, 2,000 per print. Values Code 128 cannot print are flagged on screen and print without bars rather than failing the batch.
- Barcodes are encoded client-side by a dependency-free Code 128 encoder (`apps/web/src/barcode.ts`, subsets B/C with digit-run packing and standard checksum) rendered as inline SVG with quiet zones; no new bundle dependency. Android shows a notice that label printing needs web/Windows (its printer path is receipt-only); Windows uses the desktop print bridge.
- Price Lists prints an A4 table (product, SKU, optional barcode, price) for the searched active products with business name and date.
- Verification: root `pnpm lint` (9 tasks), `pnpm typecheck` (8), `pnpm test` (8) and `pnpm build` (5) all passed. The web app gained a unit-test script (`node --test`); 9 new tests cover the Code 128 pattern table invariants, subset B/C encoding and checksum vectors, unprintable values, label-size sheet geometry, selection expansion caps and sheet pagination with skip. Database/API integration and Playwright suites were not run — they need the isolated Supabase setup, still outstanding.
- **Remaining work.** Deploy, then live-test on Talal Super Mart: print a small A4 sheet and one thermal-size label to PDF/printer, scan a printed barcode at checkout, and verify the price list print. Price Management and Barcode Generator remain pending.

## Tier 2: held transactions (park/resume sale) - 2026-12-13

- **Sales → Transactions → Held Transactions** is now a working screen (catalog 132/221 working, 89 pending), replacing its placeholder. Checkout gains a **Hold sale** button (online only): the cashier parks the current cart — items, quantities, selected customer, discount — with an optional label, and immediately starts a fresh sale. The Held Transactions screen lists the branch's parked carts (label, customer, held time, item/quantity counts, discount) with **Resume** and **Delete**.
- **Storage decision: server-side.** Migration `0054` adds `held_transactions` + `held_transaction_items`, modeled on the restaurant held-order tables (`0024`) but with direct RLS policies instead of definer functions, since no settlement invariant is needed: SELECT/INSERT/DELETE require `sales.write` in the tenant, INSERT also requires `created_by = context_user_id()`, and composite foreign keys pin branch/warehouse/customer/product to the same business. Server storage (over local-only) means any cashier at the branch can resume a cart, including from another counter during rush, and a browser crash loses nothing. Column/policy conventions were verified against the actual schema history (foundation + later migrations), per the bulk-import `created_at`/`created_by` lesson.
- **No financial effect until completed.** Holding writes only the draft rows and an audit entry (`hold`/`delete`, entity `held_transaction`); no stock movement, journal, or report entry exists. Prices are deliberately not stored: resume re-reads current price and sellable stock per line, drops archived products with an on-screen notice, and completes through the normal checkout path, which re-validates stock, discount permission, and tax rate. The held row is deleted after the sale is accepted or queued; re-holding a resumed cart replaces the old row.
- API: `GET/POST /businesses/:id/held-transactions`, `GET/DELETE /businesses/:id/held-transactions/:heldId`, all `sales.write` via `inBusiness`; a held discount additionally requires `sales.discount` and a held customer `customers.read`, mirroring sale creation. Carts are capped at 100 lines, each product once, positive quantities.
- Verification: root `pnpm lint` (9 tasks), `pnpm typecheck` (8), `pnpm test` (8) and `pnpm build` (5) all passed; API unit tests 40 → 44 with held-cart contract tests (label/customer/discount acceptance, empty/duplicate/oversized carts, bad quantities/discount/label, extras rejected, branch-required list query). Database/API integration and Playwright suites were not run — they need the isolated Supabase setup, still outstanding, so the migration and RLS policies have not yet executed against a real database.
- **Remaining work.** Apply migration `0054` to the hosted database on deploy (sha256 `392c92f7aaf428251054c1e24b7313456140dc22d928804aa59b558d7c920f31`), then live-test on Talal Super Mart: hold a cart with label/customer/discount, complete another sale, resume and complete the held cart, verify stock/journal/dashboard move only at completion, and delete a held cart. Quick Sale remains pending.

## Customer-wise sales and income reports - 2026-12-13

- Two pending catalog entries are now working screens (catalog 134/221 working, 87 pending): **Customer-wise Sales** under Reports → Sales Reports (`sales.read`) and **Income Reports** under Reports → Financial Reports (`accounting.read`), following the reports-pack pattern (shared from/through/branch filters, totals, CSV export, online-only).
- API: `GET /reports/sales-by-customer` reuses the sales-report event stream and amounts; rows are labelled from the customer name snapshot on the sale, sales without a customer group as `Walk-in`, and returns join back to the original sale so they net against that sale's customer. No customers join is needed, so there is no RLS gap and no migration. `GET /reports/income` mirrors the expense report over `income_entries` by `income_date` and income account, counting original entries and subtracting reversals; `income_entries` read RLS already requires `accounting.read`. Cashier/customer row netting is shared via `summarizeEventRows`.
- Verification: API unit tests cover customer/walk-in netting and income reversal netting (46 pass); root lint (9 tasks), typecheck (8), test (8) and build (5) all passed. Database/API integration and Playwright suites were not run — they need the isolated Supabase setup, still outstanding.
- **Remaining work.** Deploy, then live-test on Talal Super Mart: customer-wise rows should show the existing walk-in sale under `Walk-in` with totals matching the sales report for the period; income report shows an empty state until income is recorded, then entries/reversals net per account.

## Tier 2: Quick Sale - 2026-12-13

- **Sales → Quick Sale** is now a working screen (catalog 135/221 working, 86 pending), replacing its placeholder, and joins the Quick access bar. It is the fastest cash path for rush periods: tap frequent products to add, adjust quantity with +/− steppers (capped at sellable stock), then tap one tender button to complete. Tender buttons show the exact total first, then round cash amounts a customer would hand over (total rounded up to common note denominations), each labelled with its exact change due. Walk-in cash only — no customer, discount, split, card, or reference handling; those stay in New POS Sale. A search box reuses the checkout product search for anything off-grid.
- **Favorites decision: derived, not pinned.** No favorites table or migration. `GET /businesses/:id/quick-sale/products?branchId&warehouseId&limit` (`sales.write`, branch/warehouse asserted) ranks active products by the branch's own last-90-days sales (sale lines, then quantity, then recency) and fills remaining grid slots from the catalog by name, so a new shop gets a usable grid on day one and the grid self-tunes as sales accumulate. Pinning would need a table, RLS, and settings UI for a marginal gain over frequency at retail scale; revisit only if a pilot shop asks. Current price and warehouse sellable stock (including recipe stock) are read live per request.
- **Same posting path.** Completing submits the identical cash sale command through the shared `submit()` outbox as New POS Sale — same stock movement, balanced journal, receipt modal, idempotency key, tax-rate quoting/stale-rate review, and offline queueing. Offline, the grid falls back to the saved warehouse catalog with queued quantities deducted, exactly like checkout. If cash is disabled in Payment Methods settings, Quick Sale shows a clear unavailable notice pointing to New POS Sale; checkout-entitlement restrictions mirror checkout.
- Verification: root `pnpm lint` (9 tasks), `pnpm typecheck` (8), `pnpm test` (8) and `pnpm build` (5) all passed. New unit tests: API 46 → 48 (grid query contract, favorites ranking), web 9 → 12 (tender options/change exactness, cart totals with tax, quantity caps). Database/API integration and Playwright suites were not run — they need the isolated Supabase setup, still outstanding, so the favorites SQL has not yet executed against a real database.
- **Remaining work.** Deploy, then live-test on Talal Super Mart: grid should list Test Item / Import Test Soap / Import Test Tea (frequency, then catalog fill), tap-to-add with quantity steppers, complete an exact-cash sale and a round-tender sale verifying change due, stock decrement, journal and dashboard; disable cash in Payment Methods and confirm the unavailable notice; repeat one sale offline on a registered device and confirm it syncs.

## Tier 2: promotions - 2026-12-13

- **Sales → Promotions** is a new working screen (`promotions.manage`, online-only) and **Reports → Sales Reports → Discount Reports** replaces its placeholder (catalog 137/222 working, 85 pending; the total grows by one because Promotions is a new entry). Loyalty Management stays pending — points balances, earn/redeem rules, and liability accounting are their own slice, not a trivial add-on to offers.
- Offers: percentage off, fixed amount off, or buy-X-get-Y-free (product-scoped), scoped to all products, one category, or one product, with an optional validity window (start inclusive, end exclusive), minimum basket checked against the pre-discount subtotal, and an active flag. Eligible promotions stack, each computed on the original scoped line totals in exact minor units (percentage half-up, fixed capped at the scoped total, free units per complete group of whole units), applied oldest first and trimmed so revenue stays at least one minor unit. Deleting a promotion that already applied to a sale deactivates it instead, preserving history.
- **Server-authoritative pricing.** Checkout and Quick Sale preview from `GET /promotions/active` with a web mirror of the API engine (same test vectors both sides) and send the previewed total as `promotionDiscount`; the server recomputes inside the sale transaction under the checkout-pricing lock (promotion writes take it exclusively) and conflicts `PROMOTION_CHANGED` on a stale preview, like the tax rate — including offline sales synced after an offer started or ended, which go to review. Applying a promotion needs no permission beyond `sales.write`; managing offers needs the new `promotions.manage` (Owner/Admin/Branch Manager, following `sales.discount`; new businesses inherit it from default role seeding).
- **Recording.** Migration `0055` adds `promotions` + `sale_promotions` with RLS (checkout reads active offers with `sales.write`, managers write with `promotions.manage`, snapshots insert with `sales.write`) and `sales.promotion_discount_minor` distinct from the manual `discount_minor`. Receipts show each applied offer by name. Revenue, tax, and the balanced journal are net of both discounts. `ensure_complete_sale` now counts the promotion discount in the subtotal equation and requires snapshot rows to add up to it; the partial-return quote prorates manual and promotion discounts together so returned promoted items refund what was paid, and full returns still reverse exactly. Report discount figures are manual + promotion combined, net of returns; the new `GET /reports/discounts` breaks out manual vs promotion vs return-reversed with gross per-promotion rows.
- Verification: root `pnpm lint` (9 tasks), `pnpm typecheck` (8), `pnpm test` (8) and `pnpm build` (5) all passed. New unit tests: API 48 → 56 (percentage rounding, category/product scope, fixed cap, buy-X-get-Y groups, window/minimum-basket gating, stacking order and revenue floor, manual-discount headroom, contract field matching), web 12 → 16 (the same pricing vectors against the preview mirror, Quick Sale tax on discounted revenue). Database/API integration and Playwright suites were not run — they need the isolated Supabase setup, still outstanding, so migration `0055`, its RLS policies, and the widened return math have not yet executed against a real database.
- **Remaining work.** Apply migration `0055` to the hosted database on deploy (sha256 `e10db3387a88dab7c76ddf6f4964e23abca4f98a81b13c116e19bc86016bd1db`), then live-test on Talal Super Mart: create a 10% all-products offer and a buy-2-get-1 on Import Test Tea, sell through New POS Sale and Quick Sale verifying preview = receipt = journal revenue, stack a manual discount, check the Discount Report totals, partially return a promoted item and verify the refund nets the promotion share, deactivate the offers and confirm full-price sales resume. Loyalty Management, Price Management, and quotations remain pending.

## Tier 2: quotations (sales documents) - 2026-12-13

- **Sales → Transactions → Quotations** is now a working screen (catalog 138/222 working, 84 pending), replacing its placeholder. Sales Orders, Proforma Invoices, and Delivery Notes remain pending — they are separate documents with their own stock/dispatch semantics, not aliases of a quotation. The screen is online-only, readable with `sales.read` or `sales.write`, and lists the branch's quotations (number `QT-000001`, customer, status, validity date, items, total) with a status filter and pagination. Creating/editing happens in a modal: customer picker, product search with live stock, editable quantity and quoted unit price per line, optional discount and notes, validity date (default 14 days), and exact minor-unit totals preview including the current checkout tax rate. The detail view is printable (receipt-dialog print path plus Bluetooth text on Android, marked "not a tax invoice") and carries the status actions.
- **Lifecycle.** `draft → sent → accepted → converted`, `cancelled` from any open state; `expired` is derived from `valid_until` against the business-local day, never stored, so extending the date while draft/sent revives an expired quotation. Draft/sent quotations are editable (editing refreshes the quoted tax rate), accepted ones are frozen, and only draft/cancelled quotations can be deleted. Every transition and edit writes an audit entry. Nothing posts before conversion: no stock movement, journal, or report entry.
- **Conversion through the normal sale path.** An accepted quotation opens a locked checkout (quoted lines, customer, and discount fixed; only payment is chosen — cash, card, split, or on-account all work) and submits the ordinary sale command with `quotationId`, like a table order. Inside the sale transaction the quotation is locked, must be accepted and unexpired, and the sale must match it exactly (branch, warehouse, customer, discount, lines at quoted prices) or it conflicts `QUOTATION_CHANGED` / `QUOTATION_NOT_ACCEPTED`. Quoted prices are honored even if the catalog price moved, stock is re-validated by the normal path, tax is charged at the current checkout rate, and promotions never stack on a conversion, so the converted total is the quoted total at the current tax rate. The sale records `quotation_id` (unique per business) and the quotation settles to `converted` with the sale id in the same transaction — no double or half conversion; idempotent sale retries return the original receipt. Quoting or converting at non-catalog prices, or with a discount, requires `sales.discount`; selecting the customer requires `customers.read`.
- **Recording.** Migration `0056` adds `quotations`, `quotation_items`, and a lazily-created per-business `quotation_counters` (upsert on first quotation, so `create_business` needs no seeding change) with RLS following the held-transactions/promotions conventions (read `sales.read` or `sales.write`, write `sales.write`, insert requires `created_by = context_user_id()`, composite FKs pin branch/warehouse/customer/product/sale to the tenant, `(status = 'converted') = (sale_id IS NOT NULL)`), plus `sales.quotation_id`. Column/policy conventions were verified against the actual schema history (foundation + 0024 + 0054 + 0055).
- Verification: root `pnpm lint` (9 tasks), `pnpm typecheck` (8), `pnpm test` (8) and `pnpm build` (5) all passed. API unit tests 56 → 62 (exact pricing/tax rounding, derived expiry, transition table including expired-only-cancel, create/update/status/query contracts, sale-contract `quotationId` connected-only rules). Database/API integration and Playwright suites were not run — they need the isolated Supabase setup, still outstanding, so migration `0056`, its RLS policies, and the conversion settlement have not yet executed against a real database.
- **Remaining work.** Apply migration `0056` to the hosted database on deploy (sha256 `b914933579ddfc43168ed6a8b1cd3c2d3d11985828783b2e3b4e0ca006169c29`), then live-test on Talal Super Mart: create a quotation for a customer with Import Test Tea/Soap at a quoted price below catalog plus a discount, verify stock/journal/dashboard do not move, print it, mark sent then accepted, change the catalog price, convert with split payment verifying the quoted total, stock decrement, journal, and converted status with the sale number; confirm a second conversion is refused, an expired quotation cannot convert until its date is extended, cancelling works, and a cashier without `sales.discount` cannot quote or convert at non-catalog prices. Loyalty Management, Price Management, Sales Orders, Proforma Invoices, and Delivery Notes remain pending.
- **Live-test UI fixes (2026-12-13).** Three issues from the first live quotation run: the detail dialog's footer actions overflowed the narrow receipt dialog (Mark sent off-screen) because `.modal-actions` never wrapped — footers now wrap at narrow widths; after creating a quotation the list flashed the stale cached empty page, and after conversion it could render blank/stale until reload, because invalidation was fire-and-forget and the editor/checkout closed before the refetch landed. The quotations refresh is now awaited before the editor closes (clearing any status filter for a new draft) and before returning from the conversion receipt, also invalidates cached quotation details, and the list shows a skeleton instead of the empty state while a refetch is in flight. Root `pnpm lint` (9 tasks), `typecheck` (8), `test` (8) and `build` (5) all pass.

## Tier 2: loyalty points - 2026-12-13

- **Contacts → Customers → Loyalty Management** is now a working screen (catalog 139/222 working, 83 pending), replacing its placeholder. It is online-only under the new `loyalty.manage` permission and carries the programme settings (enable toggle, points earned per amount spent, value per point, minimum points to redeem; versioned save like receipt settings), member balances with lifetime earned/redeemed and last activity, programme totals (members, points outstanding, outstanding value at the current rate, redeemed value), and per-member points history. The customer screen shows the same balance and recent history (hidden until the programme is on or the customer has activity). Customer Statements remains pending.
- **Permission decision: `loyalty.manage`, not `settings.manage`.** Like promotions, loyalty is a sales lever a branch manager runs day to day, while `settings.manage` is Owner/Admin-only (default role seeding grants Branch Manager everything except `settings.manage`). The new permission is granted to Business Owner, Business Admin, and Branch Manager for existing businesses, and new businesses inherit it from default seeding. Redeeming needs no extra permission beyond `sales.write` plus `customers.read` to select the customer; earning is automatic.
- **Earn and redeem.** Settings are seeded disabled per business with retail defaults (1 point per PKR 100, PKR 1 per point, minimum 100 points). A completed sale with a selected customer earns whole points on the net amount paid (the total after manual, promotion, and loyalty discounts, including tax; fractional points dropped); walk-in sales earn nothing, so Quick Sale (walk-in only) does not participate. Redemption at New POS Sale is a payment-like discount: balance, redeem input with a maximum helper, exact preview, and points-earned preview at checkout, with clear receipt lines for points redeemed and earned. The sale command carries `loyaltyPointsRedeemed` plus the previewed `loyaltyDiscount`; the server recomputes from current terms and the ledger balance inside the sale transaction (customer locked, so concurrent redemptions serialize and the balance never goes negative) and conflicts `409 LOYALTY_CHANGED` on any stale preview — rate changed, balance changed, programme switched off, below the minimum, or larger than the sale allows (redemption must leave one minor unit of revenue, like promotions) — exactly like `PROMOTION_CHANGED`, so a queued sale synced after a change goes to review. Redemption requires a selected customer at connected checkout (offline checkout is walk-in cash only, so loyalty is online-only by construction; a queued command carrying redemption is rejected into synchronization review) and never applies to a quotation conversion, although a converted quotation still earns. Held carts do not store a redemption; it is chosen when the resumed sale completes. Points do not expire in this slice — expiry needs lot tracking and a scheduled job.
- **Recording.** Migration `0057` adds `loyalty_settings` (seeded for existing businesses, trigger-seeded for new ones, like payment methods), `sales.loyalty_discount_minor` plus redeemed/earned point snapshots, and the append-only `loyalty_point_entries` ledger (`earn`/`redeem` per sale, `return_clawback`/`return_restore` per return; one entry per kind per sale or return, so sale and return retries are idempotent; no update/delete grants). RLS follows the promotions/payment-methods conventions (settings read by any context-business member, written with `loyalty.manage`; entries read with `customers.read`, `loyalty.manage`, or `sales.return` (the return path reads the balance inside its transaction), inserted by the sale path with `sales.write` and the return path with `sales.return`). Revenue, tax, and the balanced journal are net of manual, promotion, and loyalty discounts; earned points post no journal, so outstanding-points value is a memo figure, not an accrued liability. `ensure_complete_sale` now counts the loyalty discount in the subtotal equation and requires the ledger entries to match the redeemed/earned snapshots. Report discount figures are manual + promotion + loyalty combined, net of returns, and the Discount Report breaks out loyalty redemption.
- **Return rule.** Partial returns prorate the manual, promotion, and loyalty discounts together in the refund (the 0055 quote math widened), and points adjust on the same returned-subtotal share — cumulative, half-up, minus what earlier returns already adjusted, so partial returns settle exactly at full return. Redeemed points are restored first, then earned points are clawed back capped at the resulting balance: a customer who already spent the points never goes negative, the unrecoverable share is written off, and a later return of the same sale can still recover it if the balance allows. The adjustment posts inside the return transaction (customer locked before the return posts, matching the sale lock order), the partial-return quote and full-return preview show it, and the return receipt records it.
- Verification: root `pnpm lint` (9 tasks), `pnpm typecheck` (8), `pnpm test` (8) and `pnpm build` (5) all passed. New unit tests: API 62 → 70 (earn flooring, redeem value/checks/headroom, full and partial return proration settling exactly, clawback cap and restore-first, settings contract bounds, sale-contract customer/connected-only redemption), web 16 → 18 (the same earn/redeem preview vectors against the mirror). Database/API integration and Playwright suites were not run — they need the isolated Supabase setup, still outstanding, so migration `0057`, its RLS policies, and the widened return math have not yet executed against a real database.
- **Remaining work.** Apply migration `0057` to the hosted database on deploy (sha256 `f6b6ab8a36c1635d0a20557c4b43970aaa88ed0570322c0458611636b1ed3c47`), then live-test on Talal Super Mart: enable the programme (1 point per PKR 100, PKR 1 per point, minimum 5 for the test), sell to a selected customer verifying points earned on the receipt and the customer-screen balance, redeem points on the next sale verifying preview = receipt = journal revenue and the reduced balance, try redeeming more than the balance and below the minimum, stack a promotion with a redemption, partially return a loyalty sale verifying the refund nets the loyalty share and points claw back/restore proportionally, fully return another and verify exact settlement, disable the programme and confirm earn/redeem stop while balances remain, and confirm a cashier without `loyalty.manage` cannot open Loyalty Management but can still redeem at checkout. Price Management, Sales Orders, Proforma Invoices, Delivery Notes, and Customer Statements remain pending.

## Emerald Fresh UI redesign - 2026-12-13

- Owner feedback ("softwaree ka maza nai aya bht slow ha... UI zra b axha nai lga") made speed and UI quality the top priority. From five design concepts he chose **Design 1 — Emerald Fresh** with accordion sub-menus expanding inline below their group. This explicitly replaces the earlier top-navigation rule (recorded in `AGENTS.md`).
- Shell: dark green left sidebar (brand + business name, prominent Quick Sale / New Sale CTA, grouped accordion menu mapped from the existing catalog — every entry preserved, pending entries still hidden, active sub-item pill-highlighted, group containing the active view auto-expands, branch/warehouse/online/user footer), collapsible to an icon rail (persisted; also in Appearance settings), and a drawer with scrim below 1024px. Slim header keeps page title, business/branch/warehouse selectors, global search, connection status, theme, and profile. The quickbar row was removed; its actions live in the sidebar CTA, dashboard quick-action tiles, menu, and search. `TopNavigation.tsx` deleted.
- Design system: emerald palette in both themes (dark theme is deep green-charcoal), white content, rounded 14px cards, dashboard KPI accent bars and quick-action tiles, larger checkout/Quick Sale product tiles with sticky cart, huge total, and prominent pay/tender buttons, restyled tables/forms/dialogs/badges/empty states/auth screens. System font stack only (offline/PWA safe); print styles for receipts, barcode labels, and price lists unchanged. Platform admin shell keeps its layout, recolored.
- Perceived speed: skeleton shimmer without layout shift, CSS-only transitions (reduced-motion respected), no new dependencies, no API/data-logic changes. Web bundle: dist 1,567,130 → 1,582,258 bytes (+1.0%); index JS 323,722 → 323,753 bytes (sidebar offset by TopNavigation removal); CSS 40,513 → 55,004 bytes.
- Verification: root `pnpm lint` (9 tasks), `pnpm typecheck` (8), `pnpm test` (8), `pnpm build` (5) all passed. No visual/browser verification was available in this environment, so layout must be checked live after deploy: dashboard, checkout, Quick Sale, a report table, a dialog above the sidebar, collapsed rail, mobile drawer (≤1024px and phone width), dark mode, Electron and Android shells, and receipt/label printing.

## Emerald Fresh responsive layout fixes - 2026-12-13

- Live check at 1161x700 found header overlap (search field colliding with the Online badge), badly truncated scope selectors and page title, dashboard KPI amounts wrapping mid-number, Quick Sale tiles truncating product names/stock, and sidebar labels truncating.
- Fixes are CSS-first (`apps/web/src/styles.css`) plus tooltip attributes: header children may shrink without overflowing, profile/connection text and the Ctrl-K hint hide below 1440px, and below 1240px the scope selectors move to a full-width second header row so business/branch/warehouse names and the page title show in full; KPI grid reflows via `auto-fit` (5→4→3 columns) with `nowrap` amounts and a gentler font clamp; product tiles wrap names to two lines with full stock text and an unsqueezed price, checkout stacks below 1100px; sidebar labels wrap with tooltips.
- Verification: root `pnpm lint` (9 tasks), `typecheck` (8), `test` (8) and `build` (5) all pass. Widths reasoned through at 1024/1161/1366/1920; live re-check at 1161x700 still needed after deploy.
