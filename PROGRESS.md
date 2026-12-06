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
- Docker, the Supabase CLI, and `pg_isready` are not installed in this environment, so local Supabase provisioning, database integration, seed verification, and Playwright end-to-end verification remain pending here.

## Remaining release work

Complete the additional payment types, tax and discount rules, purchases, returns, inventory transfers, financial reporting, device authorization and full offline access, advanced administration, licensing, native installers, commercial hosting, backups, and physical hardware verification. The README documents the runnable milestone. See [ROADMAP.md](ROADMAP.md) for release gates.
