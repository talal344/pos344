import assert from 'node:assert/strict'
import test from 'node:test'
import { pricePromotions, type ActivePromotion, type PromotionLine } from '../src/promotions.ts'
import { cartTotals, decimal } from '../src/quick-sale.ts'

// These vectors mirror apps/api/test/promotions.test.ts: the checkout
// preview must match the authoritative server calculation exactly.

const categoryId = '123e4567-e89b-12d3-a456-426614174010'
const productId = '123e4567-e89b-12d3-a456-426614174011'
const otherProductId = '123e4567-e89b-12d3-a456-426614174012'
const now = new Date('2026-12-13T10:00:00Z')

function rule(overrides: Partial<ActivePromotion> = {}): ActivePromotion {
  return {
    id: '123e4567-e89b-12d3-a456-426614174020', name: 'Offer', kind: 'percent', scope: 'all',
    categoryId: null, productId: null, percentBps: 1000, amount: null,
    buyQuantity: null, getQuantity: null, minSubtotal: '0.00',
    startsAt: null, endsAt: null, isActive: true,
    createdAt: '2026-12-01T00:00:00Z', ...overrides,
  }
}

function line(overrides: Partial<PromotionLine> = {}): PromotionLine {
  return {
    productId, categoryId, quantityMilli: 1000n, unitPriceMinor: 50000n, totalMinor: 50000n,
    ...overrides,
  }
}

const price = (lines: PromotionLine[], rules: ActivePromotion[], manualDiscountMinor = 0n) =>
  pricePromotions(lines, rules, { manualDiscountMinor, now })

test('preview percentage, scope, and fixed amounts match the server', () => {
  assert.equal(price([line({ totalMinor: 33333n, unitPriceMinor: 33333n })], [rule()]).totalMinor, 3333n)
  const lines = [line(), line({ productId: otherProductId, categoryId: null, totalMinor: 20000n, unitPriceMinor: 20000n })]
  assert.equal(price(lines, [rule({ scope: 'category', categoryId })]).totalMinor, 5000n)
  assert.equal(price(lines, [rule({ scope: 'product', productId: otherProductId })]).totalMinor, 2000n)
  const fixed = rule({ kind: 'fixed', percentBps: null, amount: '100.00' })
  assert.equal(price([line()], [fixed]).totalMinor, 10000n)
  assert.equal(price([line({ totalMinor: 8000n, unitPriceMinor: 8000n })], [fixed]).totalMinor, 7999n)
})

test('preview buy-X-get-Y, window, and minimum basket match the server', () => {
  const bxgy = rule({ kind: 'buy_x_get_y', percentBps: null, scope: 'product', productId, buyQuantity: 2, getQuantity: 1 })
  const cart = (quantityMilli: bigint) => [line({ quantityMilli, totalMinor: quantityMilli * 50n })]
  assert.equal(price(cart(2000n), [bxgy]).totalMinor, 0n)
  assert.equal(price(cart(3000n), [bxgy]).totalMinor, 50000n)
  assert.equal(price(cart(6000n), [bxgy]).totalMinor, 100000n)
  assert.equal(price([line()], [rule({ endsAt: '2026-12-13T10:00:00Z' })]).totalMinor, 0n)
  assert.equal(price([line()], [rule({ minSubtotal: '500.01' })]).totalMinor, 0n)
  assert.equal(price([line()], [rule({ minSubtotal: '500.00' })]).totalMinor, 5000n)
})

test('preview stacking and headroom match the server', () => {
  const older = rule({ id: '123e4567-e89b-12d3-a456-426614174021', name: 'Older', percentBps: 5000 })
  const newer = rule({ id: '123e4567-e89b-12d3-a456-426614174022', name: 'Newer', percentBps: 5000,
    createdAt: '2026-12-02T00:00:00Z' })
  const result = price([line()], [newer, older])
  assert.deepEqual(result.applied.map(({ name, discountMinor }) => [name, discountMinor]),
    [['Older', 25000n], ['Newer', 24999n]])
  assert.equal(price([line()], [rule({ percentBps: 10000 })], 40000n).totalMinor, 9999n)
})

test('quick sale totals tax the promotion-discounted revenue', () => {
  const totals = cartTotals([{ productId: 'a', price: '500.00', quantityMilli: 1000n }], 1000, 5000n)
  assert.equal(decimal(totals.subtotal), '500.00')
  assert.equal(decimal(totals.tax), '45.00')
  assert.equal(decimal(totals.total), '495.00')
})
