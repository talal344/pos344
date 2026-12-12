import assert from 'node:assert/strict';
import test from 'node:test';
import { pricePromotions, promotionCreate, type PromotionLine, type PromotionRule } from '../src/promotions.js';

const categoryId = '123e4567-e89b-12d3-a456-426614174010';
const productId = '123e4567-e89b-12d3-a456-426614174011';
const otherProductId = '123e4567-e89b-12d3-a456-426614174012';
const now = new Date('2026-12-13T10:00:00Z');

function rule(overrides: Partial<PromotionRule> = {}): PromotionRule {
  return {
    id: '123e4567-e89b-12d3-a456-426614174020', name: 'Offer', kind: 'percent', scope: 'all',
    categoryId: null, productId: null, percentBps: 1000, amountMinor: null,
    buyQuantity: null, getQuantity: null, minSubtotalMinor: 0n,
    startsAt: null, endsAt: null, isActive: true,
    createdAt: new Date('2026-12-01T00:00:00Z'), ...overrides,
  };
}

function line(overrides: Partial<PromotionLine> = {}): PromotionLine {
  return {
    productId, categoryId, quantityMilli: 1000n, unitPriceMinor: 50000n, totalMinor: 50000n,
    ...overrides,
  };
}

const price = (lines: PromotionLine[], rules: PromotionRule[], manualDiscountMinor = 0n) =>
  pricePromotions(lines, rules, { manualDiscountMinor, now });

test('percentage off everything rounds half up to minor units', () => {
  // 10% of 333.33 = 33.333 -> 33.33; 15% of 10.05 = 1.5075 -> 1.51.
  assert.equal(price([line({ totalMinor: 33333n, unitPriceMinor: 33333n })], [rule()]).totalMinor, 3333n);
  assert.equal(price([line({ totalMinor: 1005n, unitPriceMinor: 1005n })],
    [rule({ percentBps: 1500 })]).totalMinor, 151n);
});

test('percentage scopes to one category or one product only', () => {
  const lines = [line(), line({ productId: otherProductId, categoryId: null, totalMinor: 20000n, unitPriceMinor: 20000n })];
  assert.equal(price(lines, [rule({ scope: 'category', categoryId })]).totalMinor, 5000n);
  assert.equal(price(lines, [rule({ scope: 'product', productId: otherProductId })]).totalMinor, 2000n);
  assert.equal(price(lines, [rule({ scope: 'product', productId: categoryId })]).totalMinor, 0n);
});

test('fixed amount off is capped at the scoped total', () => {
  const fixed = rule({ kind: 'fixed', percentBps: null, amountMinor: 10000n });
  assert.equal(price([line()], [fixed]).totalMinor, 10000n);
  assert.equal(price([line({ totalMinor: 8000n, unitPriceMinor: 8000n })], [fixed]).totalMinor, 8000n - 1n);
  const scoped = rule({ kind: 'fixed', percentBps: null, amountMinor: 10000n, scope: 'category', categoryId });
  const lines = [line({ totalMinor: 6000n, unitPriceMinor: 6000n }),
    line({ productId: otherProductId, categoryId: null, totalMinor: 90000n, unitPriceMinor: 90000n })];
  assert.equal(price(lines, [scoped]).totalMinor, 6000n);
});

test('buy X get Y free counts complete groups of whole units', () => {
  const bxgy = rule({ kind: 'buy_x_get_y', percentBps: null, scope: 'product', productId, buyQuantity: 2, getQuantity: 1 });
  const cart = (quantityMilli: bigint) => [line({ quantityMilli, totalMinor: quantityMilli * 50n })];
  assert.equal(price(cart(2000n), [bxgy]).totalMinor, 0n);
  assert.equal(price(cart(3000n), [bxgy]).totalMinor, 50000n);
  assert.equal(price(cart(5000n), [bxgy]).totalMinor, 50000n);
  assert.equal(price(cart(6000n), [bxgy]).totalMinor, 100000n);
  assert.equal(price(cart(6500n), [bxgy]).totalMinor, 100000n);
});

test('validity window, active flag, and minimum basket gate eligibility', () => {
  const cart = [line()];
  assert.equal(price(cart, [rule({ isActive: false })]).totalMinor, 0n);
  assert.equal(price(cart, [rule({ startsAt: new Date('2026-12-14T00:00:00Z') })]).totalMinor, 0n);
  assert.equal(price(cart, [rule({ startsAt: now })]).totalMinor, 5000n);
  assert.equal(price(cart, [rule({ endsAt: now })]).totalMinor, 0n);
  assert.equal(price(cart, [rule({ endsAt: new Date('2026-12-14T00:00:00Z') })]).totalMinor, 5000n);
  assert.equal(price(cart, [rule({ minSubtotalMinor: 50001n })]).totalMinor, 0n);
  assert.equal(price(cart, [rule({ minSubtotalMinor: 50000n })]).totalMinor, 5000n);
});

test('promotions stack oldest first and never take revenue to zero', () => {
  const older = rule({ id: '123e4567-e89b-12d3-a456-426614174021', name: 'Older', percentBps: 5000 });
  const newer = rule({ id: '123e4567-e89b-12d3-a456-426614174022', name: 'Newer', percentBps: 5000,
    createdAt: new Date('2026-12-02T00:00:00Z') });
  const result = price([line()], [newer, older]);
  assert.deepEqual(result.applied.map(({ name, discountMinor }) => [name, discountMinor]),
    [['Older', 25000n], ['Newer', 24999n]]);
  assert.equal(result.totalMinor, 49999n);
});

test('manual discount shrinks the promotion headroom', () => {
  const result = price([line()], [rule({ percentBps: 10000 })], 40000n);
  assert.equal(result.totalMinor, 9999n);
  assert.equal(price([line()], [rule()], 49999n).totalMinor, 0n);
});

test('promotion contract accepts each kind and rejects mismatched fields', () => {
  assert.equal(promotionCreate.safeParse({ name: 'Sale', kind: 'percent', scope: 'all', percentBps: 1000 }).success, true);
  assert.equal(promotionCreate.safeParse({
    name: 'Tea offer', kind: 'buy_x_get_y', scope: 'product', productId, buyQuantity: 2, getQuantity: 1,
    minSubtotal: '1000', startsAt: '2026-12-13T00:00:00Z', endsAt: '2026-12-20T00:00:00Z',
  }).success, true);
  assert.equal(promotionCreate.safeParse({ name: 'Sale', kind: 'percent', scope: 'category', percentBps: 1000 }).success, false);
  assert.equal(promotionCreate.safeParse({ name: 'Sale', kind: 'percent', scope: 'all' }).success, false);
  assert.equal(promotionCreate.safeParse({ name: 'Sale', kind: 'fixed', scope: 'all', amount: '0' }).success, false);
  assert.equal(promotionCreate.safeParse({ name: 'Sale', kind: 'fixed', scope: 'all', amount: '50', percentBps: 500 }).success, false);
  assert.equal(promotionCreate.safeParse({ name: 'Sale', kind: 'buy_x_get_y', scope: 'all', buyQuantity: 2, getQuantity: 1 }).success, false);
  assert.equal(promotionCreate.safeParse({
    name: 'Sale', kind: 'percent', scope: 'all', percentBps: 1000,
    startsAt: '2026-12-20T00:00:00Z', endsAt: '2026-12-13T00:00:00Z',
  }).success, false);
  assert.equal(promotionCreate.safeParse({ name: 'Sale', kind: 'percent', scope: 'all', percentBps: 10001 }).success, false);
  assert.equal(promotionCreate.safeParse({ name: 'Sale', kind: 'percent', scope: 'all', percentBps: 1000, extra: 1 }).success, false);
});
