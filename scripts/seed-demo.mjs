import { spawnSync } from 'node:child_process';
import { createClient } from '@supabase/supabase-js';

const {
  DEMO_SEED_ENABLED, SUPABASE_URL, SUPABASE_DEMO_ADMIN_KEY,
  SUPABASE_PUBLISHABLE_KEY, SUPABASE_ANON_KEY, DATABASE_MIGRATION_URL, DATABASE_URL,
  DEMO_PASSWORD, DEMO_OWNER_EMAIL, DEMO_CASHIER_EMAIL,
} = process.env;
const publicKey = SUPABASE_PUBLISHABLE_KEY || SUPABASE_ANON_KEY;
const loopback = new Set(['localhost', '127.0.0.1', '[::1]']);

if (DEMO_SEED_ENABLED !== 'true' || process.env.NODE_ENV === 'production') {
  throw new Error('Set DEMO_SEED_ENABLED=true only in an isolated local development environment.');
}
for (const connection of [SUPABASE_URL, DATABASE_MIGRATION_URL, DATABASE_URL]) {
  if (!connection || !loopback.has(new URL(connection).hostname)) {
    throw new Error('Demo accounts and records require loopback Auth and PostgreSQL endpoints.');
  }
}
if (!SUPABASE_DEMO_ADMIN_KEY || !publicKey || !DEMO_PASSWORD || !DEMO_OWNER_EMAIL || !DEMO_CASHIER_EMAIL) {
  throw new Error('Set the local Supabase keys and demo user credentials in .env.');
}
if (DEMO_OWNER_EMAIL.toLowerCase() === DEMO_CASHIER_EMAIL.toLowerCase()) {
  throw new Error('The demo owner and cashier need separate Auth identities.');
}

const options = { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } };
const admin = createClient(SUPABASE_URL, SUPABASE_DEMO_ADMIN_KEY, options);
const auth = createClient(SUPABASE_URL, publicKey, options);

async function ensureUser(email, name) {
  const existing = await auth.auth.signInWithPassword({ email, password: DEMO_PASSWORD });
  if (existing.data.user) return existing.data.user.id;
  const { data, error } = await admin.auth.admin.createUser({
    email, password: DEMO_PASSWORD, email_confirm: true, user_metadata: { full_name: name },
  });
  if (error || !data.user) throw new Error(`Local demo identity ${email}: ${error?.message ?? 'user was not created'}`);
  return data.user.id;
}

const owner = await ensureUser(DEMO_OWNER_EMAIL, 'Ayesha Khan');
const cashier = await ensureUser(DEMO_CASHIER_EMAIL, 'Bilal Ahmed');
const result = spawnSync('pnpm', ['--filter', '@pos-pro/database', 'seed'], {
  env: { ...process.env, DEMO_OWNER_ID: owner, DEMO_CASHIER_ID: cashier },
  stdio: 'inherit',
});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
