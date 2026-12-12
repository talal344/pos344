import assert from 'node:assert/strict';
import test from 'node:test';
import { pettyCashCreate, pettyCashQuery, pettyCashReversal } from '../src/petty-cash.js';

const clientId = '123e4567-e89b-12d3-a456-426614174000';
const branchId = '123e4567-e89b-12d3-a456-426614174001';

test('petty cash commands validate each kind with a positive exact amount', () => {
  const topUp = {
    clientId, branchId, transactionDate: '2026-12-11', kind: 'top_up',
    tender: 'cash', amount: '5000.00',
  };
  assert.deepEqual(pettyCashCreate.parse(topUp), topUp);
  assert.equal(pettyCashCreate.safeParse({ ...topUp, amount: '0.00' }).success, false);
  assert.equal(pettyCashCreate.safeParse({ ...topUp, amount: '10.999' }).success, false);
  assert.equal(pettyCashCreate.safeParse({ ...topUp, tender: 'card' }).success, false);
  assert.equal(pettyCashCreate.safeParse({ ...topUp, account: '5270' }).success, false);
  const spend = {
    clientId, branchId, transactionDate: '2026-12-11', kind: 'spend',
    account: '5270', amount: '350.50', payee: 'Stationery shop',
  };
  assert.deepEqual(pettyCashCreate.parse(spend), spend);
  assert.equal(pettyCashCreate.safeParse({ ...spend, payee: '  ' }).success, false);
  assert.equal(pettyCashCreate.safeParse({ ...spend, tender: 'cash' }).success, false);
  const cashReturn = { ...topUp, kind: 'return', tender: 'bank' };
  assert.deepEqual(pettyCashCreate.parse(cashReturn), cashReturn);
  assert.equal(pettyCashCreate.safeParse({ ...topUp, kind: 'transfer' }).success, false);
});

test('petty cash reversals and listings validate dates and reasons', () => {
  assert.deepEqual(
    pettyCashReversal.parse({ clientId, transactionDate: '2026-12-11', reason: 'Wrong branch' }),
    { clientId, transactionDate: '2026-12-11', reason: 'Wrong branch' },
  );
  assert.equal(pettyCashReversal.safeParse({ clientId, transactionDate: '2026-12-11', reason: '' }).success, false);
  assert.equal(pettyCashQuery.safeParse({ from: '2026-12-01', through: '2026-12-11' }).success, true);
  assert.equal(pettyCashQuery.safeParse({ from: '2026-12-11', through: '2026-12-01' }).success, false);
});
