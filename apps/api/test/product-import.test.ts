import assert from 'node:assert/strict';
import test from 'node:test';
import {
  importMovementClientId, productImportConfirm, productImportPreview, validateImportRows,
  type ImportRowInput,
} from '../src/product-import.js';

const warehouseId = '123e4567-e89b-12d3-a456-426614174000';
const clientId = '123e4567-e89b-12d3-a456-426614174001';

function row(overrides: Partial<ImportRowInput> = {}): ImportRowInput {
  return {
    name: 'Surf Excel 1kg', sku: 'SURF-1KG', barcode: '8964001000011',
    retailPrice: '850', cost: '700.50', openingStock: '24',
    category: 'Detergents', brand: 'Surf', unit: 'Piece', status: 'active',
    ...overrides,
  };
}

const fullAccess = { canSetCost: true, canReceiveStock: true };
const emptyCatalog = { skus: new Set<string>(), barcodes: new Set<string>() };

test('import contracts accept bounded row batches and reject extras', () => {
  assert.equal(productImportPreview.safeParse({ warehouseId, rows: [row()] }).success, true);
  assert.equal(productImportConfirm.safeParse({ warehouseId, clientId, rows: [row()] }).success, true);
  assert.equal(productImportPreview.safeParse({ warehouseId, rows: [] }).success, false);
  assert.equal(productImportPreview.safeParse({ warehouseId, rows: [{ ...row(), extra: 'x' }] }).success, false);
  assert.equal(productImportPreview.safeParse({
    warehouseId, rows: Array.from({ length: 1001 }, () => row()),
  }).success, false);
});

test('a valid file validates ready with exact price, cost and opening stock', () => {
  const { results, valid } = validateImportRows([
    row(),
    row({ name: 'Tapal Tea 950g', sku: 'TEA-950', barcode: '', retailPrice: '1450.75', cost: '', openingStock: '', category: '', brand: '', unit: '', status: '' }),
  ], emptyCatalog, fullAccess);
  assert.deepEqual(results.map(({ status }) => status), ['ready', 'ready']);
  assert.equal(valid.length, 2);
  assert.equal(valid[0]?.price, '850');
  assert.equal(valid[0]?.cost, '700.50');
  assert.equal(valid[0]?.openingStock, '24');
  assert.equal(valid[1]?.barcode, null);
  assert.equal(valid[1]?.cost, '0');
  assert.equal(valid[1]?.openingStock, '0');
  assert.equal(valid[1]?.status, 'active');
});

test('duplicate SKUs are skipped, in-file and against the catalog, case-insensitively', () => {
  const { results, valid } = validateImportRows([
    row(),
    row({ name: 'Copy', sku: 'surf-1kg', barcode: '8964001000028' }),
    row({ name: 'Existing', sku: 'OLD-1', barcode: '8964001000035' }),
  ], { skus: new Set(['old-1']), barcodes: new Set() }, fullAccess);
  assert.deepEqual(results.map(({ status }) => status), ['ready', 'skip', 'skip']);
  assert.match(results[1]?.errors[0] ?? '', /Duplicate SKU in this file/);
  assert.match(results[2]?.errors[0] ?? '', /already exists/);
  assert.equal(valid.length, 1);
});

test('bad prices, quantities and missing fields are row errors with CSV line numbers', () => {
  const { results, valid } = validateImportRows([
    row({ retailPrice: 'eight-fifty' }),
    row({ sku: 'B-2', barcode: '', openingStock: '-3' }),
    row({ sku: '', barcode: '' }),
    row({ sku: 'B-4', barcode: '', cost: '10.999' }),
    row({ sku: 'B-5', barcode: '', status: 'deleted' }),
  ], emptyCatalog, fullAccess);
  assert.deepEqual(results.map(({ status }) => status), ['error', 'error', 'error', 'error', 'error']);
  assert.deepEqual(results.map(({ line }) => line), [2, 3, 4, 5, 6]);
  assert.match(results[0]?.errors.join(' ') ?? '', /Retail price/);
  assert.match(results[1]?.errors.join(' ') ?? '', /Opening stock/);
  assert.equal(valid.length, 0);
});

test('duplicate barcodes are errors, in-file and against the catalog', () => {
  const { results } = validateImportRows([
    row(),
    row({ sku: 'OTHER-1' }),
    row({ sku: 'OTHER-2', barcode: '8964001999999' }),
  ], { skus: new Set(), barcodes: new Set(['8964001999999']) }, fullAccess);
  assert.deepEqual(results.map(({ status }) => status), ['ready', 'error', 'error']);
  assert.match(results[1]?.errors.join(' ') ?? '', /duplicated in this file/);
  assert.match(results[2]?.errors.join(' ') ?? '', /already belongs/);
});

test('cost and opening stock respect role permissions', () => {
  const noCost = validateImportRows([row()], emptyCatalog, { canSetCost: false, canReceiveStock: true });
  assert.equal(noCost.results[0]?.status, 'error');
  assert.match(noCost.results[0]?.errors.join(' ') ?? '', /does not allow setting product cost/);

  const noStock = validateImportRows([row()], emptyCatalog, { canSetCost: true, canReceiveStock: false });
  assert.equal(noStock.results[0]?.status, 'error');
  assert.match(noStock.results[0]?.errors.join(' ') ?? '', /does not allow receiving opening stock/);

  const zeroed = validateImportRows(
    [row({ cost: '0', openingStock: '0' })], emptyCatalog, { canSetCost: false, canReceiveStock: false });
  assert.equal(zeroed.results[0]?.status, 'ready');
});

test('archived rows import without stock but cannot receive opening stock', () => {
  const { results, valid } = validateImportRows([
    row({ status: 'Archived', openingStock: '0' }),
    row({ sku: 'ARC-2', barcode: '', status: 'archived', openingStock: '5' }),
  ], emptyCatalog, fullAccess);
  assert.deepEqual(results.map(({ status }) => status), ['ready', 'error']);
  assert.equal(valid[0]?.status, 'archived');
});

test('opening-stock movement IDs are deterministic per batch and SKU', () => {
  const first = importMovementClientId(clientId, 'SURF-1KG');
  assert.equal(first, importMovementClientId(clientId, 'surf-1kg'));
  assert.notEqual(first, importMovementClientId(clientId, 'TEA-950'));
  assert.match(first, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-a[0-9a-f]{3}-[0-9a-f]{12}$/);
});
