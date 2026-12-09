# Roadmap

| Phase | Scope | Completion gate |
| --- | --- | --- |
| 1. Foundation | Workspaces, PostgreSQL migrations, Supabase Auth, business onboarding, membership and permissions, dashboard, catalog, horizontal navigation, internal tabs, and seeded development | A verified account creates or opens an authorized business and can manage products according to its grants. A different tenant cannot read or change its records. |
| 2. Core POS | Opening stock, sale history, receipts, stock movements, balanced ledger, customer contacts, cash, card and bank transfer checkout with split payments, fixed discounts, and business-wide tax-exclusive calculation implemented. | Concurrent and repeated checkout requests preserve stock and produce one balanced posting per accepted sale. Single and split payments reconcile to receipts, tender accounts, revenue, and tax. |
| 3. Inventory and purchases | Completed. Supplier records, purchase orders, goods received notes, warehouse transfers, adjustments, counts, weighted-average costing, batches, expiry, and serial history. | Physical balances, movements, and the Inventory account reconcile across receiving, transfers, adjustments, counts, and checkout. |
| 4. Accounting and reporting | Completed. Full and partial sale returns, supplier invoices and payables, customer receivables, reconciled register shifts, period closing, financial statements and CSV export. | All reports reconcile to posted entries and reversals. |
| 5. Offline synchronization | Completed. Approved browser devices, signed warehouse catalog and lease, durable cash outbox, receipt recovery, and manager reconciliation. | An authorized offline cash sale survives restart, retries safely, and displays the resulting receipt or reconciliation status. |
| 6. Windows | In progress. Electron, system printing, SQLite checkout storage, and an x64 NSIS preview installer are implemented. Signed release packaging and manual updates are implemented. Windows installation, signed upgrade, and peripheral acceptance remain open. | The installed app starts offline, retains its queue through a signed upgrade, and passes printer and scanner checks. |
| 7. Android | In progress. Native SQLite checkout storage, encrypted sessions, camera scanning, Android account email links and Bluetooth receipt printing are implemented. Verified host configuration, live email, physical printer acceptance and the signed release remain open. | Debug APK and signed AAB pass checkout, restart, camera, email and printing tests on supported devices. |
| 8. Commercial SaaS | In progress. Separate platform administration, manual subscriptions, change history, checkout licensing and in-app support cases are implemented. Billing, wider entitlements and marketing remain open. | Entitlements, billing events and support access are verified across isolated tenants. |
| 9. Industry modules | In progress. Multiple industry modules can be enabled together. Standalone production and connected recipe inventory, apparel styles, electronics claims, restaurant kitchen stations and floor plans are implemented. The [Phase 9 checklist](docs/PHASE_9_CHECKLIST.md) tracks the remaining production and industry workflows. | The [Phase 9 acceptance criteria](docs/PHASE_9_REQUIREMENTS.md#21-phase-9-acceptance-criteria) are verified. |
| 10. Analytics and integrations | Branch forecasts, grouped sales and payment method reports with CSV, a transaction feed and confirmed receipt email are implemented. Live receipt delivery and merchant-provider integration remain open. | Recommendations are labeled, sensitive operations remain approval-gated, and provider integrations are tested. |
| 11. Production readiness | In progress. A local load and security smoke check, database restore drill and staging acceptance steps are available. Hosted acceptance and hardware certification remain open. | The commercial acceptance checklist passes in a deployment with production-equivalent infrastructure. |

## Current milestone

The [Phase 9 requirements](docs/PHASE_9_REQUIREMENTS.md) define its scope and acceptance criteria. The [implementation checklist](docs/PHASE_9_CHECKLIST.md) records what has shipped, what has been tested and what remains.

The horizontal menu catalog tracks the requested Dashboard, Sales, Products, Inventory, Purchases, Contacts, Accounts, Reports, HR and Employees, Administration, Settings and Help hierarchy. Available actions use the existing business rules or the new catalog export, warehouse alerts, chart of accounts, date-grouped sales and register reports. The rest of the entries stay in the catalog pending their workflows. HR, expanded sales and purchasing documents, wider accounting, business administration and advanced reporting remain open, along with the provider and hardware gates below.

Phases 1 through 3 are complete for the defined roadmap scope. Purchase orders support partial receiving and cancellation of unreceived quantities. Inventory operations record posted documents and preserve batch and serial identity. Stock Valuation reconciles the selected warehouse to its movement ledger and business-wide stock to the Inventory account.

Phase 4 reports reconcile to the posted journals. Supplier invoices clear Goods Received Not Invoiced from matched receipts, and credit checkout links customer receivables to the original sale. Payments and corrections post separately. Partial returns preserve stock traceability and exact refund totals. Register closes record a drawer count against posted receipts and refunds. Accounting period closes prevent subsequent postings to closed dates.

The expanded Accounts menu opens Journal Entries, General Ledger and Cashbook. Journal Entries shows balanced account lines and lets authorized users post a manual journal or its linked reversal in an open period. The General Ledger shows exact opening, running and closing balances. Cashbook anchors the same workflow to the posted Cash account. **Sales → Cash Register → Cash In / Cash Out** records drawer transfers and reversals and reconciles them in daily closing. **Accounts → Controls → Cash Reserve Reconciliation** records branch reserve counts against these drawer movements, with variance reasons and history. **Accounts → Bank Reconciliation** matches posted Bank Transfers entries to manually entered statement balances and keeps a history of matches and reopened statements. Multiple bank accounts, provider settlement reconciliation and a separate cash-flow statement remain open.

Phase 5 verifies offline startup with an approved browser's signed warehouse preparation. Reconnecting with the same account posts valid walk-in cash commands and makes the official receipt available in Sale Synchronization. Changed prices, invalid claims and revoked leases leave the original command in review. Managers can record a resolution that prevents subsequent posting of that command. The current browser stores one prepared warehouse per account.

Phase 6 now builds a Windows x64 NSIS preview installer. Its staged app passed launch, simulated printer dispatch, and SQLite restart checks using Electron on macOS. The preview has a separate profile. A signed build puts update controls in **Help → About** and verifies the publisher before starting the installer.

Verify the installed preview on Windows, then test an upgrade from one signed release to a newer signed release with a pending offline sale. The signed test needs a signing identity, an HTTPS release feed, and a Windows workstation. Physical printer and scanner tests require the target devices. [Deployment](DEPLOYMENT.md) lists the Windows release checks. Phase 7 covers the Android app.

Phase 7 packages the shared workspace into an Android app with the existing horizontal menus. A verified account signs in with Android Keystore-backed session storage. The checkout camera action puts the decoded barcode into product search. Native SQLite persists checkout commands and receipt acknowledgements. An existing WebView queue imports once per workspace. Android App Links handle account confirmation and recovery when configured, and sale and return receipts send to paired Bluetooth Classic ESC/POS printers. Verify the live email callback domain and signed installation on target hardware.

Phase 8 adds a separate `/admin` console for platform administrators. An administrator can search businesses, change checkout plans and expiry, and inspect the audit history. PostgreSQL enforces active checkout access and the offline entitlement on sales and authorization. Managers open support cases from **Help → Support**, and the platform team can reply, resolve or reopen a case in `/admin`. Phase 8 continues with provider billing events, wider plan entitlements and marketing workflows.

In clothing businesses, use **Products → Product Catalog → Apparel Styles** to edit style details, link existing products to size and color choices, and create batches of variants together. Each variant uses its own SKU, barcode, price and warehouse balance.

In electronics businesses, set the warranty period in the product editor and open **Sales → Transactions → Serial Warranties** to look up a sold serial. Open a claim from a covered serial and record its service history in **Warranty Claims**. The recorded term stays attached to its receipt through product changes, returns and resales.

Businesses with Restaurant enabled can arrange tables by area and floor position, open their orders from the floor plan and transfer an open order to a free table in the branch. **Sales → Transactions → Kitchen Board** tracks preparation, readiness and service. **Recipes** defines ingredient use. **Inventory → Stock Operations → Production Orders** schedules standalone preparation and posts actual yields to warehouse stock. Checkout draws from prepared stock and makes up a shortfall from ingredients. Advanced production and wider industry workflows remain in the Phase 9 checklist.

Phase 10 adds **Dashboard → Analytics → Sales Forecast** and **Sales Report**. Choose 7 or 14 days of estimates, or group exact posted sales and returns by day, week, month or branch and download CSV. Authorized integrations can consume the paginated transaction feed. Cashiers can confirm an address and email an original receipt when the provider is configured. Merchant authorization and settlement still require the selected provider and its staging credentials. Verify receipt delivery using the deployment's sender domain.

Phase 11 adds an isolated database restore drill and a production-mode local smoke check for headers, access boundaries and concurrent reporting reads. The release gate still requires staging infrastructure, provider backup and restore verification, an independent security review, and acceptance on physical target devices. [Deployment](DEPLOYMENT.md) · [Backup and recovery](BACKUP_AND_RECOVERY.md)

## Verification

Run these commands with the isolated environment described in [TESTING.md](TESTING.md).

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
CI=1 PLAYWRIGHT_CHANNEL=chrome POS_E2E_WEB_PORT=5181 POS_E2E_API_PORT=3011 pnpm test:e2e tests/e2e/platform.spec.ts
CI=1 PLAYWRIGHT_CHANNEL=chrome POS_E2E_WEB_PORT=5181 POS_E2E_API_PORT=3011 pnpm test:e2e --grep 'nested Help menu|separate platform console'
pnpm --filter @pos-pro/desktop test:smoke
pnpm audit --prod --audit-level=high
POS_RELEASE_API_URL=http://127.0.0.1:3012/api pnpm test:release
pnpm db:restore:drill
pnpm --filter @pos-pro/desktop package:win
POS_DESKTOP_SMOKE_APP_DIR="$PWD/apps/desktop/dist/windows-app/preview" pnpm --filter @pos-pro/desktop test:smoke
pnpm --filter @pos-pro/android apk:debug
pnpm --filter @pos-pro/android bundle:release
pnpm --filter @pos-pro/android exec node scripts/gradle.mjs lintDebug
ANDROID_SERIAL=emulator-5580 pnpm --filter @pos-pro/android test:smoke
git diff --check
```

See [PROGRESS.md](PROGRESS.md) for results and environment limitations.
