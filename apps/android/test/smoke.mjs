import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, expect } from '@playwright/test';

const app = 'com.pospro.android';
const device = process.env.ANDROID_SERIAL;
assert.match(device ?? '', /^emulator-\d+$/, 'Set ANDROID_SERIAL to an isolated Android emulator.');
const adbName = process.platform === 'win32' ? 'adb.exe' : 'adb';
const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT;
const adbPath = sdk ? join(sdk, 'platform-tools', adbName) : adbName;
const adb = (...args) => execFileSync(adbPath, ['-s', device, ...args], { encoding: 'utf8', timeout: 60_000 }).trim();
const apk = fileURLToPath(new URL('../android/app/build/outputs/apk/debug/app-debug.apk', import.meta.url));
const key = `sb-pos-android-smoke-${randomUUID()}`;
const marker = randomUUID();
const checkoutKey = JSON.stringify(['https://api.example.invalid/api', randomUUID(), randomUUID()]);
const snapshot = JSON.stringify({ entries: [{ command: { clientId: marker }, text: 'é'.repeat(135_000) }], receipts: [] });
const emailCallback = process.env.VITE_ANDROID_AUTH_CALLBACK_URL;
let browser;
let port;

function openLink(url) {
  adb('shell', 'am', 'start', '-W', '-a', 'android.intent.action.VIEW', '-d', url, '-n', `${app}/.MainActivity`);
}

async function launch({ link, heading = 'Welcome back' } = {}) {
  if (link) openLink(link);
  else adb('shell', 'am', 'start', '-W', '-n', `${app}/.MainActivity`);
  const pid = adb('shell', 'pidof', app);
  assert.match(pid, /^\d+$/);
  port = adb('forward', 'tcp:0', `localabstract:webview_devtools_remote_${pid}`);
  const debuggerUrl = `http://127.0.0.1:${port}`;
  await expect.poll(async () => {
    try { return (await fetch(`${debuggerUrl}/json/version`)).ok; } catch { return false; }
  }, { timeout: 15_000 }).toBe(true);
  browser = await chromium.connectOverCDP(debuggerUrl, { noDefaults: true });
  const [context] = browser.contexts();
  const page = context.pages()[0] ?? await context.waitForEvent('page');
  page.setDefaultTimeout(20_000);
  await page.getByRole('heading', { name: heading }).waitFor();
  return page;
}

async function verifyEmailCallback(page) {
  const auth = new URL(process.env.VITE_SUPABASE_URL);
  const api = new URL(process.env.VITE_API_URL);
  const email = 'android-recovery@example.invalid';
  const userId = randomUUID();
  const signupCode = randomUUID();
  const recoveryCode = randomUUID();
  const user = { id: userId, email, aud: 'authenticated', app_metadata: {}, user_metadata: {}, created_at: new Date().toISOString() };
  const encoded = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET, POST, PUT, OPTIONS' };
  let challenge;
  let expectedCode;
  let exchanges = 0;
  let updated = false;
  await page.route(`${auth.origin}/auth/v1/**`, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const reply = (json, status = 200) => route.fulfill({ status, headers: cors, json });
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    if (url.pathname.endsWith('/signup') || url.pathname.endsWith('/recover')) {
      const body = request.postDataJSON();
      assert.equal(body.email, email);
      assert.equal(url.searchParams.get('redirect_to'), emailCallback);
      assert.equal(body.code_challenge_method, 's256');
      challenge = body.code_challenge;
      const signup = url.pathname.endsWith('/signup');
      expectedCode = signup ? signupCode : recoveryCode;
      return reply(signup ? { user } : {});
    }
    if (url.pathname.endsWith('/token') && url.searchParams.get('grant_type') === 'pkce') {
      const body = request.postDataJSON();
      exchanges++;
      assert.equal(body.auth_code, expectedCode);
      assert.equal(createHash('sha256').update(body.code_verifier).digest('base64url'), challenge);
      const exp = Math.floor(Date.now() / 1000) + 3600;
      return reply({ user, expires_at: exp, expires_in: 3600, token_type: 'bearer', refresh_token: 'test-refresh',
        access_token: `${encoded({ alg: 'HS256', typ: 'JWT' })}.${encoded({ sub: userId, exp })}.local-emulator-fixture` });
    }
    if (url.pathname.endsWith('/user') && request.method() === 'PUT') {
      assert.equal(request.postDataJSON().password, 'Android-smoke-password!');
      updated = true;
      return reply(user);
    }
    if (url.pathname.endsWith('/logout')) return route.fulfill({ status: 204, headers: cors });
    return reply({ message: 'Unexpected fixture request' }, 400);
  });
  await page.route(`${api.href.replace(/\/$/u, '')}/me`, (route) => route.fulfill({ status: 200, headers: cors,
    json: { data: { id: userId, email, fullName: 'Android recovery fixture', businesses: [] } } }));

  await page.getByRole('button', { name: 'Create an account', exact: true }).click();
  await page.getByLabel('Full name', { exact: true }).fill('Android email fixture');
  await page.getByLabel('Email address').fill(email);
  await page.getByLabel('Password', { exact: true }).fill('Android-smoke-password!');
  await page.getByRole('button', { name: 'Create account', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('Check your email for a confirmation link');
  assert.ok(challenge);
  openLink(`${emailCallback}?code=${signupCode}`);
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Welcome back' })).toBeVisible();
  assert.equal(exchanges, 1);

  await page.getByRole('button', { name: 'Forgot password?' }).click();
  await page.getByLabel('Email address').fill(email);
  await page.getByRole('button', { name: 'Send reset link' }).click();
  await expect(page.getByRole('status')).toContainText('a password reset link will arrive shortly');
  assert.ok(challenge);
  openLink(`https://wrong.example.invalid/auth/android?code=${recoveryCode}`);
  await expect(page.getByRole('heading', { name: 'Reset your password' })).toBeVisible();
  assert.equal(exchanges, 1);
  openLink(`${emailCallback}?code=${recoveryCode}`);
  await expect(page.getByRole('heading', { name: 'Choose a new password' })).toBeVisible();
  assert.equal(exchanges, 2);
  await page.getByLabel('New password', { exact: true }).fill('Android-smoke-password!');
  await page.getByLabel('Confirm password').fill('Android-smoke-password!');
  await page.getByRole('button', { name: 'Update password' }).click();
  await expect.poll(() => updated).toBe(true);
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Welcome back' })).toBeVisible();
  console.log('Android ignored an unrelated host and completed same-device PKCE signup confirmation and password recovery against the test fixture.');
}

async function disconnect() {
  await browser?.close();
  browser = undefined;
  if (port) adb('forward', '--remove', `tcp:${port}`);
  port = undefined;
}

try {
  adb('install', '-r', apk);
  adb('shell', 'am', 'force-stop', app);
  const page = await launch();
  assert.equal(page.url(), 'https://pos-pro.android.invalid/');
  const stored = await page.evaluate(async ({ key, marker, checkoutKey, snapshot }) => {
    const capacitor = window.Capacitor;
    if (!['PosSessionStore', 'CapacitorBarcodeScanner', 'PosCheckoutStore', 'PosAuthLink', 'PosReceiptPrinter'].every((plugin) => capacitor.isPluginAvailable(plugin))) {
      throw new Error('Expected the Android native plugins.');
    }
    await capacitor.nativePromise('PosSessionStore', 'set', { key, value: marker });
    const read = await capacitor.nativePromise('PosCheckoutStore', 'read', { key: checkoutKey });
    const first = await capacitor.nativePromise('PosCheckoutStore', 'write', { key: checkoutKey, expectedRevision: 0, snapshot });
    const stale = await capacitor.nativePromise('PosCheckoutStore', 'write', { key: checkoutKey, expectedRevision: 0, snapshot });
    return { read, first, stale };
  }, { key, marker, checkoutKey, snapshot });
  assert.deepEqual(stored, { read: { revision: 0, snapshot: null }, first: { saved: true }, stale: { saved: false } });
  const prefs = adb('shell', 'run-as', app, 'cat', 'shared_prefs/pos-auth.xml');
  assert.ok(prefs.includes(key));
  assert.ok(!prefs.includes(marker), 'The session marker must be encrypted on disk.');

  await disconnect();
  adb('shell', 'am', 'force-stop', app);
  const restarted = await launch();
  const read = () => restarted.evaluate((key) => window.Capacitor.nativePromise('PosSessionStore', 'get', { key }), key);
  assert.deepEqual(await read(), { value: marker });
  const sqlite = await restarted.evaluate((key) => window.Capacitor.nativePromise('PosCheckoutStore', 'read', { key }), checkoutKey);
  assert.equal(sqlite.revision, 1);
  assert.ok(sqlite.snapshot === snapshot, 'SQLite must preserve the original checkout snapshot across process restart.');
  const acknowledged = JSON.stringify({ entries: [], receipts: [{ id: marker, number: 'SMOKE-RECEIPT', acceptedAt: Date.now() }] });
  const change = await restarted.evaluate(async ({ key, snapshot }) => {
    const capacitor = window.Capacitor;
    const saved = await capacitor.nativePromise('PosCheckoutStore', 'write', { key, expectedRevision: 1, snapshot });
    const read = await capacitor.nativePromise('PosCheckoutStore', 'read', { key });
    return { saved, read };
  }, { key: checkoutKey, snapshot: acknowledged });
  assert.deepEqual(change, { saved: { saved: true }, read: { revision: 2, snapshot: acknowledged } });
  await restarted.evaluate((key) => window.Capacitor.nativePromise('PosSessionStore', 'remove', { key }), key);
  assert.deepEqual(await read(), { value: null });
  const rejected = await restarted.evaluate(async () => {
    try {
      await window.Capacitor.nativePromise('PosReceiptPrinter', 'print', { address: 'invalid', paper: 58, text: 'Receipt test' });
      return false;
    } catch (error) {
      return /paired printer/.test(error.message);
    }
  });
  assert.ok(rejected, 'Android must reject an invalid printer address before opening a socket.');
  let workspace = restarted;
  if (emailCallback) {
    await verifyEmailCallback(restarted);
    await disconnect();
    adb('shell', 'am', 'force-stop', app);
    const cold = await launch({ link: `${emailCallback}?error=access_denied`, heading: 'Sign-in unavailable' });
    await expect(cold.getByRole('alert')).toContainText('This email link could not be opened.');
    await cold.getByRole('button', { name: 'Return to sign in' }).click();
    await expect(cold.getByRole('heading', { name: 'Welcome back' })).toBeVisible();
    workspace = cold;
    console.log('Android consumed a callback submitted during a cold start.');
  }
  adb('shell', 'pm', 'grant', app, 'android.permission.CAMERA');
  await workspace.evaluate(() => {
    void window.Capacitor.nativePromise('CapacitorBarcodeScanner', 'scanBarcode', { hint: 17 }).catch(() => undefined);
  });
  const resumed = () => adb('shell', 'dumpsys', 'activity', 'activities').split('\n')
    .find((line) => line.includes('topResumedActivity')) ?? '';
  await expect.poll(resumed, { timeout: 15_000 }).toContain('OSBARCScannerActivity');
  const focused = () => adb('shell', 'dumpsys', 'window').split('\n')
    .find((line) => line.includes('mCurrentFocus=')) ?? '';
  await expect.poll(focused, { timeout: 30_000 }).toContain('OSBARCScannerActivity');
  adb('shell', 'input', 'keyevent', 'KEYCODE_BACK');
  await expect.poll(resumed, { timeout: 15_000 }).toContain('com.pospro.android/.MainActivity');
  console.log('Android opened the workspace and scanner and retained encrypted session data and a native SQLite checkout snapshot across process restart.');
} finally {
  await disconnect();
}
