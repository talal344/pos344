import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { newEntry } from '@pos-pro/sync-engine/outbox-model';
import { SqliteOutbox } from '../src/sqlite-outbox.ts';

const scope = { api: 'http://localhost:3000/api', userId: 'cashier', businessId: 'shop' };
const empty = { entries: [], receipts: [] };

test('preserves commands and transitions across SQLite reopen', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'pos-pro-sqlite-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, 'outbox.sqlite');
  const command = { clientId: 'command', exactSalePrice: '1.25' };
  const review = { clientId: 'review' };
  const old = new SqliteOutbox(path);
  try {
    old.importSnapshot(scope, { entries: [newEntry(scope, command)], receipts: [{ id: 'prior', number: 'INV-01', acceptedAt: 100 }], lastAcceptedAt: 100 });
    old.enqueue(scope, command);
    assert.throws(() => old.enqueue(scope, { ...command, exactSalePrice: '1.26' }), /different checkout payload/);
    old.settle(scope, command.clientId, { kind: 'retry', message: 'Offline' });
    old.enqueue(scope, review);
    old.settle(scope, review.clientId, { kind: 'review', message: 'Stock changed' });
    old.recordReviewCheck(scope, review.clientId, 'Returned customer money');
  } finally { old.close(); }

  const reopened = new SqliteOutbox(path);
  try {
    reopened.importSnapshot(scope, empty);
    assert.deepEqual(reopened.get(scope, command.clientId)?.command, command);
    assert.equal(reopened.get(scope, command.clientId)?.attempts, 1);
    assert.equal(reopened.get(scope, review.clientId)?.state, 'resolved');
    assert.equal(reopened.get(scope, review.clientId)?.resolution, 'Returned customer money');
    assert.equal(reopened.snapshot(scope).lastAcceptedAt, 100);
    assert.deepEqual(reopened.snapshot({ ...scope, api: 'https://other.example/api' }).entries, []);
    assert.deepEqual(reopened.snapshot({ ...scope, userId: 'another cashier' }).entries, []);
    assert.deepEqual(reopened.snapshot({ ...scope, businessId: 'another shop' }).entries, []);
    reopened.settle(scope, command.clientId, { kind: 'accepted', receipt: { id: 'sale', number: 'INV-02' } });
    assert.equal(reopened.get(scope, command.clientId), undefined);
    assert.deepEqual(reopened.snapshot(scope).receipts.map(({ id }) => id), ['sale', 'prior']);
  } finally { reopened.close(); }

  const finished = new SqliteOutbox(path);
  try {
    finished.importSnapshot(scope, { entries: [newEntry(scope, command)], receipts: [], lastAcceptedAt: 100 });
    assert.equal(finished.get(scope, command.clientId), undefined);
    assert.equal(finished.snapshot(scope).receipts[0]?.number, 'INV-02');
  } finally { finished.close(); }
});

test('rolls back a partial import and retains only the latest 20 receipt references', () => {
  const outbox = new SqliteOutbox(':memory:');
  try {
    const first = newEntry(scope, { clientId: 'first' });
    const foreign = newEntry({ ...scope, businessId: 'another' }, { clientId: 'foreign' });
    assert.throws(() => outbox.importSnapshot(scope, { entries: [first, foreign], receipts: [] }), /outside this workspace/);
    assert.equal(outbox.hasImported(scope), false);
    assert.equal(outbox.get(scope, first.command.clientId), undefined);
    outbox.importSnapshot(scope, {
      entries: [first],
      receipts: Array.from({ length: 22 }, (_, index) => ({ id: `id${index}`, number: `INV-${index}`, acceptedAt: 100 + index })),
      lastAcceptedAt: 121,
    });
    const { receipts } = outbox.snapshot(scope);
    assert.equal(receipts.length, 20);
    assert.equal(receipts[0]?.number, 'INV-21');
    assert.equal(receipts.at(-1)?.number, 'INV-2');
  } finally { outbox.close(); }
});
