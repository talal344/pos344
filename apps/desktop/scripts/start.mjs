import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;

const directory = fileURLToPath(new URL('..', import.meta.url));
const argumentsToForward = process.argv.slice(2);
const args = argumentsToForward[0] === '--version' ? argumentsToForward : [directory, ...argumentsToForward];
const desktop = spawn(require('electron'), args, { env, stdio: 'inherit' });
desktop.once('error', (error) => {
  console.error(error.message);
  process.exitCode = 1;
});
desktop.once('exit', (code) => { process.exitCode = code ?? 1; });
