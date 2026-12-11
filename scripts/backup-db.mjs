import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Logical backup for hosted databases without provider backups (for example
// the Supabase free plan). Uses pg_dump against DATABASE_MIGRATION_URL; run
// it through the session pooler or a direct connection, not transaction mode.
// The archive lands in backups/ (git-ignored). Copy it somewhere offsite and
// encrypted; this script only creates the snapshot.
const rawConnectionString = process.env.DATABASE_MIGRATION_URL;
if (!rawConnectionString) throw new Error('DATABASE_MIGRATION_URL is required.');

const connection = new URL(rawConnectionString);
for (const name of [...connection.searchParams.keys()]) {
  if (name.startsWith('ssl')) connection.searchParams.delete(name);
}

const env = { ...process.env };
let tempDirectory;
if (process.env.DATABASE_CA_CERT) {
  tempDirectory = await mkdtemp(join(tmpdir(), 'pos-pro-backup-'));
  const caPath = join(tempDirectory, 'ca.pem');
  await writeFile(caPath, process.env.DATABASE_CA_CERT, { mode: 0o600 });
  env.PGSSLMODE = 'verify-full';
  env.PGSSLROOTCERT = caPath;
}

const stamp = new Date().toISOString().replaceAll(':', '-').replace(/\..+$/u, '');
const outputDirectory = new URL('../backups/', import.meta.url);
await mkdir(outputDirectory, { recursive: true });
const outputPath = new URL(`pos-pro-${stamp}.dump`, outputDirectory).pathname;

try {
  const code = await new Promise((resolve, reject) => {
    const child = spawn(
      process.env.POS_PG_TOOL_DIR ? join(process.env.POS_PG_TOOL_DIR, 'pg_dump') : 'pg_dump',
      ['--format=custom', '--no-owner', '--no-privileges', `--file=${outputPath}`, connection.toString()],
      { env, stdio: 'inherit' },
    );
    child.on('error', reject);
    child.on('close', resolve);
  });
  if (code !== 0) throw new Error(`pg_dump exited with code ${code}.`);
  console.log(`Backup written to ${outputPath}`);
  console.log('Copy it offsite (encrypted) and test a restore before relying on it.');
} finally {
  if (tempDirectory) await rm(tempDirectory, { recursive: true, force: true });
}
