import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Outbox } from '../src/index.js';

const scope = { api: 'http://localhost:3000/api', userId: 'cashier-a', businessId: 'business-a' };
const command = { clientId: 'checkout-a', quantity: '3' };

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
    return { kind: 'accepted', receipt: { number: 'POS-1' } };
  }, true);
  assert.deepEqual(delivered, { kind: 'accepted', receipt: { number: 'POS-1' } });
  assert.deepEqual(await restarted.list(scope), []);
  restarted.close();
});

test('retains a rejected sale for review and skips automatic resubmission', async () => {
  const outbox = new Outbox<typeof command>('outbox-review');
  await outbox.enqueue(scope, command);
  await outbox.deliver(scope, command.clientId, async () => ({ kind: 'review', message: 'Stock conflict' }));
  assert.equal((await outbox.list(scope))[0]?.message, 'Stock conflict');
  assert.equal((await outbox.list(scope))[0]?.state, 'review');
  assert.equal(await outbox.deliver(scope, command.clientId, async () => {
    throw new Error('A rejected sale must be retained');
  }, true), undefined);
  outbox.close();
});
