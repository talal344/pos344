import assert from 'node:assert/strict';
import test from 'node:test';
import { forecastSales } from '../src/sales-forecast.js';

const dates = Array.from({ length: 28 }, (_, index) => new Date(Date.UTC(2024, 1, 2 + index)).toISOString().slice(0, 10));

test('forecasts matching weekdays across leap day and preserves signed minor units', () => {
  const daily = dates.map((date, index) => ({
    date, revenueMinor: ['900719925474099302', '-2', '2', '0', '0', '0', '0'][index] ?? '0', salesCount: index < 7 ? 1 : 0,
  }));
  const estimate = forecastSales(daily, 14, true);
  assert.equal(estimate.status, 'estimate');
  assert.deepEqual(estimate.estimates.slice(0, 3), [
    { date: '2024-03-01', revenue: '2251799813685248.26' },
    { date: '2024-03-02', revenue: '-0.01' },
    { date: '2024-03-03', revenue: '0.01' },
  ]);
  assert.equal(estimate.estimates[13]?.date, '2024-03-14');
  assert.deepEqual(estimate.estimates.slice(7).map(({ revenue }) => revenue), estimate.estimates.slice(0, 7).map(({ revenue }) => revenue));
  assert.equal(estimate.estimatedTotal, '4503599627370496.52');
  assert.equal(estimate.history.at(-1)?.date, '2024-02-29');
});

test('withholds forecasts for short history or too few days with sales', () => {
  const daily = dates.map((date, index) => ({ date, revenueMinor: '0', salesCount: index < 6 ? 1 : 0 }));
  const sparse = forecastSales(daily, 7, true);
  assert.equal(sparse.status, 'insufficient_history');
  assert.equal(sparse.salesDays, 6);
  assert.equal(sparse.estimatedTotal, null);
  assert.deepEqual(sparse.estimates, []);
  assert.equal(sparse.history.length, 28);
  const short = forecastSales(daily.map((day) => ({ ...day, salesCount: 1 })), 7, false);
  assert.equal(short.status, 'insufficient_history');
  assert.equal(short.hasFullWindow, false);
});
