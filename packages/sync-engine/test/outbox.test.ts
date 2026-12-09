import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Dexie, type Observable } from 'dexie';
import { Outbox } from '../src/index.js';

const scope = { api: 'http://localhost:3000/api', userId: 'cashier-a', businessId: 'business-a' };
const command = { clientId: 'checkout-a', quantity: '3' };

function snapshot<T>(observable: Observable<T>) {
  return new Promise<T>((resolve, reject) => {
    const subscription = observable.subscribe({
      next: (value) => { subscription.unsubscribe(); resolve(value); },
      error: reject,
    });
  });
}

test('retains the exact sale through restart and clears it only after acknowledgement', async () => {
  const name = 'outbox-restart';
  const first = new Outbox<typeof command>(name);
  await first.enqueue(scope, command);
  await first.enqueue(scope, command);
  await assert.rejects(first.enqueue(scope, { ...command, quantity: '4' }), /different checkout/);
  const pending = await first.deliver(scope, command.clientId, async () => ({ kind: 'retry', message: 'Offline' }));
  assert.equal(pending?.kind, 'retry');
  first.close();

  const restarted = new Outbox<typeof command>(name);
  assert.equal((await restarted.list(scope)).length, 1);
  assert.equal((await restarted.list({ ...scope, userId: 'cashier-b' })).length, 0);
  assert.equal((await restarted.list({ ...scope, businessId: 'business-b' })).length, 0);
  const delivered = await restarted.deliver(scope, command.clientId, async (stored) => {
    assert.deepEqual(stored, command);
    return { kind: 'accepted', receipt: { id: 'canonical-a', number: 'POS-1', total: '4.00' } };
  }, true);
  assert.deepEqual(delivered, { kind: 'accepted', receipt: { id: 'canonical-a', number: 'POS-1', total: '4.00' } });
  assert.deepEqual(await restarted.list(scope), []);
  restarted.close();

  const receipts = new Outbox<typeof command>(name);
  try {
    const recovered = await snapshot(receipts.observe(scope));
    assert.ok(recovered.lastAcceptedAt);
    assert.deepEqual(recovered.receipts, [{ id: 'canonical-a', number: 'POS-1', acceptedAt: recovered.lastAcceptedAt }]);
    for (const otherScope of [
      { ...scope, api: 'http://localhost:3010/api' },
      { ...scope, userId: 'cashier-b' },
      { ...scope, businessId: 'business-b' },
    ]) {
      assert.deepEqual(await snapshot(receipts.observe(otherScope)), { entries: [], lastAcceptedAt: undefined, receipts: [] });
    }
  } finally {
    receipts.close();
  }
});

test('preserves queued commands and the last synchronization time when upgrading the browser database', async () => {
  const name = 'outbox-upgrade';
  const previous = new Dexie(name);
  previous.version(1).stores({ commands: 'key, scope' });
  previous.version(2).stores({ acknowledgements: 'scope' });
  const scopeKey = JSON.stringify([scope.api, scope.userId, scope.businessId]);
  const acceptedAt = Date.now();
  try {
    await previous.table('acknowledgements').put({ scope: scopeKey, acceptedAt });
    await previous.table('commands').add({
      key: JSON.stringify([scopeKey, command.clientId]), scope: scopeKey, command,
      createdAt: acceptedAt, attempts: 0, retryAfter: 0, state: 'pending',
    });
  } finally {
    previous.close();
  }
  const upgraded = new Outbox<typeof command>(name);
  try {
    const recovered = await snapshot(upgraded.observe(scope));
    assert.equal(recovered.lastAcceptedAt, acceptedAt);
    assert.deepEqual(recovered.receipts, []);
    assert.deepEqual(recovered.entries.map((entry) => entry.command), [command]);
  } finally {
    upgraded.close();
  }
});

test('retains a rejected sale for review and skips automatic resubmission', async () => {
  const outbox = new Outbox<typeof command>('outbox-review');
  await outbox.enqueue(scope, command);
  await outbox.deliver(scope, command.clientId, async () => ({ kind: 'review', message: 'Stock conflict' }));
  assert.equal((await outbox.list(scope))[0]?.message, 'Stock conflict');
  assert.equal((await outbox.list(scope))[0]?.state, 'review');
  assert.deepEqual((await snapshot(outbox.observe(scope))).receipts, []);
  assert.equal(await outbox.deliver(scope, command.clientId, async () => {
    throw new Error('A rejected sale must be retained');
  }, true), undefined);
  outbox.close();
});
