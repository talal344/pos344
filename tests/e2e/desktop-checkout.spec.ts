import { mkdtemp, rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron, expect, test, type ElectronApplication } from '@playwright/test';
import { createClient } from '@supabase/supabase-js';

const app = resolve('apps/desktop');
const requireDesktop = createRequire(join(app, 'package.json'));

test('persists a checkout in SQLite and opens its official receipt after Electron restarts', async ({ baseURL }) => {
  test.skip(process.env.POS_E2E_DESKTOP !== '1', 'Enable the native checkout check with POS_E2E_DESKTOP=1.');
  test.setTimeout(60_000);
  const systemProfile = await mkdtemp(join(tmpdir(), 'pos-pro-checkout-'));
  const env = { ...process.env, POS_DESKTOP_DEV_URL: baseURL };
  delete env.ELECTRON_RUN_AS_NODE;
  const launch = () => _electron.launch({
    executablePath: requireDesktop('electron'), args: [app, `--user-data-dir=${systemProfile}`], env,
  });
  let running: ElectronApplication | undefined;
  try {
    const email = process.env.DEMO_OWNER_EMAIL || 'owner@pos-pro.test';
    const password = process.env.DEMO_PASSWORD || 'PosPro-local-2026!';
    const api = `http://localhost:${process.env.POS_E2E_API_PORT || 3000}/api`;
    const url = process.env.SUPABASE_URL;
    const key = process.env.SUPABASE_PUBLISHABLE_KEY || process.env.SUPABASE_ANON_KEY;
    if (!url || !key || !['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname)) {
      throw new Error('Use the isolated local Auth configuration for the desktop checkout test.');
    }
    const auth = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
    const result = await auth.auth.signInWithPassword({ email, password });
    if (result.error) throw result.error;
    const profile = await fetch(`${api}/me`, { headers: { Authorization: `Bearer ${result.data.session.access_token}` } });
    expect(profile.ok).toBe(true);
    const { data: user } = await profile.json();
    const scope = { api, userId: user.id, businessId: user.businesses[0].id };
    const legacy = {
      clientId: randomUUID(), branchId: user.businesses[0].branches[0].id, warehouseId: user.businesses[0].branches[0].warehouses[0].id,
      items: [{ productId: randomUUID(), quantity: '1', unitPrice: '4.00' }], payment: { method: 'cash', amount: '4.00' },
    };

    running = await launch();
    let page = await running.firstWindow();
    await page.getByLabel('Email address').waitFor();
    await page.evaluate(({ scope, legacy }) => new Promise<void>((resolve, reject) => {
      const opening = indexedDB.open('pos-pro-outbox', 3);
      opening.onerror = () => reject(opening.error);
      opening.onupgradeneeded = () => {
        const commands = opening.result.createObjectStore('commands', { keyPath: 'key' });
        commands.createIndex('scope', 'scope');
        opening.result.createObjectStore('acknowledgements', { keyPath: 'scope' });
        const receipts = opening.result.createObjectStore('receipts', { keyPath: 'key' });
        receipts.createIndex('[scope+acceptedAt]', ['scope', 'acceptedAt']);
      };
      opening.onsuccess = () => {
        const database = opening.result;
        const write = database.transaction('commands', 'readwrite');
        const key = JSON.stringify([scope.api, scope.userId, scope.businessId]);
        write.objectStore('commands').add({
          key: JSON.stringify([key, legacy.clientId]), scope: key, command: legacy,
          state: 'resolved', resolution: 'Prior manager resolution', attempts: 1, retryAfter: 0, createdAt: Date.now(),
        });
        write.oncomplete = () => { database.close(); resolve(); };
        write.onabort = () => { database.close(); reject(write.error); };
      };
    }), { scope, legacy });
    await page.getByLabel('Email address').fill(email);
    await page.getByLabel('Password', { exact: true }).fill(password);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await page.getByRole('button', { name: 'New sale', exact: true }).click();
    const product = page.locator('button.sale-product:enabled').first();
    await expect(product).toBeVisible();
    const productName = await product.locator('strong').innerText();
    await product.click();
    await running.context().setOffline(true);
    await page.getByRole('button', { name: 'Record cash payment', exact: true }).click();
    await expect(page.getByText(/Saved on this device/)).toBeVisible();
    const saved = await page.evaluate((scope) => window.posDesktop.outbox.snapshot(scope), scope);
    expect(saved.entries.find((entry) => entry.command.clientId === legacy.clientId)?.resolution).toBe('Prior manager resolution');
    expect(saved.entries.filter((entry) => entry.state === 'pending')).toHaveLength(1);

    await running.close();
    running = await launch();
    page = await running.firstWindow();
    await expect(page.getByText(/Last sale sync/)).toBeVisible();
    const synchronized = await page.evaluate((scope) => window.posDesktop.outbox.snapshot(scope), scope);
    expect(synchronized.entries.map((entry) => entry.command.clientId)).toEqual([legacy.clientId]);
    expect(synchronized.receipts).toHaveLength(1);
    await page.getByRole('button', { name: 'No pending sales', exact: true }).click();
    await page.getByRole('button', { name: `View receipt ${synchronized.receipts[0].number}`, exact: true }).click();
    const receipt = page.getByRole('dialog', { name: 'Sale receipt', exact: true });
    await expect(receipt.getByRole('cell', { name: productName })).toBeVisible();
    await expect(receipt.getByText(synchronized.receipts[0].number, { exact: true })).toBeVisible();
  } finally {
    await running?.close();
    await rm(systemProfile, { recursive: true, force: true });
  }
});
