import assert from 'node:assert/strict';
import test from 'node:test';
import { businessProfileUpdate } from '../src/business-profile.js';

test('business profile updates require a version and valid identity fields', () => {
  const valid = {
    name: 'Talal Traders', country: 'PK', timeZone: 'Asia/Karachi',
    address: 'Main Bazaar, Faisalabad', phone: '0300-1234567', email: 'shop@example.com',
    taxNumber: '35202-1234567-8', invoicePrefix: 'TT', version: 0,
  };
  assert.deepEqual(businessProfileUpdate.parse(valid), valid);
  assert.equal(businessProfileUpdate.safeParse({ ...valid, version: undefined }).success, false);
  assert.equal(businessProfileUpdate.safeParse({ ...valid, country: 'Pakistan' }).success, false);
  assert.equal(businessProfileUpdate.safeParse({ ...valid, timeZone: 'Karachi' }).success, false);
  assert.equal(businessProfileUpdate.safeParse({ ...valid, invoicePrefix: 'tt' }).success, false);
  assert.equal(businessProfileUpdate.safeParse({ ...valid, email: 'not-an-email' }).success, false);
  assert.equal(businessProfileUpdate.safeParse({ ...valid, currency: 'USD' }).success, false);
});

test('business profile optional fields clear to null', () => {
  const cleared = businessProfileUpdate.parse({
    name: 'Talal Traders', country: 'PK', timeZone: 'Asia/Karachi',
    address: '  ', phone: null, email: null, taxNumber: '', invoicePrefix: 'INV', version: 3,
  });
  assert.equal(cleared.address, null);
  assert.equal(cleared.taxNumber, null);
});
