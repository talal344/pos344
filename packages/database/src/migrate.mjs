import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { rootCertificates } from 'node:tls';
import { Client } from 'pg';

const rawConnectionString = process.env.DATABASE_MIGRATION_URL;
if (!rawConnectionString) throw new Error('DATABASE_MIGRATION_URL is required.');
// Hosted Supabase signs database certificates with its own root CA. When the
// operator supplies it via DATABASE_CA_CERT, verify properly; strip ssl*
// URL parameters so node-postgres does not replace this configuration.
const connection = new URL(rawConnectionString);
let ssl;
if (process.env.DATABASE_CA_CERT) {
  for (const name of [...connection.searchParams.keys()]) {
    if (name.startsWith('ssl')) connection.searchParams.delete(name);
  }
  // Accept the PEM as-is, with escaped "\n" newlines, or base64-encoded,
  // matching normalizeCaCert in index.ts.
  let caCert = process.env.DATABASE_CA_CERT.trim();
  if (caCert.startsWith('-----BEGIN')) caCert = caCert.replaceAll('\\n', '\n');
  else {
    const decoded = Buffer.from(caCert, 'base64').toString('utf8').trim();
    if (decoded.startsWith('-----BEGIN')) caCert = decoded;
  }
  ssl = { ca: [...rootCertificates, caCert], rejectUnauthorized: true };
}
const directory = new URL('../migrations/', import.meta.url);
const migrations = (await readdir(directory)).filter((name) => /^\d{4}_.+\.sql$/u.test(name)).sort();
const client = new Client({
  connectionString: connection.toString(),
  application_name: 'pos-pro-migrator',
  connectionTimeoutMillis: 60000,
  ...(ssl ? { ssl } : {}),
});

await client.connect();
try {
  await client.query("SELECT pg_advisory_lock(hashtext('pos-pro:migrate'))");
  await client.query(`
    CREATE SCHEMA IF NOT EXISTS pos_metadata;
    REVOKE ALL ON SCHEMA pos_metadata FROM PUBLIC;
    CREATE TABLE IF NOT EXISTS pos_metadata.schema_migrations (
      name text PRIMARY KEY,
      sha256 text NOT NULL,
      applied_at timestamptz NOT NULL DEFAULT now()
    );`);
  const applied = await client.query('SELECT name, sha256 FROM pos_metadata.schema_migrations');
  const checksums = new Map(applied.rows.map(({ name, sha256 }) => [name, sha256]));
  for (const name of checksums.keys()) {
    if (!migrations.includes(name)) throw new Error(`Applied migration ${name} is missing from this checkout.`);
  }
  for (const name of migrations) {
    const sql = await readFile(new URL(name, directory), 'utf8');
    const checksum = createHash('sha256').update(sql).digest('hex');
    if (checksums.has(name)) {
      if (checksums.get(name) !== checksum) throw new Error(`Applied migration ${name} has been modified.`);
      continue;
    }
    await client.query('BEGIN');
    try {
      await client.query(sql);
      await client.query('INSERT INTO pos_metadata.schema_migrations (name, sha256) VALUES ($1, $2)', [name, checksum]);
      await client.query('COMMIT');
      console.log(`Applied ${name}`);
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    }
  }
  console.log('PostgreSQL migrations are current.');
} finally {
  await client.end();
}
