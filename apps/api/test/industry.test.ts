import assert from 'node:assert/strict';
import test from 'node:test';
import { completeProduction, industryConfiguration, planProduction, recipeUpdate } from '../src/contracts.js';

test('recipe quantities preserve three decimals and reject duplicate UUIDs regardless of case', () => {
  const productId = '00000000-0000-4aaa-8aaa-000000000001';
  const line = { productId, quantity: '0.125' };
  assert.deepEqual(recipeUpdate.parse({ version: 0, ingredients: [{ ...line, productId: productId.toUpperCase() }] }),
    { version: 0, ingredients: [line] });
  for (const quantity of ['0.000', '0.0001', '1e-3', '-0.125']) {
    assert.equal(recipeUpdate.safeParse({ version: 1, ingredients: [{ ...line, quantity }] }).success, false);
  }
  assert.equal(recipeUpdate.safeParse({ version: 1, ingredients: [line, { ...line, productId: productId.toUpperCase() }] }).success, false);
  assert.equal(recipeUpdate.safeParse({ version: 1, ingredients: [] }).success, true);
});

test('industry configuration accepts a versioned set of module codes', () => {
  const input = { preset: 'supermarket', modules: ['pharmacy', 'restaurant'], version: 0 };
  assert.deepEqual(industryConfiguration.parse(input), input);
  assert.equal(industryConfiguration.safeParse({ ...input, version: -1 }).success, false);
  assert.equal(industryConfiguration.safeParse({ ...input, preset: 'Fast Food' }).success, false);
  assert.equal(industryConfiguration.safeParse({ ...input, modules: ['pharmacy', 'pharmacy'] }).success, false);
});

test('production plan and actual yield accept exact positive whole units', () => {
  const uuid = '00000000-0000-4aaa-8aaa-000000000001';
  const plan = { clientId: uuid, warehouseId: uuid, productId: uuid, recipeVersion: 1, quantity: '100', scheduledDate: '2030-01-15' };
  assert.deepEqual(planProduction.parse(plan), plan);
  assert.equal(planProduction.safeParse({ ...plan, scheduledDate: '0000-01-01' }).success, false);
  for (const quantity of ['0', '0.5', '-1', '1e3', '1000000000']) {
    assert.equal(planProduction.safeParse({ ...plan, quantity }).success, false);
    assert.equal(completeProduction.safeParse({ quantity }).success, false);
  }
  assert.deepEqual(completeProduction.parse({ quantity: '3' }), { quantity: '3' });
});
