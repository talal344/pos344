# POS Pro

POS Pro is a point-of-sale and business operations workspace. The application uses one NestJS API, one Supabase Auth identity, and one PostgreSQL database. The first release surface is a responsive web application with a business dashboard, a product catalog with editable categories, brands, and units of measure, and an early cash checkout workflow. See [the milestone record](PROGRESS.md) for verification and release status.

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
