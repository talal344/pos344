import assert from 'node:assert/strict';
import test from 'node:test';
import { incomeCreate, incomeQuery, incomeReversal } from '../src/income.js';

const clientId = '123e4567-e89b-12d3-a456-426614174000';
const branchId = '123e4567-e89b-12d3-a456-426614174001';

test('income commands require a positive exact amount and a known tender', () => {
  const valid = {
    clientId, branchId, incomeDate: '2026-12-11', account: '4210',
    receivedInto: 'bank', amount: '2500.75', payer: 'Supplier rebate',
  };
  assert.deepEqual(incomeCreate.parse(valid), valid);
  assert.equal(incomeCreate.safeParse({ ...valid, amount: '0.00' }).success, false);
  assert.equal(incomeCreate.safeParse({ ...valid, amount: '10.999' }).success, false);
  assert.equal(incomeCreate.safeParse({ ...valid, receivedInto: 'card' }).success, false);
  assert.equal(incomeCreate.safeParse({ ...valid, payer: '  ' }).success, false);
  assert.equal(incomeCreate.safeParse({ ...valid, extra: true }).success, false);
});

test('income reversals and listings validate dates and reasons', () => {
  assert.deepEqual(
    incomeReversal.parse({ clientId, incomeDate: '2026-12-11', reason: 'Wrong category' }),
    { clientId, incomeDate: '2026-12-11', reason: 'Wrong category' },
  );
  assert.equal(incomeReversal.safeParse({ clientId, incomeDate: '2026-12-11', reason: '' }).success, false);
  assert.equal(incomeQuery.safeParse({ from: '2026-12-01', through: '2026-12-11' }).success, true);
  assert.equal(incomeQuery.safeParse({ from: '2026-12-11', through: '2026-12-01' }).success, false);
});
