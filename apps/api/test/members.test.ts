import assert from 'node:assert/strict';
import test from 'node:test';
import { memberCreate, memberUpdate, roleCreate, roleUpdate } from '../src/members.js';

const roleId = '123e4567-e89b-12d3-a456-426614174000';

test('adding a member requires an email and a role', () => {
  assert.deepEqual(memberCreate.parse({ email: 'cashier@example.com', roleId }),
    { email: 'cashier@example.com', roleId });
  assert.equal(memberCreate.safeParse({ email: 'cashier', roleId }).success, false);
  assert.equal(memberCreate.safeParse({ email: 'cashier@example.com' }).success, false);
});

test('member updates need a role or status change', () => {
  assert.equal(memberUpdate.safeParse({ status: 'suspended' }).success, true);
  assert.equal(memberUpdate.safeParse({ roleId }).success, true);
  assert.equal(memberUpdate.safeParse({}).success, false);
  assert.equal(memberUpdate.safeParse({ status: 'deleted' }).success, false);
});

test('role permissions must be unique catalog-shaped keys', () => {
  assert.equal(roleCreate.safeParse({ name: 'Supervisor', permissions: ['sales.read', 'sales.write'] }).success, true);
  assert.equal(roleCreate.safeParse({ name: 'Supervisor', permissions: ['sales.read', 'sales.read'] }).success, false);
  assert.equal(roleCreate.safeParse({ name: 'Supervisor', permissions: ['everything'] }).success, false);
  assert.equal(roleUpdate.safeParse({ permissions: [] }).success, true);
  assert.equal(roleUpdate.safeParse({}).success, false);
});
