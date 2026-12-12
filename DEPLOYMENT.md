# Deployment

The reproducible local environment uses Docker through the Supabase CLI. Follow [README.md](README.md) for setup. A hosted environment needs an administratively controlled Supabase project, an API host and static hosting for the web bundle.

1. Configure the Supabase Auth site URL and permitted redirects to the HTTPS web origin. Configure production email delivery and test signup, verification and recovery.
2. Make a PostgreSQL snapshot. Provision the dedicated runtime role with `pnpm db:provision` using matching direct PostgreSQL URLs, then run `pnpm db:migrate` as a deployment job. Set TLS certificate verification for hosted PostgreSQL and provision a connection limit appropriate for the number of API instances.
3. Build with `pnpm install --frozen-lockfile && pnpm build`. For the web build, set `VITE_API_URL`, `VITE_SUPABASE_URL`, and `VITE_SUPABASE_PUBLISHABLE_KEY`. `VITE_APP_NAME` and `VITE_APP_LOGO_URL` set the workspace name and displayed logo.
4. Deploy the API from the built workspace using `pnpm --filter @pos-pro/api start` or the Docker image. Provide `NODE_ENV=production`, `PORT`, `WEB_ORIGIN`, `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY` and `DATABASE_URL` through server secrets or configuration.
5. Serve `apps/web/dist` on the dedicated web origin, with a history fallback to `index.html`. Use no-cache revalidation for `index.html` and `sw.js`, and immutable caching for fingerprinted assets. Apply CSP, frame restrictions, HTTPS and strict transport headers. Restrict CSP `connect-src` to the selected API and Supabase origins.
6. Check `/api/health` and repeat signup, onboarding, catalog, checkout, tenant isolation and PWA verification against a staging deployment.

The root Docker Compose file builds the API container and expects operator-supplied production endpoints. Copy the server-side connection values from `.env.example` into a separate `.env.deploy` file, then run `docker compose up --build -d`. Run database migrations separately from the API process. No hosted environment or app store release has been provisioned.

## Pilot deployment: Vercel + Supabase free tier

The pilot runs two Vercel projects from this repository (web root `apps/web`, API root `apps/api`) against a Supabase free project on the `*.vercel.app` subdomain; no custom domain yet. `apps/web/vercel.json` builds the static bundle with SPA rewrites and cache headers. `apps/api/vercel.json` plus `apps/api/api/index.js` run the NestJS API as a serverless function — viable because the API has no websockets, cron jobs or long-running work; requests are short CRUD calls. Known trade-offs: cold starts, the in-memory rate limiter is per instance, and Vercel's Hobby plan is restricted to non-commercial use, so paying customers require Vercel Pro or moving the API to the Docker image on a container host (the same build runs unchanged via `src/main.ts`).

For hosted Supabase, provision and migrate through the session pooler (`postgres.<project-ref>` and `pos_runtime.<project-ref>` on port 5432; direct connections are IPv6-only), then run the API through the transaction pooler (`pos_runtime.<project-ref>` on port 6543) with `DATABASE_POOL_MAX=2`. Set `DATABASE_CA_CERT` to the public Supabase root CA (`prod-ca-2021.crt` from Database settings) so TLS is verified. The free plan has no automated backups and pauses after a week of inactivity: take logical snapshots with `pnpm db:backup` (session pooler or direct connection; needs `pg_dump`) and copy them offsite encrypted.

## Receipt email

Set `POS_RESEND_API_KEY` and `POS_RECEIPT_EMAIL_FROM` on the API host only. Use a verified sender domain for the configured address. Check acceptance and inbox delivery using a controlled recipient and the receipt's confirmation flow during staging. The register reports provider acceptance. Use the provider's delivery activity to investigate a missing receipt. [Resend send API](https://resend.com/docs/api-reference/emails/send-email)

## Release acceptance

Run unit, integration and Chrome suites before building the release. Set `NODE_ENV=production` on the isolated API and supply the loopback URL, Auth endpoints and test account environment from [TESTING.md](TESTING.md).

```bash
pnpm audit --prod --audit-level=high
POS_RELEASE_API_URL=http://127.0.0.1:3012/api pnpm test:release
pnpm db:restore:drill
```

On staging, verify TLS, Auth redirects and email delivery, production environment configuration, tenant access, monitoring and release rollback. Repeat the load check on target infrastructure with the expected sales volume and record latency and error rates. Run the [hosted recovery exercise](BACKUP_AND_RECOVERY.md) and [hardware certification](HARDWARE_COMPATIBILITY.md) before accepting production transactions.

## Windows installers

Build an x64 preview from the root with the public API and Supabase renderer settings above. The API must allow `pos-pro://app` in `WEB_ORIGIN`. Verify desktop authentication and redirects against the configured Supabase project. A build that uses loopback URLs expects those services on the Windows workstation.

```bash
pnpm --filter @pos-pro/desktop package:win
```

The preview installer is in `apps/desktop/dist/windows/preview`. It installs per user as POS Pro Preview, uses its own profile, and has no update feed. The **Windows preview installer** workflow builds, installs and runs the packaged smoke test on a Windows runner. Relevant pull requests use placeholder URLs for the smoke test. Manual runs use the supplied public endpoints and provide an Actions installer artifact.

For a signed release, increment the desktop package version and provide `POS_WINDOWS_UPDATE_URL` and `POS_WINDOWS_PUBLISHER`. The update URL is an HTTPS directory where Windows release files will be served. Set the publisher to the exact certificate subject returned by Windows `(Get-AuthenticodeSignature -LiteralPath $installer).SignerCertificate.Subject`. Supply signing credentials to the build environment through Electron Builder, for example `WIN_CSC_LINK` and `WIN_CSC_KEY_PASSWORD` when signing with a supported certificate file. Use the public production renderer configuration. [Electron Builder Windows signing](https://www.electron.build/docs/features/code-signing/code-signing-win/)

```bash
pnpm --filter @pos-pro/desktop package:win --signed
```

Signing is required in this mode. The command writes the installer, blockmap and `latest.yml` under `apps/desktop/dist/windows/release`. The command never publishes. After testing, upload the installer and blockmap to the configured Windows directory before publishing `latest.yml`. Retain the previous installer and its blockmap for updates from that version. [Electron Builder auto update](https://www.electron.build/v26/docs/auto-update/)

Accept the release on Windows with two increasing signed versions. Verify the installer and executable signatures, install the first version, and prepare an approved workstation. Save an offline cash sale, reconnect, and use **Help → About → Windows updates** to check, download, and restart. Verify that checkout data survives, the sale posts once, and the official receipt opens. Check startup with the feed unavailable and rejection when the feed serves an altered installer or one signed by a different publisher. Complete the peripheral checks in [HARDWARE_COMPATIBILITY.md](HARDWARE_COMPATIBILITY.md).

## Android builds

Use JDK 21 and the Android 36 SDK. The app supports Android 8 (API 26) and later with an up-to-date Android System WebView. Set `VITE_API_URL` and `VITE_SUPABASE_URL` to reachable HTTPS endpoints and set `VITE_SUPABASE_PUBLISHABLE_KEY`. Include `https://pos-pro.android.invalid` in the API's `WEB_ORIGIN` list. This reserved hostname is the WebView's local bundle origin. [Capacitor Android setup](https://capacitorjs.com/docs/v8/android/setting-target-sdk)

```bash
pnpm --filter @pos-pro/android apk:debug
pnpm --filter @pos-pro/android bundle:release
```

The debug APK uses the Android debug key. The release AAB is unsigned and is written to `apps/android/android/app/build/outputs/bundle/release/app-release.aab`. Sign and verify the release through the distribution process with the approved Android signing identity. Sign in on Android with a verified account and prepare that device for offline checkout separately.

To enable Android account email links, set `VITE_ANDROID_AUTH_CALLBACK_URL` to an HTTPS URL ending in `/auth/android` on the deployed web host. Add the exact URL to the Supabase Auth redirect allowlist. Use the Supabase confirmation and recovery email templates that send users through the confirmation URL. At `/.well-known/assetlinks.json` on the callback host, serve a Digital Asset Links statement over HTTPS with media type `application/json`.

```json
[
  {
    "relation": ["delegate_permission/common.handle_all_urls"],
    "target": {
      "namespace": "android_app",
      "package_name": "com.pospro.android",
      "sha256_cert_fingerprints": ["REPLACE_WITH_THE_ANDROID_APP_SIGNING_CERTIFICATE_SHA256"]
    }
  }
]
```

Use the fingerprint of the certificate that signs the installed APK. Serve `/auth/android` with `Cache-Control: no-store` and `Referrer-Policy: no-referrer`, and omit callback query strings from access logs. Verify the host association on the signed device with `adb shell pm get-app-links com.pospro.android`. Request confirmation and recovery in the app and open each delivered email on the same device. Builds without an App Link callback use the web app for account creation and recovery. [Android App Links verification](https://developer.android.com/training/app-links/verify-applinks) · [Supabase PKCE flow](https://supabase.com/docs/guides/auth/sessions/pkce-flow)

For sale and return printing, pair a Bluetooth Classic ESC/POS receipt printer in Android settings. Open the receipt, allow Nearby devices access when prompted, select the paired printer and choose 58 or 80 mm paper. Verify the actual printed quantities, amounts and character rendering on the target printer. [Android Bluetooth connections](https://developer.android.com/develop/connectivity/bluetooth/connect-bluetooth-devices)

## Platform administration

Apply the current migrations. From an operator environment, set `DATABASE_MIGRATION_URL` and put the intended verified Supabase user's UUID in `POS_PLATFORM_ADMIN_USER_ID`.

```bash
pnpm platform:admin grant "$POS_PLATFORM_ADMIN_USER_ID"
```

Open `/admin` on the web deployment and sign in with that account. The web host must serve its usual history fallback for `/admin`. Use `pnpm platform:admin revoke "$POS_PLATFORM_ADMIN_USER_ID"` to remove the grant. Subscription changes take effect for new online checkout and lease issuance. Devices that are currently offline can still have saved leases. Confirm queued commands and review dispositions before coordinating a pause with cashiers.

Business managers submit and follow cases in **Help → Support → Support Cases**. Staff with the platform administrator grant reply through **Platform → Businesses → Support Cases**. The support conversation is delivered inside the workspace.
