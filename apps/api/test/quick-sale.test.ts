import assert from 'node:assert/strict';
import test from 'node:test';
import { quickSaleQuery, rankQuickSaleProducts, type QuickSaleCandidate } from '../src/quick-sale.js';

const branchId = '123e4567-e89b-12d3-a456-426614174000';
const warehouseId = '123e4567-e89b-12d3-a456-426614174001';

test('quick sale query requires branch and warehouse, bounds the grid', () => {
  assert.equal(quickSaleQuery.parse({ branchId, warehouseId }).limit, 24);
  assert.equal(quickSaleQuery.parse({ branchId, warehouseId, limit: '48' }).limit, 48);
  assert.equal(quickSaleQuery.safeParse({ branchId }).success, false);
  assert.equal(quickSaleQuery.safeParse({ warehouseId }).success, false);
  assert.equal(quickSaleQuery.safeParse({ branchId, warehouseId, limit: 49 }).success, false);
  assert.equal(quickSaleQuery.safeParse({ branchId, warehouseId, extra: 'x' }).success, false);
});

function candidate(name: string, saleLines: number, quantitySold: string, lastSoldAt: string | null): QuickSaleCandidate {
  return {
    id: `123e4567-e89b-12d3-a456-${name.padEnd(12, '0').slice(0, 12)}`, name, sku: name, barcode: null, categoryId: null,
    priceMinor: '10000', sellableStock: '10', recipeStock: null,
    saleLines, quantitySold, lastSoldAt: lastSoldAt ? new Date(lastSoldAt) : null,
  };
}

test('favorites rank by sale frequency, then quantity, then recency', () => {
  const ranked = rankQuickSaleProducts([
    candidate('rare', 1, '50', '2026-12-12T00:00:00Z'),
    candidate('daily', 20, '20', '2026-12-01T00:00:00Z'),
    candidate('bulk', 20, '80.5', '2026-11-01T00:00:00Z'),
    candidate('recent', 20, '80.5', '2026-12-10T00:00:00Z'),
  ], 3);
  assert.deepEqual(ranked.map(({ name }) => name), ['recent', 'bulk', 'daily']);
});
