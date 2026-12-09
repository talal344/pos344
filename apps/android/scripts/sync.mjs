import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { authCallbackHost } from './auth-callback.mjs';

authCallbackHost(process.env.VITE_ANDROID_AUTH_CALLBACK_URL);

for (const name of ['VITE_API_URL', 'VITE_SUPABASE_URL']) {
  const url = URL.parse(process.env[name] || '');
  if (url?.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
    throw new Error(`${name} must be an HTTPS URL without credentials, a query, or a fragment.`);
  }
}
const key = process.env.VITE_SUPABASE_PUBLISHABLE_KEY || process.env.VITE_SUPABASE_ANON_KEY || '';
if (!key.startsWith('sb_publishable_')) {
  let role;
  try { role = JSON.parse(Buffer.from(key.split('.')[1] ?? '', 'base64url')).role; } catch { /* Malformed key. */ }
  if (role !== 'anon') throw new Error('Supply a Supabase publishable key or a legacy anon key for the Android renderer.');
}

const root = fileURLToPath(new URL('../../..', import.meta.url));
const dist = fileURLToPath(new URL('../dist', import.meta.url));
for (const command of [
  ['--filter', '@pos-pro/sync-engine', 'build'],
  ['--filter', '@pos-pro/web', 'typecheck'],
  ['--filter', '@pos-pro/web', 'exec', 'vite', 'build', '--mode', 'android', '--outDir', dist, '--emptyOutDir'],
  ['--filter', '@pos-pro/android', 'exec', 'cap', 'sync', 'android'],
]) {
  const result = spawnSync(process.execPath, [process.env.npm_execpath, ...command], { cwd: root, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status || 1);
}
