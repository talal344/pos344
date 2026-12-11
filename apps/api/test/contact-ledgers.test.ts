import assert from 'node:assert/strict';
import test from 'node:test';
import { contactLedgerListQuery, customerLedgerQuery, supplierLedgerQuery } from '../src/contact-ledgers.js';

const branchId = '123e4567-e89b-12d3-a456-426614174001';

test('contact ledger lists default the search and paging', () => {
  assert.deepEqual(contactLedgerListQuery.parse({}), { q: '', page: 1, limit: 20 });
  assert.deepEqual(contactLedgerListQuery.parse({ q: '  Ahmed ', page: '2', limit: '50' }),
    { q: 'Ahmed', page: 2, limit: 50 });
  assert.equal(contactLedgerListQuery.safeParse({ q: 'x'.repeat(121) }).success, false);
  assert.equal(contactLedgerListQuery.safeParse({ limit: '101' }).success, false);
  assert.equal(contactLedgerListQuery.safeParse({ extra: true }).success, false);
});

test('contact ledger statements validate the period and branch filter', () => {
  const period = { from: '2026-01-01', through: '2026-12-11' };
  assert.equal(customerLedgerQuery.safeParse(period).success, true);
  assert.equal(customerLedgerQuery.safeParse({ ...period, branchId }).success, true);
  assert.equal(customerLedgerQuery.safeParse({ ...period, branchId: 'main' }).success, false);
  assert.equal(customerLedgerQuery.safeParse({ from: '2026-12-11', through: '2026-01-01' }).success, false);
  assert.equal(customerLedgerQuery.safeParse({ from: '2025-01-01', through: '2026-12-11' }).success, false);
  assert.equal(supplierLedgerQuery.safeParse(period).success, true);
  assert.equal(supplierLedgerQuery.safeParse({ ...period, branchId }).success, false);
  assert.equal(supplierLedgerQuery.safeParse({ from: '2026-02-30', through: '2026-12-11' }).success, false);
});
