import assert from 'node:assert/strict';
import test from 'node:test';
import { expenseCreate, expenseQuery, expenseReversal } from '../src/expenses.js';

const clientId = '123e4567-e89b-12d3-a456-426614174000';
const branchId = '123e4567-e89b-12d3-a456-426614174001';

test('expense commands require a positive exact amount and a known tender', () => {
  const valid = {
    clientId, branchId, expenseDate: '2026-12-11', account: '5210',
    paidFrom: 'cash', amount: '15000.50', payee: 'Landlord',
  };
  assert.deepEqual(expenseCreate.parse(valid), valid);
  assert.equal(expenseCreate.safeParse({ ...valid, amount: '0.00' }).success, false);
  assert.equal(expenseCreate.safeParse({ ...valid, amount: '10.999' }).success, false);
  assert.equal(expenseCreate.safeParse({ ...valid, paidFrom: 'card' }).success, false);
  assert.equal(expenseCreate.safeParse({ ...valid, payee: '  ' }).success, false);
  assert.equal(expenseCreate.safeParse({ ...valid, extra: true }).success, false);
});

test('expense reversals and listings validate dates and reasons', () => {
  assert.deepEqual(
    expenseReversal.parse({ clientId, expenseDate: '2026-12-11', reason: 'Wrong amount' }),
    { clientId, expenseDate: '2026-12-11', reason: 'Wrong amount' },
  );
  assert.equal(expenseReversal.safeParse({ clientId, expenseDate: '2026-12-11', reason: '' }).success, false);
  assert.equal(expenseQuery.safeParse({ from: '2026-12-01', through: '2026-12-11' }).success, true);
  assert.equal(expenseQuery.safeParse({ from: '2026-12-11', through: '2026-12-01' }).success, false);
});
