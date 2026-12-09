# Testing

Run the baseline checks on Node.js 22.x LTS:

```bash
pnpm lint
pnpm typecheck
pnpm test
pnpm build
```

Run migrations and seed an isolated Supabase project following [README.md](README.md). With the default Playwright configuration, reserve ports 5173 and 3000 for the test servers.

```bash
POS_DATABASE_INTEGRATION=1 pnpm --filter @pos-pro/database test:integration
pnpm --filter @pos-pro/api test:integration
pnpm exec playwright install chromium
pnpm test:e2e
```

The database suite checks tenant scope and invariants under the restricted runtime role. The API suite exercises HTTP validation, permissions, customer history, payment retries, duplicate external references, and exact ledger accounts. Pricing coverage checks rate and discount permissions, half-up rounding on fractional sales, stale-rate rejection, ledger reconciliation, and receipt replay after a rate change. Split-payment coverage checks exact allocation, repeated methods with distinct references, retries that reorder payments, transaction rollback, and the browser receipt. The browser suite also covers workspace navigation, onboarding, product creation, catalog editing and assignment, cash checkout and reconnect, single card and bank transfer receipts, and checkout tax and discount receipts. The sync unit suite opens an IndexedDB outbox after restart and exercises acknowledgement, retained conflicts and account scoping.

Navigation coverage checks desktop overflow flyouts, keyboard selection and dismissal, guarded view URLs and mobile More dialogs. The browser also downloads an actual product CSV and opens tenant-scoped stock and accounting views. The API checks chart of accounts access, product export tenant boundaries, warehouse stock filters, year grouping and register filters.

Set `PLAYWRIGHT_CHANNEL=chrome` for an installed Chrome browser. To run alongside development servers, use `CI=1 PLAYWRIGHT_CHANNEL=chrome POS_E2E_WEB_PORT=5181 POS_E2E_API_PORT=3011 pnpm test:e2e`. Configure local Auth or its proxy to allow the test web origin if it uses an origin allowlist.

Inventory integration covers supplier roles and stale updates, partial receiving and retries, rejected over-receipts, serial and expiry allocation, transfers, adjustments, stale counts, exact account postings and valuation. The browser covers purchase order entry, batch receipt posting, transfer, adjustment, count, trace history and reconciliation. To verify an upgrade, run and seed migrations through `0006_split_tenders.sql` in an isolated test database before applying `0007` through `0009`. Repeat migration and seed commands to check that existing records are preserved.

Sale return integration covers scoped permissions, exact cash and noncash reversal, duplicate refund references, repeat commands, the original tax rate, restored serials, and inventory and dashboard reconciliation. The Chrome suite posts a cash return from the original receipt and opens it through the nested Sales menu.

Synchronization coverage verifies the IndexedDB upgrade from pending commands and a timestamp, scoped receipt references, retained review entries, and browser receipt lookup after reconnection and reload. The Chrome suite also verifies that changing a product price while a cash command is offline leaves that command in review with the server's reason and creates no sale.

When a manager resolves a conflict on the same device, the Chrome test verifies that the accepted resolution is saved in checkout storage before a reload. Other devices still retrieve the manager's decision through the existing review polling.

Set the server-only offline signing key as described in [README.md](README.md) before running the device and prepared-browser checks. The integration suite covers manager approval, lease signing, tampered and revoked command rejection, receipt replay after revocation, and final manager disposition. Chrome prepares a warehouse, restarts offline, searches its saved catalog, posts a cash sale, and reopens the official receipt after reconnection.

Accounting coverage matches supplier receipts to payables, posts partial supplier and customer payments, verifies reversal journals, checks register totals against posted cash transactions, and tests closed-period rejection. The partial return checks cover stale quotes, exact original tax and discount allocation, tracked stock restoration, and one final reversal of the remaining balance. Chrome verifies accounting CSV downloads and both full and partial returns.

Ledger coverage checks exact balanced journal detail, opening balances, page-independent running balances, missing records, tenant isolation and rejected direct PostgreSQL reads without the grant. Chrome opens the three Accounts destinations, drills into a posted sale, switches the ledger to Inventory and downloads the displayed Cashbook page.

Manual journal coverage checks exact three-line postings, balanced totals, restricted accounts, business-local dates, closed periods, replay with reordered lines, tenant and runtime access, blocked direct line appends and competing reversals. The API checks the inverse lines and reconciles cash, expenses and statements. Chrome enters a journal from Accounts, balances it with a third line, records a reason for reversal and follows the link back to the original.

Bank reconciliation coverage checks signed amounts, zero-activity statements, unmatched carryover, stale and competing commands, exact statement totals, reruns with the same command, tenant and role boundaries, and immutable match history after reopening. Chrome posts a journal, matches it from Accounts, verifies that a nonzero difference blocks saving and reopens the saved statement.

Drawer transfer tests cover idempotent replay, immutable history, exact clearing and cash lines, reversal and duplicate rejection, tenant access, competing withdrawals and simultaneous closing. Chrome records two transfers with the same details, records and reverses a cash drop, then closes the drawer and verifies its report and history.

Reserve reconciliation coverage checks read and write grants under the runtime role, opening after earlier transfers, branch isolation, opposite reserve directions, exact variance, unchanged journal totals for physical counts, historical movement links, safe retries and rejection of a stale revision even when offsetting transfers leave the same expected balance. The API races a transfer against a count. Chrome opens the Accounts workflow, records opening cash, posts drawer movements, requires a variance reason and opens the saved count's movements.

Apparel coverage checks clothing business scope, cashier write denial, cross-business product references, duplicate option rollback, exact sale amounts and separate stock for sibling SKUs. Chrome onboards a clothing business, opens the catalog from the nested top menu, adds two variants, receives stock for one SKU and completes checkout by barcode.

Apparel maintenance tests cover stale style edits, links to existing SKUs, and complete rollback when one variant in a bulk request conflicts. Chrome renames a style and creates two new variants in one submission.

Electronics coverage checks database permissions, exact serial lookup, frozen terms after product edits and sale retries, and serial-specific partial returns. The API verifies that reselling the returned unit records a new warranty and that sales with zero warranty days remain searchable. Chrome configures a warranty, adds serialized stock, sells a device, opens the warranty and its receipt, and verifies that returning the device updates its status.

Warranty claim tests cover intake replay, duplicate and returned-serial rejection, stale revisions, tenant isolation and recorded repair history. Chrome opens an eligible serial claim and records a service note before continuing the original receipt workflow.

Restaurant coverage checks table and order permissions, cross-business product rejection, one open order per table, stale revisions, and cancellation. The API attempts to post mismatched quantities and concurrently settle one table twice. It verifies rollback, a single paid receipt with exact totals and stock, and replay of the same command. Chrome holds an order, reloads, reopens checkout after a quantity edit, posts the payment, and opens the paid receipt from the table list.

Restaurant layout tests cover case-insensitive position collisions and stale table edits. Kitchen tests cover station selection, retry, superseded revisions, exact snapshots, table transfers, cancellation and kitchen work after payment. Chrome places a table on the floor, dispatches two revisions, and marks the corrected ticket ready.

Recipe checks cover exact ingredient cost transfer, expiry-aware batches, rollback on invalid payments, replay without duplicate ingredients, prepared stock after a return and matching inventory valuation. Industry configuration checks cover scoped settings access, unauthorized writes, compatible modules on one business, removal guards and stale versions. Chrome enables Restaurant in a supermarket workspace, then separately creates a recipe, posts a sale and reads the ingredient movement.

Production tests cover planning without deductions, cancellation, insufficient stock rollback, stale recipe versions, duplicate posts, batch selection and carrying value when actual yield differs from planned output. Chrome posts standalone production, opens its ingredient movements and sells a prepared item without another ingredient deduction. To run the focused browser check, use the isolated browser environment and add `--grep 'holds a restaurant table'` to `pnpm test:e2e`.

Sales forecast unit coverage checks weekday matching across leap day, exact large values, negative rounding and the minimum history. The API checks authorization, branch scope, business-local midnight, current-day exclusion, tax and return treatment, and exact 7- and 14-day totals. Chrome opens the nested Analytics menu, switches horizons, views history and verifies the empty state for a new business.

The custom sales report and transaction feed tests reconcile exact totals after a return, check a bounded range and page through timestamped events without duplicate IDs. Chrome groups a report by branch and reads the downloaded CSV. Receipt email coverage uses a loopback provider fixture that rejects the first request and accepts the retry. The API verifies the original payload and provider key are reused. Chrome verifies that reviewing the address makes no send request and that confirmation submits the receipt. Production delivery still requires a verified provider sender and a controlled inbox.

Payment method coverage compares split tenders and partial returns to exact reported amounts, checks credit sales and the exclusion of collections, verifies a return-only business date and checks tenant and branch boundaries. Chrome opens the report from the Sales Reports menu after split checkout, switches to all branches and reads the downloaded CSV.

The local release smoke check requires a production-mode API on loopback, seeded data, and local Auth credentials. It issues 160 authenticated reads across eight workers and checks latency plus production security behavior. The restore drill uses PostgreSQL client tools and disposable, loopback databases. See [deployment](DEPLOYMENT.md) and [backup and recovery](BACKUP_AND_RECOVERY.md) for commands and acceptance criteria.

Platform tests use the isolated PostgreSQL and Auth setup. The database suite checks administrative segregation, version conflicts, atomic audit entries, and enforced checkout and offline entitlements. The API suite checks denied tenant access for a platform administrator, pauses new checkout and recovers an existing receipt, and verifies access revocation. The browser test creates a verified test administrator, saves a subscription, opens its history, checks that an ordinary account is denied, and removes the temporary grant.

Support coverage checks tenant isolation, denied access for ordinary users, verbatim intake retries, stale-event rejection, role-tagged conversations, resolution, reopening and older event reads. Chrome creates and resolves a new case from the business Help menu and sends a reply from the platform console.

```bash
CI=1 PLAYWRIGHT_CHANNEL=chrome POS_E2E_WEB_PORT=5181 POS_E2E_API_PORT=3011 pnpm test:e2e tests/e2e/platform.spec.ts
```

The desktop unit suite checks trusted origins, SQLite reopen, transactional import, scope isolation, receipt retention and Windows release configuration. The desktop smoke test restarts the bundled Electron app and checks the SQLite queue, print IPC and update availability. Build the desktop app before setting `POS_E2E_DESKTOP=1` in the browser command above. That flag adds Electron checkout coverage for migration of an existing IndexedDB record, saving a cash sale offline, and retrieving the official receipt after restart.

```bash
pnpm --filter @pos-pro/desktop package:win
POS_DESKTOP_SMOKE_APP_DIR="$PWD/apps/desktop/dist/windows-app/preview" pnpm --filter @pos-pro/desktop test:smoke
```

The second command launches the staged preview bundle in the host Electron runtime. On Windows, install POS Pro Preview and set `POS_DESKTOP_SMOKE_EXECUTABLE` to its installed executable before running `pnpm --filter @pos-pro/desktop test:smoke`. The test uses an isolated temporary profile. See [deployment](DEPLOYMENT.md) for signed update acceptance and physical hardware checks.

Use a clean Android emulator for native smoke testing. Build and run with the public Android renderer settings described in [deployment](DEPLOYMENT.md).

```bash
pnpm --filter @pos-pro/android apk:debug
pnpm --filter @pos-pro/android exec node scripts/gradle.mjs lintDebug
ANDROID_SERIAL=emulator-5580 pnpm --filter @pos-pro/android test:smoke
```

The smoke test installs the debug APK and verifies that the bundled app opens, the native camera scanner opens and dismisses, and encrypted session data survives a process restart and can be removed. The native storage test also writes a SQLite checkout snapshot, rejects a stale update, reads it after restarting the app, and commits an acknowledgement. Sync unit coverage checks that importing a previous queue, concurrent writes and receipt acknowledgement preserve the entire scope. For device acceptance, sign in against the staging API, scan an in-stock item, finish checkout, then repeat with a prepared offline warehouse.

Set `VITE_ANDROID_AUTH_CALLBACK_URL`, `VITE_SUPABASE_URL` and `VITE_API_URL` for the debug build and pass the same values to native smoke. The emulator sends synthetic App Link intents to the configured callback. A local request fixture checks the PKCE challenge, rejects unrelated link hosts, drives the password reset screen and tests a cold-start callback. The native smoke also verifies rejection of malformed printer requests. Verify OS domain association and real email delivery against staging, then print sale and return receipts on a paired physical ESC/POS printer.

To verify email flows, register from the web app, open the confirmation link from the local Supabase inbox in the same browser, and finish onboarding. Sign out, request a password reset, open the recovery link from the inbox, and check that the new password signs in. This flow passed with a local Supabase Auth build and a loopback SMTP inbox.

Before release, expand coverage for parallel cashiers, interrupted writes, expired sessions, stale prices, low-stock conflicts, warning dialogs, assistive technology, printed output, backup restoration, and the target performance datasets. A hosted test database and actual peripherals are required for the corresponding deployment and hardware checks.
