# Testing

Run the baseline checks on Node.js 22.x LTS:

```bash
pnpm lint
pnpm typecheck
pnpm test
pnpm build
```

Run migrations and seed an isolated Supabase project following [README.md](README.md), stop any running web/API development servers on ports 5173 and 3000, then run:

```bash
POS_DATABASE_INTEGRATION=1 pnpm --filter @pos-pro/database test:integration
pnpm --filter @pos-pro/api test:integration
pnpm exec playwright install chromium
pnpm test:e2e
```

The database suite checks tenant scope and invariants under the restricted runtime role. The API suite exercises HTTP validation, permissions and transactional behavior. The browser suite covers workspace navigation, onboarding, product creation, catalog editing and assignment, checkout, and reconnection. The sync unit suite opens an IndexedDB outbox after restart and exercises acknowledgement, retained conflicts and account scoping.

To verify email flows, register from the web app, open the confirmation link from the local Supabase inbox in the same browser, and finish onboarding. Sign out, request a password reset, open the recovery link from the inbox, and check that the new password signs in. This flow passed with a local Supabase Auth build and a loopback SMTP inbox.

Before release, expand coverage for parallel cashiers, interrupted writes, expired sessions, stale prices, low-stock conflicts, warning dialogs, assistive technology, printed output, backup restoration, and the target performance datasets. A hosted test database and actual peripherals are required for the corresponding deployment and hardware checks.
