import assert from 'node:assert/strict'
import test from 'node:test'
import { addOne, cartTotals, decimal, quantityText, stepQuantity, tenderOptions } from '../src/quick-sale.ts'

test('tender options start exact, then round cash amounts with exact change', () => {
  assert.deepEqual(tenderOptions(45_000n), [
    { tendered: 45_000n, change: 0n },
    { tendered: 46_000n, change: 1_000n },
    { tendered: 50_000n, change: 5_000n },
    { tendered: 100_000n, change: 55_000n },
    { tendered: 500_000n, change: 455_000n },
  ])
  assert.deepEqual(tenderOptions(50_050n).slice(0, 3), [
    { tendered: 50_050n, change: 0n },
    { tendered: 51_000n, change: 950n },
    { tendered: 52_000n, change: 1_950n },
  ])
  assert.deepEqual(tenderOptions(0n), [])
  assert.equal(tenderOptions(123_456n).length <= 5, true)
})

test('cart totals keep exact minor arithmetic with tax rounding like checkout', () => {
  const totals = cartTotals([
    { productId: 'a', price: '250.00', quantityMilli: 2000n },
    { productId: 'b', price: '99.99', quantityMilli: 500n },
  ], 1700)
  assert.equal(decimal(totals.subtotal), '550.00')
  assert.equal(decimal(totals.tax), '93.50')
  assert.equal(decimal(totals.total), '643.50')
})

test('quantity add and step cap at sellable stock and floor at zero', () => {
  assert.equal(addOne(0n, '20'), 1000n)
  assert.equal(addOne(19_500n, '20'), 20_000n)
  assert.equal(addOne(20_000n, '20'), 20_000n)
  assert.equal(stepQuantity(1000n, -1, '20'), 0n)
  assert.equal(stepQuantity(0n, -1, '20'), 0n)
  assert.equal(stepQuantity(2500n, 1, '3'), 3000n)
  assert.equal(quantityText(2500n), '2.5')
  assert.equal(quantityText(2000n), '2')
})
