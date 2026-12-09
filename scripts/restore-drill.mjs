import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from 'pg';

function localDatabase(value, name) {
  if (!value) throw new Error(`Set ${name} for the isolated restore drill.`);
  const url = new URL(value);
  if (!['postgresql:', 'postgres:'].includes(url.protocol) || !['localhost', '127.0.0.1'].includes(url.hostname) ||
      !url.username || url.pathname.length < 2 || url.search || url.hash) {
    throw new Error(`${name} must be a direct loopback PostgreSQL URL without query parameters.`);
  }
  return url;
}

function connection(url) {
  return new Client({ connectionString: url.href, connectionTimeoutMillis: 5000, statement_timeout: 60_000 });
}

function tool(command, args, url) {
  const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('PG')));
  const executable = process.env.POS_PG_TOOL_DIR ? join(process.env.POS_PG_TOOL_DIR, command) : command;
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, { env: { ...cleanEnv,
      PGHOST: url.hostname, PGPORT: url.port || '5432', PGDATABASE: decodeURIComponent(url.pathname.slice(1)),
      PGUSER: decodeURIComponent(url.username), PGPASSWORD: decodeURIComponent(url.password), PGCONNECT_TIMEOUT: '5',
    }, stdio: ['ignore', 'ignore', 'inherit'], timeout: 180_000 });
    child.once('error', reject);
    child.once('close', (code) => code === 0 ? resolve() : reject(new Error(`${command} exited with status ${code}.`)));
  });
}

async function authSummary(client) {
  const { rows: [{ present }] } = await client.query("SELECT to_regclass('auth.users') IS NOT NULL AS present");
  if (!present) return null;
  const { rows: [{ ids }] } = await client.query('SELECT array_agg(id ORDER BY id) AS ids FROM auth.users');
  return ids ?? [];
}

async function applicationSummary(client) {
  const { rows: [{ result }] } = await client.query(`
    SELECT jsonb_build_object(
      'migrationChecksums', (SELECT jsonb_object_agg(name, sha256) FROM pos_metadata.schema_migrations),
      'businesses', (SELECT count(*) FROM pos.businesses),
      'products', (SELECT count(*) FROM pos.products),
      'sales', (SELECT count(*) FROM pos.sales),
      'receiptTotals', (SELECT coalesce(sum(total_minor), 0)::text FROM pos.sales),
      'returns', (SELECT count(*) FROM pos.sale_returns),
      'receiptEmailRequests', (SELECT count(*) FROM pos.receipt_emails),
      'acceptedReceiptEmails', (SELECT count(*) FROM pos.receipt_emails WHERE accepted_at IS NOT NULL),
      'kitchenTickets', (SELECT count(*) FROM pos.kitchen_tickets),
      'warrantyClaims', (SELECT count(*) FROM pos.warranty_claims),
      'supportCases', (SELECT count(*) FROM pos.support_cases),
      'supportEvents', (SELECT count(*) FROM pos.support_case_events),
      'staleReceiptCounters', (SELECT count(*) FROM (
        SELECT business_id, max(sale_number) AS last_receipt FROM pos.sales GROUP BY business_id
      ) s LEFT JOIN pos.sale_counters c USING (business_id)
      WHERE c.next_number IS NULL OR c.next_number <= s.last_receipt),
      'members', (SELECT array_agg(DISTINCT user_id ORDER BY user_id) FROM pos.business_memberships),
      'imbalancedJournals', (SELECT count(*) FROM (
        SELECT e.id FROM pos.journal_entries e LEFT JOIN pos.journal_entry_lines l
          ON (e.business_id,e.id) = (l.business_id,l.journal_entry_id) GROUP BY e.id
        HAVING count(l.id) < 2 OR sum(l.debit_minor) <> sum(l.credit_minor)
      ) issues),
      'mismatchedSales', (SELECT count(*) FROM pos.sales s
        WHERE s.total_minor IS DISTINCT FROM (SELECT sum(p.amount_minor) FROM pos.sale_payments p
          WHERE (p.business_id,p.sale_id) = (s.business_id,s.id))),
      'stockDifferences', (SELECT count(*) FROM (
        SELECT business_id, warehouse_id, product_id, sum(quantity_delta) AS qty, sum(value_delta_minor) AS value
        FROM pos.inventory_movements GROUP BY business_id, warehouse_id, product_id
      ) m FULL JOIN pos.inventory_balances b USING (business_id,warehouse_id,product_id)
      WHERE coalesce(m.qty,0) <> coalesce(b.quantity,0) OR coalesce(m.value,0) <> coalesce(b.value_minor,0))
    ) AS result
  `);
  return result;
}

async function verifyRuntime(runtime, database, restored) {
  const { rows: [scope] } = await restored.query(`
    SELECT m.user_id, m.business_id FROM pos.business_memberships m
    WHERE m.status = 'active' AND EXISTS (SELECT FROM pos.sales s WHERE s.business_id = m.business_id)
    ORDER BY m.business_id, m.user_id LIMIT 1
  `);
  assert.ok(scope, 'Use a seeded business with sales to exercise restored tenant access.');
  const url = new URL(runtime);
  url.pathname = `/${database}`;
  const client = connection(url);
  await client.connect();
  try {
    const { rows: [role] } = await client.query(`
      SELECT current_user AS name, rolbypassrls OR rolsuper OR rolcreatedb OR rolcreaterole AS privileged,
        pg_has_role(c.relowner, 'MEMBER') AS owns_sales
      FROM pg_roles JOIN pg_class c ON c.oid = 'pos.sales'::regclass WHERE rolname = current_user
    `);
    assert.deepEqual(role, { name: 'pos_runtime', privileged: false, owns_sales: false });
    assert.equal((await client.query('SELECT id FROM pos.sales LIMIT 1')).rowCount, 0);
    await client.query('BEGIN READ ONLY');
    await client.query("SELECT set_config('pos.user_id',$1,true), set_config('pos.business_id',$2,true)", [scope.user_id, scope.business_id]);
    assert.equal((await client.query('SELECT id FROM pos.sales WHERE business_id = $1 LIMIT 1', [scope.business_id])).rowCount, 1);
    assert.equal((await client.query('SELECT id FROM pos.sales WHERE business_id <> $1 LIMIT 1', [scope.business_id])).rowCount, 0);
    await client.query('COMMIT');
  } finally {
    await client.end();
  }
}

async function drill(url, directory, name, summarize, verify) {
  const source = connection(url);
  const control = connection(url);
  const database = `pos_restore_${randomBytes(10).toString('hex')}`;
  const path = join(directory, `${name}.dump`);
  const restoreUrl = new URL(url);
  restoreUrl.pathname = `/${database}`;
  let created = false;
  try {
    await source.connect();
    await source.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const { rows: [{ snapshot }] } = await source.query('SELECT pg_export_snapshot() AS snapshot');
    const expected = await summarize(source);
    await tool('pg_dump', ['--format=custom', '--compress=0', '--no-password', `--snapshot=${snapshot}`, `--file=${path}`], url);
    await source.query('COMMIT');
    await control.connect();
    await control.query(`CREATE DATABASE "${database}" TEMPLATE template0`);
    created = true;
    await tool('pg_restore', ['--no-password', '--exit-on-error', '--single-transaction', '--dbname', database, path], restoreUrl);
    const restored = connection(restoreUrl);
    await restored.connect();
    try {
      const actual = await summarize(restored);
      assert.ok(JSON.stringify(actual) === JSON.stringify(expected), `Restored ${name} counts or integrity checks differ from the backup snapshot.`);
      await verify?.(actual, database, restored);
      console.log(`Restored ${name} and verified snapshot checks (${(await stat(path)).size} bytes).`);
      return actual;
    } finally {
      await restored.end();
    }
  } finally {
    try {
      if (created) await control.query(`DROP DATABASE "${database}"`);
    } finally {
      await Promise.all([source.end(), control.end()]);
    }
  }
}

const source = localDatabase(process.env.DATABASE_MIGRATION_URL, 'DATABASE_MIGRATION_URL');
const runtime = localDatabase(process.env.DATABASE_URL, 'DATABASE_URL');
if (source.host !== runtime.host || source.pathname !== runtime.pathname || runtime.username !== 'pos_runtime') {
  throw new Error('Provide matching local migration and pos_runtime connections.');
}
const separateAuth = process.env.POS_RESTORE_AUTH_DATABASE_URL &&
  localDatabase(process.env.POS_RESTORE_AUTH_DATABASE_URL, 'POS_RESTORE_AUTH_DATABASE_URL');
const directory = await mkdtemp(join(tmpdir(), 'pos-pro-restore-'));
const start = Date.now();
try {
  const app = await drill(source, directory, 'application', async (client) =>
    ({ data: await applicationSummary(client), auth: await authSummary(client) }), async ({ data }, database, restored) => {
    assert.ok(data.businesses > 0 && data.sales > 0, 'The application backup needs seeded business data.');
    assert.equal(data.imbalancedJournals, 0);
    assert.equal(data.mismatchedSales, 0);
    assert.equal(data.stockDifferences, 0);
    assert.equal(data.staleReceiptCounters, 0);
    await verifyRuntime(runtime, database, restored);
    console.log(`Verified tenant isolation for ${data.businesses} businesses and reconciled ${data.sales} receipts.`);
  });
  const auth = separateAuth ? await drill(separateAuth, directory, 'auth', authSummary) : app.auth;
  assert.ok(auth?.length, 'Include the local Auth database in the restore drill.');
  const restoredIds = new Set(auth);
  assert.ok(app.data.members?.every((id) => restoredIds.has(id)), 'A restored membership has no matching Auth identity.');
  console.log(`Matched restored memberships to Auth identities. Restore drill completed in ${Date.now() - start} ms.`);
} finally {
  await rm(directory, { recursive: true, force: true });
}
