import assert from 'node:assert/strict';
import { test } from 'node:test';
import { windowsConfig } from '../scripts/windows-config.mjs';

const env = {
  POS_WINDOWS_UPDATE_URL: 'https://updates.example.test/windows/',
  POS_WINDOWS_PUBLISHER: 'CN=Example, O=Example, C=PK',
  VITE_API_URL: 'https://api.example.test',
  VITE_SUPABASE_URL: 'https://auth.example.test',
  VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_example',
};

test('only explicit signed builds have a publisher or update feed', () => {
  const preview = windowsConfig([], env);
  const signed = windowsConfig(['--signed'], env);
  assert.equal(preview.release, null);
  assert.equal(preview.config.publish, null);
  assert.equal(preview.config.forceCodeSigning, false);
  assert.equal(preview.config.win.signExecutable, false);
  assert.notEqual(preview.config.appId, signed.config.appId);
  assert.equal(signed.config.forceCodeSigning, true);
  assert.equal(signed.config.win.signtoolOptions.publisherName, signed.release.publisher);
  assert.equal(signed.config.publish.url, signed.release.url);
  assert.equal(signed.config.nsis.deleteAppDataOnUninstall, false);
});

test('signed builds require a secure feed, publisher and public renderer settings', () => {
  for (const url of ['http://updates.example.test', 'https://a:b@example.test', 'https://example.test/?credential=1']) {
    assert.throws(() => windowsConfig(['--signed'], { ...env, POS_WINDOWS_UPDATE_URL: url }), /POS_WINDOWS_UPDATE_URL/);
  }
  assert.throws(() => windowsConfig(['--signed'], { ...env, POS_WINDOWS_PUBLISHER: '' }), /POS_WINDOWS_PUBLISHER/);
  assert.throws(() => windowsConfig(['--signed'], { ...env, VITE_API_URL: 'http://localhost:3000' }), /VITE_API_URL/);
  assert.throws(() => windowsConfig(['--signed'], { ...env, VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_secret_example' }), /publishable key/);
  assert.throws(() => windowsConfig([], { ...env, VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_secret_example' }), /publishable key/);
  assert.throws(() => windowsConfig(['--unknown'], env), /Usage/);
});
