import assert from 'node:assert/strict';
import test from 'node:test';
import { branchCreate, branchUpdate } from '../src/branches.js';

test('branch creation requires a name and code and defaults the warehouse', () => {
  const created = branchCreate.parse({ name: 'City Branch', code: 'CITY', address: null, phone: null });
  assert.equal(created.warehouseName, 'Main Warehouse');
  assert.equal(branchCreate.safeParse({ name: 'City Branch', code: 'city branch', address: null, phone: null }).success, false);
  assert.equal(branchCreate.safeParse({ name: ' ', code: 'CITY', address: null, phone: null }).success, false);
});

test('branch updates validate code and clear contact fields', () => {
  const updated = branchUpdate.parse({ name: 'Main', code: 'MAIN', address: ' ', phone: '0300-1' });
  assert.equal(updated.address, null);
  assert.equal(branchUpdate.safeParse({ name: 'Main', code: 'MAIN', address: null, phone: null, status: 'inactive' }).success, false);
});
