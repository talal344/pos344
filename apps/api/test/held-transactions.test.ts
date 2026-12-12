import assert from 'node:assert/strict';
import test from 'node:test';
import { heldTransactionCreate, heldTransactionQuery } from '../src/held-transactions.js';

const branchId = '123e4567-e89b-12d3-a456-426614174000';
const warehouseId = '123e4567-e89b-12d3-a456-426614174001';
const productId = '123e4567-e89b-12d3-a456-426614174002';
const otherProductId = '123e4567-e89b-12d3-a456-426614174003';

const valid = {
  branchId, warehouseId,
  items: [{ productId, quantity: '2' }, { productId: otherProductId, quantity: '0.5' }],
};

test('held transaction contract accepts a parked cart with label, customer, and discount', () => {
  assert.equal(heldTransactionCreate.safeParse(valid).success, true);
  assert.equal(heldTransactionCreate.safeParse({
    ...valid, label: '  Ahmed — will return  ', discount: '50.25',
    customerId: '123e4567-e89b-12d3-a456-426614174004',
  }).success, true);
  const parsed = heldTransactionCreate.parse({ ...valid, label: '  Ahmed  ' });
  assert.equal(parsed.label, 'Ahmed');
});

test('held transaction contract rejects empty, duplicate, and oversized carts', () => {
  assert.equal(heldTransactionCreate.safeParse({ ...valid, items: [] }).success, false);
  assert.equal(heldTransactionCreate.safeParse({
    ...valid, items: [{ productId, quantity: '1' }, { productId: productId.toUpperCase(), quantity: '1' }],
  }).success, false);
  assert.equal(heldTransactionCreate.safeParse({
    ...valid,
    items: Array.from({ length: 101 }, (_, index) => ({
      productId: `123e4567-e89b-12d3-a456-${String(index).padStart(12, '0')}`, quantity: '1',
    })),
  }).success, false);
});

test('held transaction contract rejects bad quantities, prices-as-discount, and extras', () => {
  for (const quantity of ['0', '-1', '1.0001', 'abc', '']) {
    assert.equal(heldTransactionCreate.safeParse({
      ...valid, items: [{ productId, quantity }],
    }).success, false, quantity);
  }
  assert.equal(heldTransactionCreate.safeParse({ ...valid, discount: '-5' }).success, false);
  assert.equal(heldTransactionCreate.safeParse({ ...valid, discount: '5.999' }).success, false);
  assert.equal(heldTransactionCreate.safeParse({ ...valid, label: 'x'.repeat(121) }).success, false);
  assert.equal(heldTransactionCreate.safeParse({ ...valid, total: '100' }).success, false);
  assert.equal(heldTransactionCreate.safeParse({
    ...valid, items: [{ productId, quantity: '1', unitPrice: '10' }],
  }).success, false);
});

test('held transaction list query requires a branch', () => {
  assert.equal(heldTransactionQuery.safeParse({ branchId }).success, true);
  assert.equal(heldTransactionQuery.safeParse({}).success, false);
  assert.equal(heldTransactionQuery.safeParse({ branchId, extra: 'x' }).success, false);
});
