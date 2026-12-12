import assert from 'node:assert/strict';
import test from 'node:test';
import { paymentMethodsUpdate } from '../src/payment-methods.js';

test('payment method updates toggle card, bank transfer and on-account only', () => {
  const valid = { card: false, bankTransfer: true, onAccount: false };
  assert.deepEqual(paymentMethodsUpdate.parse(valid), valid);
  assert.equal(paymentMethodsUpdate.safeParse({ ...valid, cash: false }).success, false);
  assert.equal(paymentMethodsUpdate.safeParse({ card: true, bankTransfer: true }).success, false);
  assert.equal(paymentMethodsUpdate.safeParse({ ...valid, card: 'yes' }).success, false);
});
