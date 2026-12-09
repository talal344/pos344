import assert from 'node:assert/strict';
import test from 'node:test';
import { newEntry, type OutboxCommand, type OutboxSnapshot } from '../src/outbox-model.js';
import { SnapshotOutboxBridge, type SnapshotPersistence } from '../src/snapshot-outbox.js';

test('imports once and preserves concurrent checkout changes in native snapshots', async () => {
  const rows = new Map<string, { revision: number; snapshot: OutboxSnapshot<OutboxCommand> }>();
  let collisions = 0;
  const persistence: SnapshotPersistence = {
    async read(key) { return structuredClone(rows.get(key) ?? { revision: 0, snapshot: null }); },
    async write(key, expected, snapshot) {
      if ((rows.get(key)?.revision ?? 0) !== expected) {
        collisions++;
        return false;
      }
      rows.set(key, { revision: expected + 1, snapshot: structuredClone(snapshot) });
      return true;
    },
  };
  const first = new SnapshotOutboxBridge(persistence);
  const second = new SnapshotOutboxBridge(persistence);
  const scope = { api: 'https://api.example.test', userId: 'cashier', businessId: 'store' };
  const other = { ...scope, businessId: 'second-store' };
  const old = newEntry(scope, { clientId: 'legacy' });
  await assert.rejects(() => first.importSnapshot(other, { entries: [old], receipts: [] }), /invalid entry/u);
  assert.equal(await second.hasImported(other), false);
  await Promise.all([first.importSnapshot(scope, { entries: [old], receipts: [] }),
    second.importSnapshot(scope, { entries: [old], receipts: [] })]);
  await Promise.all([first.enqueue(scope, { clientId: 'first' }), second.enqueue(scope, { clientId: 'second' })]);
  assert.ok(collisions > 0);
  assert.deepEqual((await first.snapshot(scope)).entries.map((entry) => entry.command.clientId).sort(), ['first', 'legacy', 'second']);
  await Promise.all([
    first.settle(scope, 'first', { kind: 'accepted', receipt: { id: 'receipt-1', number: 'INV-1' } }),
    second.settle(scope, 'second', { kind: 'review', message: 'Price changed' }),
  ]);
  await second.recordReviewCheck(scope, 'second', 'Cash returned');
  const state = await first.snapshot(scope);
  assert.equal(state.receipts[0]?.id, 'receipt-1');
  assert.equal(state.lastAcceptedAt, state.receipts[0]?.acceptedAt);
  assert.equal(await first.get(scope, 'first'), undefined);
  assert.equal((await first.get(scope, 'second'))?.state, 'resolved');
  assert.equal((await first.get(scope, 'second'))?.resolution, 'Cash returned');
  assert.deepEqual(await first.snapshot(other), { entries: [], receipts: [] });
});
