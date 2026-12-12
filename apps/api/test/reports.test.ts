import assert from 'node:assert/strict';
import test from 'node:test';
import { breakdownQuery, summarizeBreakdown, summarizeExpenses, trimQuantity } from '../src/reports.js';

test('breakdown report queries validate the date range and branch', () => {
  const branchId = '123e4567-e89b-12d3-a456-426614174001';
  assert.deepEqual(breakdownQuery.parse({ from: '2026-12-01', through: '2026-12-13', branchId }),
    { from: '2026-12-01', through: '2026-12-13', branchId });
  assert.equal(breakdownQuery.safeParse({ from: '2026-12-13', through: '2026-12-01' }).success, false);
  assert.equal(breakdownQuery.safeParse({ from: '2025-01-01', through: '2026-12-13' }).success, false);
  assert.equal(breakdownQuery.safeParse({ from: '2026-12-01', through: '2026-12-13', groupBy: 'day' }).success, false);
});

test('product breakdown nets returned quantity and amount exactly', () => {
  const { items, totals } = summarizeBreakdown([
    { key: 'p1', label: 'Soap', sku: 'IMP-001', quantitySold: '20', quantityReturned: '2.5',
      salesMinor: '500000', returnsMinor: '62500' },
    { key: 'p2', label: 'Tea', sku: 'IMP-002', quantitySold: '15', quantityReturned: '0',
      salesMinor: '675750', returnsMinor: '0' },
  ]);
  assert.deepEqual(items[0], { key: 'p1', label: 'Soap', sku: 'IMP-001', quantitySold: '20',
    quantityReturned: '2.5', quantityNet: '17.5', sales: '5000.00', returns: '625.00', net: '4375.00' });
  assert.deepEqual(totals, { quantitySold: '35', quantityReturned: '2.5', quantityNet: '32.5',
    sales: '11757.50', returns: '625.00', net: '11132.50' });
});

test('expense report nets reversals against recorded expenses', () => {
  const { items, totals } = summarizeExpenses([
    { accountCode: '5210', accountName: 'Rent', entryCount: 2, expensesMinor: '3000000', reversalsMinor: '1500000' },
    { accountCode: '5220', accountName: 'Utilities', entryCount: 1, expensesMinor: '450050', reversalsMinor: '0' },
  ]);
  assert.deepEqual(items[0], { accountCode: '5210', accountName: 'Rent', entryCount: 2,
    expenses: '30000.00', reversals: '15000.00', net: '15000.00' });
  assert.deepEqual(totals, { entryCount: 3, expenses: '34500.50', reversals: '15000.00', net: '19500.50' });
});

test('quantities trim trailing zeros without float noise', () => {
  assert.equal(trimQuantity(0), '0');
  assert.equal(trimQuantity(2.500), '2.5');
  assert.equal(trimQuantity(0.1 + 0.2), '0.3');
  assert.equal(trimQuantity(-1.25), '-1.25');
});
