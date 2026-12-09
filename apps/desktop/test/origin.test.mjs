import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { developmentUrl, isTrustedNavigation, resolveAsset } from '../src/origin.ts';

test('resolves the packaged shell and its bundled assets', () => {
  const root = resolve('web');
  assert.equal(resolveAsset(root, 'pos-pro://app/'), resolve(root, 'index.html'));
  assert.equal(resolveAsset(root, 'pos-pro://app/assets/index-123.js'), resolve(root, 'assets', 'index-123.js'));
  assert.equal(resolveAsset(root, 'pos-pro://app/sw.js'), resolve(root, 'sw.js'));
  for (const invalid of ['https://app/sw.js', 'pos-pro://app.evil/sw.js', 'pos-pro://guest@app/sw.js',
    'pos-pro://app:777/sw.js', 'pos-pro://app/assets/..%2f..%2fsecret', 'pos-pro://app/.env']) {
    assert.equal(resolveAsset(root, invalid), undefined);
  }
});

test('matches the exact packaged or development origin for navigation and printing', () => {
  assert.equal(isTrustedNavigation('pos-pro://app/?recovery=1'), true);
  assert.equal(isTrustedNavigation('pos-pro://app.evil/'), false);
  assert.throws(() => developmentUrl('https://example.com'), /loopback/);
  const dev = developmentUrl('http://localhost:5173');
  assert.equal(isTrustedNavigation('http://localhost:5173/?recovery=1', dev), true);
  assert.equal(isTrustedNavigation('http://localhost:5174/', dev), false);
  assert.equal(isTrustedNavigation('pos-pro://app/', dev), false);
});
