# POS Pro

POS Pro is a point-of-sale and business operations workspace. The responsive web application includes a dashboard, product and customer records, checkout with split payments and printable receipts, supplier orders, and goods receiving. Inventory tools cover warehouse transfers, adjustments, counts, batch and serial history, expiry, and valuation. See [the milestone record](PROGRESS.md) for verification and release status.

## Run locally

Install Node.js 22.19 or newer on the 22.x LTS line, pnpm 10.34.9, Docker with Compose, and the [Supabase CLI](https://supabase.com/docs/guides/local-development). Run from this directory:

```bash
pnpm install --frozen-lockfile
supabase start
cp .env.example .env
supabase status
```

Copy the local Supabase publishable key (or legacy anon key) into both `SUPABASE_PUBLISHABLE_KEY` and `VITE_SUPABASE_PUBLISHABLE_KEY` in `.env`. The provided URLs match the configuration in `supabase/config.toml`. Then run:

```bash
pnpm db:provision
pnpm db:migrate
pnpm dev
```

Open [POS Pro](http://localhost:5173) and register an account. Confirm the address in the local email inbox printed by `supabase status`, then complete business setup. Swagger is at [API documentation](http://localhost:3000/api/docs). Use `supabase stop` to stop the local services and retain the database volume.

## Seed local demo data

Set `DEMO_SEED_ENABLED=true` and put the local Supabase secret (or legacy service role key) in `SUPABASE_DEMO_ADMIN_KEY`. Run `pnpm db:seed`. The seed creates the demo Auth accounts if needed and loads a separate set of sample business records. The email addresses and password are in `.env.example`. The owner can switch among the sample businesses. The cashier has a limited role in one business.

## Prepare an offline workstation

Set `POS_OFFLINE_SIGNING_KEY` in the API environment to a base64-encoded DER PKCS#8 P-256 private key. For local development, generate and write the key once into the existing ignored `.env`.

```bash
node --input-type=module -e 'import {generateKeyPairSync} from "node:crypto"; import {appendFileSync,readFileSync} from "node:fs"; if (!/^POS_OFFLINE_SIGNING_KEY=.+/m.test(readFileSync(".env","utf8"))) appendFileSync(".env","\nPOS_OFFLINE_SIGNING_KEY="+generateKeyPairSync("ec",{namedCurve:"prime256v1"}).privateKey.export({format:"der",type:"pkcs8"}).toString("base64")+"\n")'
```

Restart the API. Open **Settings → Checkout → Offline Devices**, register the browser, and ask a business manager to approve it if needed. Prepare the selected warehouse before going offline. The lease lasts up to eight hours and ends by business-local midnight. Reconnect with the same account to post saved cash sales and retrieve official receipts.

## Desktop development

Build the standalone Electron shell and its bundled web assets, then launch it from the workspace.

```bash
pnpm build
pnpm --filter @pos-pro/desktop start
```

The bundled shell uses `pos-pro://app`. Add that origin to the API's `WEB_ORIGIN` allowlist and configure the identity provider to allow the desktop origin and relevant redirect URLs. For local web development with the existing localhost Auth configuration, launch the shell against the running Vite server.

```bash
POS_DESKTOP_DEV_URL=http://localhost:5173 pnpm --filter @pos-pro/desktop start
```

The renderer shares the web workspace and opens the system print dialog for receipts and inventory documents. Electron stores queued sales, receipt references and manager review decisions in the desktop profile's SQLite outbox. When a previously used desktop workspace opens, its existing IndexedDB queue is imported once for that API, account and business.

Build the Windows x64 preview installer with `pnpm --filter @pos-pro/desktop package:win`. The installer is written to `apps/desktop/dist/windows/preview`. Follow [deployment](DEPLOYMENT.md) for signed releases and the update feed.

## Android development

With JDK 21, Android SDK 36, and public HTTPS API and Supabase settings, run `pnpm --filter @pos-pro/android apk:debug`. The debug APK is written to `apps/android/android/app/build/outputs/apk/debug/app-debug.apk`. Android retains checkout commands and receipt references in private SQLite. See [deployment](DEPLOYMENT.md) for the Android API allowlist and [testing](TESTING.md) for emulator verification.

## Platform administration

Open [the local platform console](http://localhost:5173/admin) with a verified account granted platform access. The console manages checkout subscriptions, their audit history and the business support queue. In the business workspace, managers can open cases from **Help → Support → Support Cases**. Follow [deployment](DEPLOYMENT.md) to grant or revoke an administrator.

## Sales reports and receipt email

Use **Dashboard → Analytics → Sales Report** to group and export posted sales and returns. The [API documentation](API_DOCUMENTATION.md) covers the transaction feed and receipt email confirmation. Receipt delivery is enabled through the server configuration in [deployment](DEPLOYMENT.md).

## Verify

```bash
pnpm lint
pnpm typecheck
pnpm test
pnpm build
POS_DATABASE_INTEGRATION=1 pnpm --filter @pos-pro/database test:integration
pnpm --filter @pos-pro/api test:integration
pnpm exec playwright install chromium
pnpm test:e2e
```

The production web build includes the service worker. Run `pnpm --filter @pos-pro/web preview` to inspect it after building. Local service endpoints and Supabase keys must match the environment when the web bundle is built.

See [architecture](ARCHITECTURE.md), [database schema](DATABASE_SCHEMA.md), [API](API_DOCUMENTATION.md), [deployment](DEPLOYMENT.md), and [testing](TESTING.md).
