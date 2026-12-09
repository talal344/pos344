import { spawnSync } from 'node:child_process';
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Arch, build, Platform } from 'electron-builder';
import { build as bundle } from 'esbuild';
import { windowsConfig } from './windows-config.mjs';

const { config, release, productName } = windowsConfig(process.argv.slice(2), process.env);
const desktop = fileURLToPath(new URL('..', import.meta.url));
const root = fileURLToPath(new URL('../../..', import.meta.url));
const mode = release ? 'release' : 'preview';
const staging = join(desktop, 'dist', 'windows-app', mode);
const output = join(desktop, 'dist', 'windows', mode);
const metadata = JSON.parse(await readFile(join(desktop, 'package.json'), 'utf8'));
const compile = spawnSync(process.execPath, [
  process.env.npm_execpath, 'exec', 'turbo', 'run', 'build', '--filter=@pos-pro/desktop', '--force',
], { cwd: root, env: { ...process.env, POS_DESKTOP_VERSION: metadata.version }, stdio: 'inherit' });
if (compile.error) throw compile.error;
if (compile.status !== 0) process.exit(compile.status || 1);

await rm(staging, { recursive: true, force: true });
await rm(output, { recursive: true, force: true });
await mkdir(join(staging, 'dist'), { recursive: true });
await cp(join(desktop, 'dist', 'web'), join(staging, 'dist', 'web'), { recursive: true });
await cp(join(desktop, 'dist', 'preload.cjs'), join(staging, 'dist', 'preload.cjs'));
await writeFile(join(staging, 'package.json'), JSON.stringify({
  name: release ? 'pos-pro' : 'pos-pro-preview',
  productName,
  version: metadata.version,
  description: 'POS Pro business workspace',
  main: 'dist/main.cjs',
}));
if (release) {
  await writeFile(join(staging, 'dist', 'windows-update.json'), JSON.stringify(release));
}
await bundle({
  entryPoints: [join(desktop, 'dist', 'main.js')],
  outfile: join(staging, 'dist', 'main.cjs'),
  bundle: true,
  external: ['electron'],
  format: 'cjs',
  platform: 'node',
  target: 'node24',
  legalComments: 'linked',
});

const artifacts = await build({
  projectDir: staging,
  targets: Platform.WINDOWS.createTarget(['nsis'], Arch.x64),
  publish: 'never',
  config: {
    ...config,
    directories: { output },
    electronVersion: metadata.devDependencies.electron,
    files: ['package.json', 'dist/**/*'],
  },
});
console.log(artifacts.join('\n'));
