import assert from 'node:assert/strict';
import test from 'node:test';
import { saleCreate } from '../src/contracts.js';
import {
  canTransition, effectiveStatus, priceQuotation,
  quotationCreate, quotationQuery, quotationStatusUpdate, quotationUpdate,
} from '../src/quotations.js';

const branchId = '123e4567-e89b-12d3-a456-426614174010';
const warehouseId = '123e4567-e89b-12d3-a456-426614174011';
const customerId = '123e4567-e89b-12d3-a456-426614174012';
const productId = '123e4567-e89b-12d3-a456-426614174013';
const otherProductId = '123e4567-e89b-12d3-a456-426614174014';

const valid = {
  branchId, warehouseId, customerId, validUntil: '2026-12-31',
  items: [{ productId, quantity: '2', unitPrice: '500.00' }],
};

test('quotation pricing rounds line totals and tax half up in minor units', () => {
  // 2 x 500.00 + 1.5 x 333.33 (= 499.995 -> 500.00) = 1500.00 subtotal;
  // discount 100.00, tax 17% of 1400.00 = 238.00.
  const totals = priceQuotation([
    { quantityMilli: 2000n, unitPriceMinor: 50000n },
    { quantityMilli: 1500n, unitPriceMinor: 33333n },
  ], 10000n, 1700);
  assert.deepEqual(totals, {
    subtotalMinor: 150000n, discountMinor: 10000n, taxMinor: 23800n, totalMinor: 163800n,
  });
  // Tax half-up: 10.05 at 15% = 1.5075 -> 1.51. No tax rate, no tax.
  assert.equal(priceQuotation([{ quantityMilli: 1000n, unitPriceMinor: 1005n }], 0n, 1500).taxMinor, 151n);
  assert.equal(priceQuotation([{ quantityMilli: 1000n, unitPriceMinor: 1005n }], 0n, 0).totalMinor, 1005n);
});

test('expiry is derived for open statuses only, valid through the date', () => {
  assert.equal(effectiveStatus('draft', '2026-12-31', '2026-12-31'), 'draft');
  assert.equal(effectiveStatus('sent', '2026-12-30', '2026-12-31'), 'expired');
  assert.equal(effectiveStatus('accepted', '2026-12-30', '2026-12-31'), 'expired');
  assert.equal(effectiveStatus('converted', '2026-12-30', '2026-12-31'), 'converted');
  assert.equal(effectiveStatus('cancelled', '2026-12-30', '2026-12-31'), 'cancelled');
});

test('status transitions follow draft -> sent -> accepted, cancel from open', () => {
  const today = '2026-12-13';
  const until = '2026-12-31';
  assert.equal(canTransition('draft', 'sent', until, today), true);
  assert.equal(canTransition('draft', 'accepted', until, today), true);
  assert.equal(canTransition('sent', 'accepted', until, today), true);
  assert.equal(canTransition('accepted', 'cancelled', until, today), true);
  assert.equal(canTransition('sent', 'draft', until, today), false);
  assert.equal(canTransition('accepted', 'sent', until, today), false);
  assert.equal(canTransition('converted', 'cancelled', until, today), false);
  assert.equal(canTransition('cancelled', 'sent', until, today), false);
  // Expired quotations can only be cancelled until their date is extended.
  assert.equal(canTransition('sent', 'accepted', '2026-12-12', today), false);
  assert.equal(canTransition('draft', 'sent', '2026-12-12', today), false);
  assert.equal(canTransition('accepted', 'cancelled', '2026-12-12', today), true);
});

test('quotation contracts accept a priced offer and reject malformed input', () => {
  assert.equal(quotationCreate.safeParse(valid).success, true);
  assert.equal(quotationCreate.safeParse({ ...valid, discount: '50.00', notes: 'Bulk order' }).success, true);
  assert.equal(quotationUpdate.safeParse({
    customerId, validUntil: '2027-01-15', items: valid.items,
  }).success, true);
  assert.equal(quotationStatusUpdate.safeParse({ status: 'accepted' }).success, true);
  // Conversion and expiry are never user-set statuses.
  assert.equal(quotationStatusUpdate.safeParse({ status: 'converted' }).success, false);
  assert.equal(quotationStatusUpdate.safeParse({ status: 'expired' }).success, false);
  assert.equal(quotationStatusUpdate.safeParse({ status: 'draft' }).success, false);

  assert.equal(quotationCreate.safeParse({ ...valid, items: [] }).success, false);
  assert.equal(quotationCreate.safeParse({
    ...valid, items: [...valid.items, { productId, quantity: '1', unitPrice: '1.00' }],
  }).success, false);
  assert.equal(quotationCreate.safeParse({
    ...valid, items: [{ productId, quantity: '0', unitPrice: '500.00' }],
  }).success, false);
  assert.equal(quotationCreate.safeParse({
    ...valid, items: [{ productId, quantity: '1', unitPrice: '500.001' }],
  }).success, false);
  assert.equal(quotationCreate.safeParse({ ...valid, validUntil: '31-12-2026' }).success, false);
  assert.equal(quotationCreate.safeParse({ ...valid, customerId: undefined }).success, false);
  assert.equal(quotationCreate.safeParse({ ...valid, extra: true }).success, false);
  assert.equal(quotationCreate.safeParse({
    ...valid,
    items: Array.from({ length: 101 }, (_, index) => ({
      productId: `123e4567-e89b-12d3-a456-${String(index).padStart(12, '0')}`,
      quantity: '1', unitPrice: '1.00',
    })),
  }).success, false);
});

test('quotation list query filters by branch, customer, and effective status', () => {
  const parsed = quotationQuery.parse({ status: 'expired', branchId });
  assert.equal(parsed.status, 'expired');
  assert.equal(parsed.page, 1);
  assert.equal(quotationQuery.safeParse({ status: 'open' }).success, false);
  assert.equal(quotationQuery.safeParse({ customerId: otherProductId }).success, true);
});

test('sale contract carries quotationId only for connected, non-table sales', () => {
  const sale = {
    clientId: branchId, branchId, warehouseId, customerId,
    items: [{ productId, quantity: '2', unitPrice: '500.00' }],
    payment: { method: 'cash', amount: '1000.00' },
  };
  assert.equal(saleCreate.safeParse({ ...sale, quotationId: otherProductId }).success, true);
  assert.equal(saleCreate.safeParse({
    ...sale, quotationId: otherProductId,
    restaurantOrder: { id: otherProductId, version: 1 },
  }).success, false);
  assert.equal(saleCreate.safeParse({
    ...sale, quotationId: otherProductId,
    offline: {
      leaseId: otherProductId, signedAt: '2026-12-13T10:00:00.000Z',
      signature: `${'A'.repeat(86)}==`,
    },
  }).success, false);
});
