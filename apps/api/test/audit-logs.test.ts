import assert from 'node:assert/strict';
import test from 'node:test';
import { auditLogQuery } from '../src/audit-logs.js';

test('audit log filters validate dates, actor and filter text', () => {
  assert.equal(auditLogQuery.safeParse({ from: '2026-12-01', through: '2026-12-11' }).success, true);
  assert.equal(auditLogQuery.safeParse({
    from: '2026-12-01', through: '2026-12-11',
    actorId: '123e4567-e89b-12d3-a456-426614174000', action: 'update', entityType: 'business',
  }).success, true);
  assert.equal(auditLogQuery.safeParse({ from: '2026-12-11', through: '2026-12-01' }).success, false);
  assert.equal(auditLogQuery.safeParse({ from: '2025-01-01', through: '2026-12-11' }).success, false);
  assert.equal(auditLogQuery.safeParse({ from: '2026-12-01', through: '2026-12-11', actorId: 'owner' }).success, false);
  assert.equal(auditLogQuery.safeParse({ from: '2026-12-01', through: '2026-12-11', action: 'x'.repeat(81) }).success, false);
});
