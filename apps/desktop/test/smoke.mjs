import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron } from '@playwright/test';
import { newEntry } from '@pos-pro/sync-engine/outbox-model';

const require = createRequire(import.meta.url);
const profile = await mkdtemp(join(tmpdir(), 'pos-pro-desktop-'));
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
delete env.POS_DESKTOP_DEV_URL;
let desktop;
const packagedApp = process.env.POS_DESKTOP_SMOKE_APP_DIR
  ? resolve(process.env.POS_DESKTOP_SMOKE_APP_DIR) : fileURLToPath(new URL('..', import.meta.url));
const installedExecutable = process.env.POS_DESKTOP_SMOKE_EXECUTABLE;
const launch = () => _electron.launch({
  executablePath: installedExecutable ?? require('electron'),
  args: [...(installedExecutable ? [] : [packagedApp]), `--user-data-dir=${profile}`],
  env,
});
const scope = { api: 'https://example.test/api', userId: randomUUID(), businessId: randomUUID() };
const command = { clientId: randomUUID(), branchId: randomUUID(), warehouseId: randomUUID(),
  items: [{ productId: randomUUID(), quantity: '1.250', unitPrice: '10.00' }],
  payment: { method: 'cash', amount: '12.50' } };
const review = { ...command, clientId: randomUUID() };
const receipt = { id: randomUUID(), number: 'INV-000001' };

try {
  desktop = await launch();
  const page = await desktop.firstWindow();
  await page.getByRole('heading', { name: 'Welcome back' }).waitFor();
  assert.equal(page.url(), 'pos-pro://app/');
  assert.deepEqual(await page.evaluate(() => ({
    secureOrigin: window.isSecureContext, rendererRequire: typeof window.require,
    printBridge: typeof window.posDesktop?.printDocument,
  })), { secureOrigin: true, rendererRequire: 'undefined', printBridge: 'function' });
  assert.equal(await page.evaluate(() => window.posDesktop.updates.configuration()), null);
  await assert.rejects(page.evaluate(() => window.posDesktop.updates.perform('install')), /Updates are unavailable/);

  await desktop.evaluate(({ BrowserWindow }) => {
    const [window] = BrowserWindow.getAllWindows();
    window.webContents.print = (options, done) => done(options.printBackground === true, '');
  });
  assert.deepEqual(await page.evaluate(() => window.posDesktop.printDocument()), { ok: true });

  await page.evaluate(async ({ scope, entry, review }) => {
    const outbox = window.posDesktop.outbox;
    await outbox.importSnapshot(scope, { entries: [entry], receipts: [] });
    await outbox.enqueue(scope, review);
    await outbox.settle(scope, review.clientId, { kind: 'review', message: 'The product price changed.' });
    await outbox.recordReviewCheck(scope, review.clientId, 'Customer cash returned');
  }, { scope, entry: newEntry(scope, command), review });
  await assert.rejects(page.evaluate(({ scope, command }) =>
    window.posDesktop.outbox.enqueue(scope, { ...command, items: [] }), { scope, command }), /Invalid desktop checkout request/);
  await desktop.close();
  desktop = await launch();
  const restarted = await desktop.firstWindow();
  await restarted.getByRole('heading', { name: 'Welcome back' }).waitFor();
  const afterRestart = await restarted.evaluate((scope) => window.posDesktop.outbox.snapshot(scope), scope);
  assert.deepEqual(afterRestart.entries.find((entry) => entry.command.clientId === command.clientId)?.command, command);
  assert.equal(afterRestart.entries.find((entry) => entry.command.clientId === review.clientId)?.resolution, 'Customer cash returned');
  await restarted.evaluate(({ scope, command, receipt }) => window.posDesktop.outbox.settle(scope, command.clientId, { kind: 'accepted', receipt }),
    { scope, command, receipt });
  await desktop.close();
  desktop = await launch();
  const finalWindow = await desktop.firstWindow();
  await finalWindow.getByRole('heading', { name: 'Welcome back' }).waitFor();
  const finalQueue = await finalWindow.evaluate(async ({ scope, prior }) => {
    const outbox = window.posDesktop.outbox;
    await outbox.importSnapshot(scope, { entries: [prior], receipts: [] });
    return outbox.snapshot(scope);
  }, { scope, prior: newEntry(scope, command) });
  assert.deepEqual(finalQueue.entries.map((entry) => entry.command.clientId), [review.clientId]);
  assert.deepEqual(finalQueue.receipts.map(({ id, number }) => ({ id, number })), [receipt]);
  console.log('Electron restarted with its SQLite checkout queue, receipt, and manager resolution intact. The print bridge passed.');
} finally {
  await desktop?.close();
  await rm(profile, { recursive: true, force: true });
}
