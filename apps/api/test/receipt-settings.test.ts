import assert from 'node:assert/strict';
import test from 'node:test';
import { receiptSettingsUpdate } from '../src/receipt-settings.js';

test('receipt settings accept header, footer, contact toggle and paper width', () => {
  const valid = {
    header: 'Wholesale and retail', footer: 'Thank you for shopping with us',
    showContact: true, paperWidth: 80, version: 0,
  };
  assert.deepEqual(receiptSettingsUpdate.parse(valid), valid);
  assert.equal(receiptSettingsUpdate.safeParse({ ...valid, paperWidth: 72 }).success, false);
  assert.equal(receiptSettingsUpdate.safeParse({ ...valid, showContact: 'yes' }).success, false);
  assert.equal(receiptSettingsUpdate.safeParse({ ...valid, header: 'x'.repeat(201) }).success, false);
  assert.equal(receiptSettingsUpdate.safeParse({ ...valid, logo: 'logo.png' }).success, false);
});

test('receipt header and footer clear to null', () => {
  const cleared = receiptSettingsUpdate.parse({
    header: ' ', footer: null, showContact: false, paperWidth: 58, version: 2,
  });
  assert.equal(cleared.header, null);
  assert.equal(cleared.footer, null);
});
