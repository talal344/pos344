import assert from 'node:assert/strict';
import test from 'node:test';
import { breakdownQuery, summarizeBreakdown, summarizeEventRows, summarizeExpenses, summarizeIncome, trimQuantity } from '../src/reports.js';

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

test('customer-wise rows net returns against the original customer and walk-in sales', () => {
  const { items, totals } = summarizeEventRows([
    { key: 'walk-in', label: 'Walk-in', saleCount: 3, returnCount: 1,
      salesMinor: '150000', returnsMinor: '50000', discountMinor: '0', taxMinor: '0', totalMinor: '100000' },
    { key: 'c1', label: 'Ahmad Traders', saleCount: 2, returnCount: 0,
      salesMinor: '200000', returnsMinor: '0', discountMinor: '-10000', taxMinor: '5000', totalMinor: '195000' },
  ]);
  assert.deepEqual(items[0], { key: 'walk-in', label: 'Walk-in', saleCount: 3, returnCount: 1,
    sales: '1500.00', returns: '500.00', discount: '0.00', netRevenue: '1000.00', tax: '0.00', total: '1000.00' });
  assert.deepEqual(totals, { saleCount: 5, returnCount: 1, sales: '3500.00', returns: '500.00',
    discount: '-100.00', netRevenue: '3000.00', tax: '50.00', total: '2950.00' });
});

test('income report nets reversals against recorded income', () => {
  const { items, totals } = summarizeIncome([
    { accountCode: '4200', accountName: 'Service income', entryCount: 2, incomeMinor: '800000', reversalsMinor: '300000' },
    { accountCode: '4300', accountName: 'Other income', entryCount: 1, incomeMinor: '125025', reversalsMinor: '0' },
  ]);
  assert.deepEqual(items[0], { accountCode: '4200', accountName: 'Service income', entryCount: 2,
    income: '8000.00', reversals: '3000.00', net: '5000.00' });
  assert.deepEqual(totals, { entryCount: 3, income: '9250.25', reversals: '3000.00', net: '6250.25' });
});
