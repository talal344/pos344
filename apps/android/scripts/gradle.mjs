import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';
import { authCallbackHost } from './auth-callback.mjs';

const windows = process.platform === 'win32';
const command = process.argv[2];
if (!['assembleDebug', 'bundleRelease', 'lintDebug'].includes(command)) throw new Error('Choose an Android build or lint task.');
const envFile = new URL('../../../.env', import.meta.url);
const envCallback = existsSync(envFile) ? parseEnv(readFileSync(envFile, 'utf8')).VITE_ANDROID_AUTH_CALLBACK_URL : undefined;
const callbackHost = authCallbackHost(process.env.VITE_ANDROID_AUTH_CALLBACK_URL ?? envCallback);
const result = spawnSync(windows ? 'gradlew.bat' : './gradlew', [command], {
  cwd: fileURLToPath(new URL('../android', import.meta.url)),
  shell: windows,
  stdio: 'inherit',
  env: { ...process.env, POS_ANDROID_AUTH_CALLBACK_HOST: callbackHost },
});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
