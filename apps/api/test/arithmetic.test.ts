import assert from 'node:assert/strict';
import test from 'node:test';
import { onboarding, productUpdate, saleCreate } from '../src/contracts.js';
import { asQuantity, roundPositiveQuotient } from '../src/stock.js';
import { amountFromMinor, decimalToInteger } from '../src/workspace.js';

test('decimal conversion retains exact minor units and quantities', () => {
  assert.equal(decimalToInteger('999999999999.99', 2), 99_999_999_999_999n);
  assert.equal(amountFromMinor(-1n), '-0.01');
  assert.equal(decimalToInteger('12.3', 3), 12_300n);
  assert.equal(asQuantity(12_300n), '12.300');
  assert.equal(roundPositiveQuotient(1050n, 100n), 11n);
  assert.equal(roundPositiveQuotient(1049n, 100n), 10n);
});

test('product patches preserve omitted stock settings and reject empty writes', () => {
  assert.deepEqual(productUpdate.parse({ version: 2, name: 'New name' }), { version: 2, name: 'New name' });
  assert.equal(productUpdate.safeParse({ version: 2 }).success, false);
  assert.equal(productUpdate.safeParse({ version: 2, stock: '1' }).success, false);
});

test('sale commands reject duplicate lines and sub-milli stock values', () => {
  const item = { productId: '959b731a-f3f2-4ec4-aa48-c5cc10e283e8', quantity: '1.2', unitPrice: '5.50' };
  const command = {
    clientId: '059d34ee-72dd-4217-b862-8a758300efb7', branchId: '0415e287-3790-4659-adfc-19e5e50e6da8',
    warehouseId: '0370d53b-be50-4a29-a6d1-dff867e136d2', items: [item], payment: { method: 'cash', amount: '6.60' },
  };
  assert.equal(saleCreate.safeParse(command).success, true);
  assert.equal(saleCreate.safeParse({ ...command, items: [item, { ...item, productId: item.productId.toUpperCase() }] }).success, false);
  assert.equal(saleCreate.safeParse({ ...command, items: [{ ...item, quantity: '1.0001' }] }).success, false);
});

test('onboarding accepts an explicit Pakistan currency and rejects unsupported codes', () => {
  const business = { name: 'Test business', category: 'retail' };
  assert.equal(onboarding.parse({ ...business, currency: 'PKR' }).currency, 'PKR');
  assert.equal(onboarding.parse({ ...business, currency: 'USD' }).currency, 'USD');
  assert.equal(onboarding.safeParse({ ...business, currency: 'ZZZ' }).success, false);
});
