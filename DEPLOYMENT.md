# Deployment

The reproducible local environment uses Docker through the Supabase CLI. Follow [README.md](README.md) for setup. A hosted environment needs an administratively controlled Supabase project, an API host and static hosting for the web bundle.

1. Configure the Supabase Auth site URL and permitted redirects to the HTTPS web origin. Configure production email delivery and test signup, verification and recovery.
2. Make a PostgreSQL snapshot. Provision the dedicated runtime role with `pnpm db:provision` using matching direct PostgreSQL URLs, then run `pnpm db:migrate` as a deployment job. Set TLS certificate verification for hosted PostgreSQL and provision a connection limit appropriate for the number of API instances.
3. Build with `pnpm install --frozen-lockfile && pnpm build`. For the web build, set `VITE_API_URL`, `VITE_SUPABASE_URL`, and `VITE_SUPABASE_PUBLISHABLE_KEY`. `VITE_APP_NAME` and `VITE_APP_LOGO_URL` set the workspace name and displayed logo.
4. Deploy the API from the built workspace using `pnpm --filter @pos-pro/api start` or the Docker image. Provide `NODE_ENV=production`, `PORT`, `WEB_ORIGIN`, `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY` and `DATABASE_URL` through server secrets or configuration.
5. Serve `apps/web/dist` on the dedicated web origin, with a history fallback to `index.html`. Use no-cache revalidation for `index.html` and `sw.js`, and immutable caching for fingerprinted assets. Apply CSP, frame restrictions, HTTPS and strict transport headers. Restrict CSP `connect-src` to the selected API and Supabase origins.
6. Check `/api/health` and repeat signup, onboarding, catalog, checkout, tenant isolation and PWA verification against a staging deployment.

The root Docker Compose file builds the API container and expects operator-supplied production endpoints. Copy the server-side connection values from `.env.example` into a separate `.env.deploy` file, then run `docker compose up --build -d`. Run database migrations separately from the API process. No hosted environment or app store release has been provisioned.
