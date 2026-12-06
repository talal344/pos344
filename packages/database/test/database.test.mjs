import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { Client } from 'pg';
import { Database } from '../src/index.ts';

const integration = process.env.POS_DATABASE_INTEGRATION === '1';
const { DATABASE_MIGRATION_URL, DATABASE_URL } = process.env;
const localHosts = new Set(['localhost', '127.0.0.1', '[::1]']);

async function rejectInSavepoint(client, operation, sqlState) {
  await client.query('SAVEPOINT expected_error');
  try {
    await assert.rejects(operation, { code: sqlState });
  } finally {
    await client.query('ROLLBACK TO SAVEPOINT expected_error');
    await client.query('RELEASE SAVEPOINT expected_error');
  }
}

test('runtime connection rejects the migrator role', () => {
  assert.throws(() => new Database('postgresql://postgres@127.0.0.1/postgres'), /pos_runtime/u);
});

test('PostgreSQL enforces identity, tenant, role and ledger boundaries', { skip: !integration }, async (suite) => {
  assert.ok(DATABASE_MIGRATION_URL && DATABASE_URL, 'Set both PostgreSQL URLs to a migrated local database');
  assert.ok([DATABASE_URL, DATABASE_MIGRATION_URL].every((url) => localHosts.has(new URL(url).hostname)), 'Integration runs only against a local database');
  const client = new Client({ connectionString: DATABASE_MIGRATION_URL });
  const runtime = new Client({ connectionString: DATABASE_URL });
  const database = new Database(DATABASE_URL);
  await client.connect();
  await runtime.connect();
  try {
    const privileges = (await runtime.query(`SELECT rolbypassrls, rolsuper, rolcreaterole, rolcreatedb
      FROM pg_roles WHERE rolname = current_user`)).rows[0];
    assert.deepEqual(privileges, { rolbypassrls: false, rolsuper: false, rolcreaterole: false, rolcreatedb: false });
    assert.equal((await runtime.query('SELECT id FROM pos.products')).rowCount, 0);
    assert.equal(await database.asBusiness(randomUUID(), randomUUID(), () => assert.fail('Missing membership called business work')), null);
    await database.health();

    await client.query('BEGIN');
    await client.query('SET LOCAL search_path = pg_catalog, pos, pg_temp');
    await client.query('SET LOCAL ROLE pos_runtime');
    const scope = (user, business = '') => client.query(
      "SELECT set_config('pos.user_id', $1, true), set_config('pos.business_id', $2, true)", [user, business]);
    const ownerA = randomUUID();
    const ownerB = randomUUID();
    const cashier = randomUUID();
    const business = async (user, label) => {
      await scope(user);
      await client.query('INSERT INTO users (id, email) VALUES ($1, $2)', [user, `${user}@pos-pro.test`]);
      return (await client.query("SELECT create_business($1, 'PK', 'PKR', 'Asia/Karachi', 'retail', 'Main', 'Stock') AS id", [label])).rows[0].id;
    };
    const businessA = await business(ownerA, 'Database test business A');
    const businessB = await business(ownerB, 'Database test business B');
    await scope(cashier);
    await client.query('INSERT INTO users (id, email) VALUES ($1, $2)', [cashier, `${cashier}@pos-pro.test`]);
    await client.query('RESET ROLE');
    const categoryB = (await client.query("INSERT INTO categories (business_id, name) VALUES ($1, 'Database test') RETURNING id", [businessB])).rows[0].id;
    await client.query(`INSERT INTO business_memberships (business_id, user_id, role_id)
      SELECT business_id, $2, id FROM roles WHERE business_id = $1 AND name = 'Cashier'`, [businessA, cashier]);
    await client.query(`INSERT INTO business_memberships (business_id, user_id, role_id)
      SELECT business_id, $2, id FROM roles WHERE business_id = $1 AND name = 'Auditor'`, [businessB, ownerA]);
    await client.query('SET LOCAL ROLE pos_runtime');
    const insertProduct = (tenant, actor, category = null) => client.query(`INSERT INTO products
      (business_id, name, sku, sale_price_minor, cost_price_minor, created_by, category_id)
      VALUES ($1, 'Database test product', 'TEST-SKU', 5000, 2500, $2, $3) RETURNING id`, [tenant, actor, category]);
    await scope(ownerB, businessB);
    const productB = (await insertProduct(businessB, ownerB, categoryB)).rows[0].id;
    await scope(ownerA, businessA);
    const productA = (await insertProduct(businessA, ownerA)).rows[0].id;

    await suite.test('lists authorized businesses, but hides cross-tenant records even for a multi-business user', async () => {
      await scope(ownerA);
      const accessible = (await client.query('SELECT id FROM businesses')).rows.map(({ id }) => id);
      assert.deepEqual(new Set(accessible), new Set([businessA, businessB]));
      assert.equal((await client.query('SELECT id FROM products')).rowCount, 0);
      await scope(ownerA, businessA);
      assert.deepEqual((await client.query('SELECT id FROM products')).rows, [{ id: productA }]);
      assert.equal((await client.query('SELECT id FROM products WHERE id = $1', [productB])).rowCount, 0);
      assert.equal((await client.query('SELECT id FROM users WHERE id = $1', [ownerB])).rowCount, 0);
      await scope(cashier, businessB);
      assert.equal((await client.query('SELECT id FROM products')).rowCount, 0);
    });

    await suite.test('rejects a cross-tenant write, a cross-tenant reference and cashier product edits', async () => {
      await scope(ownerA, businessA);
      await rejectInSavepoint(client, () => insertProduct(businessB, ownerA), '42501');
      const foreignCategory = () => client.query(`UPDATE products SET category_id = $1, version = version + 1 WHERE id = $2`, [categoryB, productA]);
      await rejectInSavepoint(client, foreignCategory, '23503');
      await scope(cashier, businessA);
      assert.equal((await client.query('SELECT id FROM products WHERE id = $1', [productA])).rowCount, 1);
      assert.equal((await client.query('UPDATE products SET name = $1 WHERE id = $2', ['Invalid editor', productA])).rowCount, 0);
    });

    await suite.test('catalog writes require the correct actor and business permissions', async () => {
      const insert = (business, actor) => client.query(
        "INSERT INTO categories (business_id, name, created_by) VALUES ($1, 'Test category', $2) RETURNING id, version",
        [business, actor],
      );
      await scope(ownerA, businessA);
      await rejectInSavepoint(client, () => insert(businessB, ownerA), '42501');
      await rejectInSavepoint(client, () => insert(businessA, ownerB), '42501');
      const { rows: [category] } = await insert(businessA, ownerA);
      assert.equal(category.version, 1);
      const changed = await client.query("UPDATE categories SET name = 'Renamed', version = version + 1 WHERE id = $1 RETURNING version", [category.id]);
      assert.equal(changed.rows[0].version, 2);
      await rejectInSavepoint(client, () => client.query('UPDATE categories SET business_id = $1 WHERE id = $2', [businessB, category.id]), '42501');
      await scope(cashier, businessA);
      assert.equal((await client.query('SELECT id FROM categories WHERE id = $1', [category.id])).rowCount, 1);
      assert.equal((await client.query("UPDATE categories SET name = 'Denied' WHERE id = $1", [category.id])).rowCount, 0);
      await rejectInSavepoint(client, () => insert(businessA, cashier), '42501');
    });

    await suite.test('a sale cannot commit without its matching payment, stock movement and journal', async () => {
      await scope(cashier, businessA);
      const location = (await client.query('SELECT id AS warehouse_id, branch_id FROM warehouses WHERE business_id = $1', [businessA])).rows[0];
      await rejectInSavepoint(client, async () => {
        await client.query(`INSERT INTO sales (business_id, branch_id, warehouse_id, cashier_id, client_id, payload_hash,
          sale_number, number, currency, total_minor) VALUES ($1, $2, $3, $4, $5, 'integration-test', 1, 'INV-00001', 'PKR', 5000)`,
        [businessA, location.branch_id, location.warehouse_id, cashier, randomUUID()]);
        await client.query('SET CONSTRAINTS ALL IMMEDIATE');
      }, '23514');
      assert.equal((await client.query('SELECT id FROM sales WHERE business_id = $1', [businessA])).rowCount, 0);
    });

    await suite.test('requires a balanced journal before accepting a stock posting', async () => {
      await scope(ownerA, businessA);
      await rejectInSavepoint(client, async () => {
        const inserted = await client.query(`WITH movement AS (
          INSERT INTO inventory_movements (business_id, warehouse_id, product_id, movement_type, quantity_delta, unit_cost_minor, value_delta_minor, created_by)
          SELECT $1, id, $2, 'receipt', 1, 2500, 2500, $3 FROM warehouses WHERE business_id = $1 RETURNING id
        ) INSERT INTO journal_entries (business_id, source_inventory_movement_id, description, created_by)
          SELECT $1, id, 'Integration test receipt', $3 FROM movement RETURNING id`, [businessA, productA, ownerA]);
        const entryId = inserted.rows[0].id;
        await client.query(`INSERT INTO journal_entry_lines (business_id, journal_entry_id, account_id, debit_minor)
          SELECT $1, $2, id, 2500 FROM chart_of_accounts WHERE business_id = $1 AND code = '1200'`, [businessA, entryId]);
        await client.query('SET CONSTRAINTS ALL IMMEDIATE');
      }, '23514');
      assert.equal((await client.query('SELECT id FROM journal_entries WHERE business_id = $1', [businessA])).rowCount, 0);
    });
  } finally {
    await client.query('ROLLBACK').catch(() => undefined);
    await client.end();
    await runtime.end();
    await database.close();
  }
});
