import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { Client } from 'pg';
import { Database, normalizeCaCert } from '../src/index.ts';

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
  assert.throws(() => new Database('postgresql://postgres.abcdefghijklmnopqrst@aws-0-eu-west-1.pooler.supabase.com:6543/postgres'), /pos_runtime/u);
});

test('runtime connection accepts the Supabase pooler username form', async () => {
  const database = new Database(
    'postgresql://pos_runtime.abcdefghijklmnopqrst:secret@aws-0-eu-west-1.pooler.supabase.com:6543/postgres',
    { poolMax: 2 },
  );
  await database.close();
});

test('CA certificate normalization accepts PEM, escaped newlines and base64', () => {
  const pem = '-----BEGIN CERTIFICATE-----\nabc123\n-----END CERTIFICATE-----';
  assert.equal(normalizeCaCert(pem), pem);
  assert.equal(normalizeCaCert(pem.replaceAll('\n', '\\n')), pem);
  assert.equal(normalizeCaCert(Buffer.from(pem).toString('base64')), pem);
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
    const business = async (user, label, industry = 'retail') => {
      await scope(user);
      await client.query('INSERT INTO users (id, email) VALUES ($1, $2)', [user, `${user}@pos-pro.test`]);
      return (await client.query("SELECT create_business($1, 'PK', 'PKR', 'Asia/Karachi', $2, 'Main', 'Stock') AS id", [label, industry])).rows[0].id;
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

    await suite.test('protects bank statement history and lets only accounting writers reopen it', async () => {
      await scope(ownerA, businessA);
      const day = "(now() AT TIME ZONE 'Asia/Karachi')::date";
      const command = randomUUID();
      const close = (tenant) => client.query(`SELECT close_bank_reconciliation($1,$2,0,${day},-5,${day},-5,'{}') AS id`,
        [tenant, command]);
      const { rows: [statement] } = await close(businessA);
      assert.deepEqual((await close(businessA)).rows, [statement]);
      await rejectInSavepoint(client, () => client.query('DELETE FROM bank_reconciliations WHERE id = $1', [statement.id]), '42501');
      await rejectInSavepoint(client, () => client.query('UPDATE bank_reconciliation_state SET current_id = NULL'), '42501');
      await rejectInSavepoint(client, () => client.query('INSERT INTO bank_reconciliation_reopens (business_id) VALUES ($1)', [businessA]), '42501');
      await scope(cashier, businessA);
      assert.equal((await client.query('SELECT id FROM bank_reconciliations')).rowCount, 0);
      await rejectInSavepoint(client, () => client.query(`SELECT * FROM list_bank_movements($1,${day},${day},10,0)`, [businessA]), '42501');
      await rejectInSavepoint(client, () => close(businessA), '42501');
      await rejectInSavepoint(client, () => client.query("SELECT reopen_bank_reconciliation($1,$2,$3,'Denied')",
        [businessA, statement.id, randomUUID()]), '42501');
      await scope(ownerA, businessB);
      assert.equal((await client.query('SELECT id FROM bank_reconciliations')).rowCount, 0);
      await rejectInSavepoint(client, () => close(businessB), '42501');
      await scope(ownerA, businessA);
      const reopen = [businessA, statement.id, randomUUID()];
      await client.query("SELECT reopen_bank_reconciliation($1,$2,$3,'Wrong ending balance')", reopen);
      assert.equal((await client.query('SELECT id FROM bank_reconciliations')).rowCount, 1);
      const { rows: [state] } = await client.query('SELECT revision, current_id FROM bank_reconciliation_state WHERE business_id = $1', [businessA]);
      assert.deepEqual(state, { revision: '2', current_id: null });
    });

    await suite.test('derives compatible industry modules under tenant scope through versioned settings', async () => {
      await client.query('SAVEPOINT industry_settings');
      try {
        const settings = (tenant, preset, modules, version) => client.query(
          'SELECT set_business_industry_configuration($1,$2,$3,$4) AS version', [tenant, preset, modules, version]);
        await scope(ownerA, businessA);
        await rejectInSavepoint(client, () => client.query("UPDATE businesses SET industry_modules = ARRAY['electronics'] WHERE id = $1", [businessA]), '42501');
        assert.equal((await settings(businessA, 'cafe', ['clothing'], 0)).rows[0]?.version, 1);
        assert.deepEqual((await client.query(`SELECT business_enabled_modules($1) AS modules,
          is_restaurant_business($1) AS restaurant, is_apparel_business($1) AS clothing`, [businessA])).rows,
        [{ modules: ['clothing', 'restaurant'], restaurant: true, clothing: true }]);
        await rejectInSavepoint(client, () => settings(businessA, 'supermarket', [], 0), 'P0501');
        await rejectInSavepoint(client, () => settings(businessB, 'cafe', [], 0), '42501');
        await scope(cashier, businessA);
        await rejectInSavepoint(client, () => settings(businessA, 'supermarket', [], 1), '42501');
      } finally {
        await client.query('ROLLBACK TO SAVEPOINT industry_settings');
        await client.query('RELEASE SAVEPOINT industry_settings');
        await scope(ownerA, businessA);
      }
    });

    await suite.test('protects production writes and preserves module access while a plan is open', async () => {
      await client.query('SAVEPOINT production_permissions');
      try {
        await scope(ownerA, businessA);
        const configure = (preset, version) => client.query(
          "SELECT set_business_industry_configuration($1,$2,'{}',$3)", [businessA, preset, version]);
        await configure('cafe', 0);
        const { rows: [warehouse] } = await client.query('SELECT id FROM warehouses WHERE business_id = $1', [businessA]);
        const { rows: [ingredient] } = await client.query(`INSERT INTO products (business_id, name, sku, sale_price_minor, created_by)
          VALUES ($1, 'Production ingredient', 'PRODUCTION-INGREDIENT', 100, $2) RETURNING id`, [businessA, ownerA]);
        await client.query("SELECT save_restaurant_recipe($1,$2,0,$3,'{1}')", [businessA, productA, [ingredient.id]]);
        const { rows: [order] } = await client.query(`SELECT plan_restaurant_production($1,$2,$3,1,2,current_date,$4) AS id`,
          [businessA, warehouse.id, productA, randomUUID()]);
        await client.query("SELECT save_restaurant_recipe($1,$2,1,'{}','{}')", [businessA, productA]);
        await rejectInSavepoint(client, () => configure('retail', 1), 'P0503');
        await rejectInSavepoint(client, () => client.query("UPDATE restaurant_production_orders SET status = 'canceled' WHERE id = $1", [order.id]), '42501');
        await rejectInSavepoint(client, () => client.query('SELECT post_recipe_stock($1,$2,$3,$4,2,2)',
          [businessA, warehouse.id, randomUUID(), productA]), '42501');
        await scope(ownerA, businessB);
        assert.equal((await client.query('SELECT id FROM restaurant_production_orders WHERE id = $1', [order.id])).rowCount, 0);
        await scope(cashier, businessA);
        await rejectInSavepoint(client, () => client.query('SELECT finish_restaurant_production($1,$2,NULL,true)', [businessA, order.id]), '42501');
        await scope(ownerA, businessA);
        await client.query('SELECT finish_restaurant_production($1,$2,NULL,true)', [businessA, order.id]);
        await configure('retail', 1);
        assert.equal((await client.query('SELECT status FROM restaurant_production_orders WHERE id = $1', [order.id])).rows[0]?.status, 'canceled');
      } finally {
        await client.query('ROLLBACK TO SAVEPOINT production_permissions');
        await client.query('RELEASE SAVEPOINT production_permissions');
        await scope(ownerA, businessA);
      }
    });

    await suite.test('protects manual postings from direct writes and from cashiers in the same business', async () => {
      await client.query('SAVEPOINT manual_posting');
      try {
        await scope(ownerA, businessA);
        const post = (lines) => client.query(`SELECT post_manual_journal($1,$2,(now() AT TIME ZONE 'Asia/Karachi')::date,
          'Manual test',$3,NULL) AS id`, [businessA, randomUUID(), JSON.stringify(lines)]);
        const balanced = [{ account: '1000', debit: 1, credit: 0 }, { account: '3000', debit: 0, credit: 1 }];
        await rejectInSavepoint(client, () => post([{ ...balanced[0], debit: 2 }, balanced[1]]), 'P0471');
        const { rows: [saved] } = await post(balanced);
        assert.equal((await client.query('SELECT id FROM journal_entry_lines WHERE journal_entry_id = $1', [saved.id])).rowCount, 2);
        const append = () => client.query(`INSERT INTO journal_entry_lines (business_id, journal_entry_id, account_id, debit_minor)
          SELECT business_id, $2, id, 1 FROM chart_of_accounts WHERE business_id = $1 AND code = '1000'`, [businessA, saved.id]);
        await rejectInSavepoint(client, append, '42501');
        await scope(cashier, businessA);
        assert.equal((await client.query('SELECT id FROM journal_entries WHERE id = $1', [saved.id])).rowCount, 0);
        assert.equal((await client.query('SELECT id FROM journal_entry_lines WHERE journal_entry_id = $1', [saved.id])).rowCount, 0);
        await rejectInSavepoint(client, append, '42501');
        await rejectInSavepoint(client, () => post(balanced), '42501');
      } finally {
        await client.query('ROLLBACK TO SAVEPOINT manual_posting');
        await client.query('RELEASE SAVEPOINT manual_posting');
      }
    });

    await suite.test('restricts reserve counts and history to granted accounting roles', async () => {
      const count = (tenant, branch) => client.query('SELECT id FROM record_cash_reserve_count($1,$2,0,10000,NULL,$3)',
        [tenant, branch, randomUUID()]);
      await scope(ownerA, businessA);
      const { rows: [branchA] } = await client.query('SELECT id FROM branches WHERE business_id = $1', [businessA]);
      const { rows: [saved] } = await count(businessA, branchA.id);
      await rejectInSavepoint(client, () => client.query('UPDATE cash_reserve_counts SET counted_minor = 1 WHERE id = $1', [saved.id]), '42501');

      await scope(cashier, businessA);
      assert.equal((await client.query('SELECT id FROM cash_reserve_counts')).rowCount, 0);
      await rejectInSavepoint(client, () => count(businessA, branchA.id), '42501');

      await scope(ownerB, businessB);
      const { rows: [branchB] } = await client.query('SELECT id FROM branches WHERE business_id = $1', [businessB]);
      const { rows: [other] } = await count(businessB, branchB.id);
      await scope(ownerA, businessB);
      assert.deepEqual((await client.query('SELECT id FROM cash_reserve_counts')).rows, [{ id: other.id }]);
      await rejectInSavepoint(client, () => count(businessB, branchB.id), '42501');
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

    await suite.test('only authorized roles can configure tax or apply discounts', async () => {
      const updateRate = (business, rate) => client.query('UPDATE businesses SET tax_rate_bps = $2 WHERE id = $1', [business, rate]);
      await scope(ownerA, businessA);
      assert.equal((await updateRate(businessB, 825)).rowCount, 0);
      assert.equal((await updateRate(businessA, 825)).rowCount, 1);
      await scope(cashier, businessA);
      assert.equal((await updateRate(businessA, 0)).rowCount, 0);
      const location = (await client.query('SELECT id, branch_id FROM warehouses WHERE business_id = $1', [businessA])).rows[0];
      const sale = (discount, rate, tax) => client.query(`
        INSERT INTO sales (business_id, branch_id, warehouse_id, cashier_id, client_id, payload_hash, sale_number,
          number, currency, total_minor, discount_minor, tax_rate_bps, tax_minor)
        VALUES ($1, $2, $3, $4, $5, 'integration-test', 1, 'INV-00001', 'PKR', 10825, $6, $7, $8)
      `, [businessA, location.branch_id, location.id, cashier, randomUUID(), discount, rate, tax]);
      await rejectInSavepoint(client, () => sale(50, 825, 825), '42501');
      await rejectInSavepoint(client, () => sale(0, 0, 0), '42501');
      await rejectInSavepoint(client, () => sale(0, 825, 824), '23514');
      await scope(ownerA, businessA);
      assert.equal((await updateRate(businessA, 0)).rowCount, 1);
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

    await suite.test('the sale-return function requires its scoped permission', async () => {
      const attempt = () => client.query("SELECT post_sale_return($1, $2, $3, 'Test return', '{}'::jsonb)",
        [businessA, randomUUID(), randomUUID()]);
      await scope(cashier, businessA);
      await rejectInSavepoint(client, attempt, '42501');
      await scope(ownerA, businessB);
      await rejectInSavepoint(client, attempt, '42501');
      await scope(ownerA, businessA);
      await rejectInSavepoint(client, attempt, 'P0002');
      const { rows: [privileges] } = await client.query("SELECT has_table_privilege(current_user, 'pos.sale_returns', 'INSERT') AS can_insert");
      assert.equal(privileges.can_insert, false);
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

    await suite.test('separates platform authority from tenant access and enforces checkout licensing in PostgreSQL', async () => {
      const admin = randomUUID();
      const device = randomUUID();
      await client.query('RESET ROLE');
      await client.query('INSERT INTO platform_administrators (user_id) VALUES ($1)', [admin]);
      await client.query(`INSERT INTO offline_devices (id, business_id, user_id, label, public_key, approved_at)
        VALUES ($1, $2, $3, 'Test device', repeat('a', 120), now())`, [device, businessA, ownerA]);
      await client.query('SET LOCAL ROLE pos_runtime');
      await scope(ownerA);
      await rejectInSavepoint(client, () => client.query("SELECT * FROM platform_subscriptions('',0)"), '42501');
      await rejectInSavepoint(client, () => client.query('SELECT require_checkout_access($1, false)', [businessA]), '42501');
      assert.equal((await client.query('SELECT business_checkout_access($1) AS access', [businessA])).rows[0].access.offline, true);

      await scope(admin);
      assert.equal((await client.query('SELECT is_platform_administrator() AS admin')).rows[0].admin, true);
      assert.equal((await client.query('SELECT * FROM platform_subscriptions($1,0)', [businessA])).rows[0].version, 1);
      assert.equal((await client.query('SELECT business_checkout_access($1) AS access', [businessA])).rows[0].access, null);
      await rejectInSavepoint(client, () => client.query('UPDATE business_subscriptions SET status = $1', ['paused']), '42501');
      await scope(admin, businessA);
      assert.equal((await client.query('SELECT id FROM products')).rowCount, 0);
      await rejectInSavepoint(client, () => client.query("SELECT * FROM platform_subscriptions('',0)"), '42501');

      const change = (version, plan, state, validThrough = null, reason = 'License verification') => client.query(
        'SELECT change_platform_subscription($1,$2,$3,$4,$5,$6) AS version', [businessA, version, plan, state, validThrough, reason],
      );
      await scope(admin);
      assert.equal((await change(1, 'standard', 'active')).rows[0].version, 2);
      await rejectInSavepoint(client, () => change(1, 'offline', 'active'), 'P0809');
      await rejectInSavepoint(client, () => change(2, 'offline', 'active', null, ''), '23514');
      assert.equal((await client.query('SELECT * FROM platform_subscription_history($1)', [businessA])).rowCount, 1);

      await scope(ownerA, businessA);
      const location = (await client.query('SELECT id, branch_id FROM warehouses WHERE business_id = $1', [businessA])).rows[0];
      await client.query('SELECT require_checkout_access($1, false)', [businessA]);
      await rejectInSavepoint(client, () => client.query('SELECT issue_offline_lease($1,$2,$3)', [businessA, device, location.id]), 'P0802');
      await scope(admin);
      await change(2, 'offline', 'paused');
      await scope(ownerA, businessA);
      await rejectInSavepoint(client, () => client.query(`INSERT INTO sales
        (business_id,branch_id,warehouse_id,cashier_id,client_id,payload_hash,sale_number,number,currency,total_minor)
        VALUES ($1,$2,$3,$4,$5,'test',1,'INV-000001','PKR',5000)`,
      [businessA, location.branch_id, location.id, ownerA, randomUUID()]), 'P0801');
      assert.equal((await client.query('SELECT id FROM products')).rowCount, 1);

      await scope(admin);
      await change(3, 'offline', 'active', '2000-01-01');
      await scope(ownerA, businessA);
      assert.equal((await client.query('SELECT business_checkout_access($1) AS access', [businessA])).rows[0].access.state, 'expired');
      await rejectInSavepoint(client, () => client.query('SELECT require_checkout_access($1, false)', [businessA]), 'P0801');
      await scope(ownerB, businessB);
      await client.query('SELECT require_checkout_access($1, true)', [businessB]);

      await scope(admin);
      const today = (await client.query("SELECT to_char(statement_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS date")).rows[0].date;
      await change(4, 'offline', 'active', today);
      await client.query('RESET ROLE');
      const { rows: [lease] } = await client.query(`INSERT INTO offline_leases
        (business_id,device_id,branch_id,warehouse_id,expires_at) VALUES ($1,$2,$3,$4,now() + interval '2 days')
        RETURNING expires_at = (($5::date + 1)::timestamp AT TIME ZONE 'UTC') AS bounded`,
      [businessA, device, location.branch_id, location.id, today]);
      assert.equal(lease.bounded, true);
      await client.query('SET LOCAL ROLE pos_runtime');
    });

    await suite.test('enforces apparel business scope, product references, and unique size and color combinations', async () => {
      const apparelOwner = randomUUID();
      const clothing = await business(apparelOwner, 'Apparel test', 'Clothing');
      const createStyle = (tenant, actor) => client.query(
        "INSERT INTO apparel_styles (business_id, code, name, created_by) VALUES ($1, 'TEE', 'Test tee', $2) RETURNING id",
        [tenant, actor],
      );
      await scope(ownerA, businessA);
      await rejectInSavepoint(client, () => createStyle(businessA, ownerA), '42501');
      await scope(apparelOwner, clothing);
      const { rows: [style] } = await createStyle(clothing, apparelOwner);
      const { rows: [sku] } = await insertProduct(clothing, apparelOwner);
      const variant = (productId, size, color) => client.query(
        'INSERT INTO apparel_variants (business_id,style_id,product_id,size,color) VALUES ($1,$2,$3,$4,$5)',
        [clothing, style.id, productId, size, color],
      );
      await rejectInSavepoint(client, () => variant(productA, 'S', 'Blue'), '23503');
      await variant(sku.id, 'S', 'Blue');
      const { rows: [second] } = await client.query(`INSERT INTO products (business_id,name,sku,sale_price_minor,created_by)
        VALUES ($1,'Test tee duplicate','TEE-DUP',5000,$2) RETURNING id`, [clothing, apparelOwner]);
      await rejectInSavepoint(client, () => variant(second.id, 's', 'BLUE'), '23505');
      await client.query('RESET ROLE');
      await client.query(`INSERT INTO business_memberships (business_id, user_id, role_id)
        SELECT business_id, $2, id FROM roles WHERE business_id = $1 AND name = 'Cashier'`, [clothing, cashier]);
      await client.query('SET LOCAL ROLE pos_runtime');
      await scope(cashier, clothing);
      assert.equal((await client.query('SELECT product_id FROM apparel_variants')).rowCount, 1);
      await rejectInSavepoint(client, () => variant(second.id, 'M', 'Blue'), '42501');
      await scope(ownerA, clothing);
      assert.equal((await client.query('SELECT id FROM apparel_styles')).rowCount, 0);
    });

    await suite.test('restricts electronics warranty settings and serial lookup in PostgreSQL', async () => {
      const electronicsOwner = randomUUID();
      const electronics = await business(electronicsOwner, 'Electronics test', 'Electronics');
      const create = (tenant, actor) => client.query(`
        INSERT INTO products (business_id,name,sku,sale_price_minor,created_by,warranty_days)
        VALUES ($1,'Warranty test product','WARRANTY',5000,$2,365) RETURNING warranty_days
      `, [tenant, actor]);
      const lookup = (tenant) => client.query("SELECT * FROM lookup_electronics_warranties($1,'SERIAL-1',0)", [tenant]);
      await scope(ownerA, businessA);
      await rejectInSavepoint(client, () => create(businessA, ownerA), '42501');
      await rejectInSavepoint(client, () => client.query('UPDATE products SET warranty_days = 30 WHERE id = $1', [productA]), '42501');
      await rejectInSavepoint(client, () => lookup(electronics), '42501');
      await scope(electronicsOwner, electronics);
      assert.equal((await create(electronics, electronicsOwner)).rows[0].warranty_days, 365);
      assert.equal((await lookup(electronics)).rowCount, 0);
      await rejectInSavepoint(client, () => client.query('SELECT * FROM electronics_warranties'), '42501');
      await client.query('RESET ROLE');
      await client.query(`INSERT INTO business_memberships (business_id,user_id,role_id)
        SELECT business_id,$2,id FROM roles WHERE business_id = $1 AND name = 'Inventory Manager'`, [electronics, cashier]);
      await client.query('SET LOCAL ROLE pos_runtime');
      await scope(cashier, electronics);
      await rejectInSavepoint(client, () => lookup(electronics), '42501');
    });

    await suite.test('scopes table records and restricts order transitions to authorized database functions', async () => {
      const restaurantOwner = randomUUID();
      const restaurant = await business(restaurantOwner, 'Restaurant test', 'Restaurant');
      await scope(restaurantOwner, restaurant);
      const { rows: [location] } = await client.query('SELECT branch_id, id FROM warehouses WHERE business_id = $1', [restaurant]);
      const { rows: [menuItem] } = await insertProduct(restaurant, restaurantOwner);
      const addTable = (actor) => client.query(
        "INSERT INTO restaurant_tables (business_id,branch_id,name,created_by) VALUES ($1,$2,'Table 1',$3) RETURNING id",
        [restaurant, location.branch_id, actor],
      );
      const { rows: [table] } = await addTable(restaurantOwner);
      await client.query('RESET ROLE');
      await client.query(`INSERT INTO business_memberships (business_id,user_id,role_id)
        SELECT business_id,$2,id FROM roles WHERE business_id = $1 AND name = 'Cashier'`, [restaurant, cashier]);
      await client.query('SET LOCAL ROLE pos_runtime');
      const save = (product, order = null, version = null) => client.query(
        'SELECT save_restaurant_order($1,$2,$3,$4,$5,$6,$7,$8) AS id',
        [restaurant, location.branch_id, location.id, table.id, order, version, [product], ['1.5']],
      );
      await scope(cashier);
      await rejectInSavepoint(client, () => save(menuItem.id), '42501');
      await scope(cashier, restaurant);
      await rejectInSavepoint(client, () => addTable(cashier), '42501');
      await rejectInSavepoint(client, () => save(productA), 'P0903');
      const { rows: [order] } = await save(menuItem.id);
      await rejectInSavepoint(client, () => save(menuItem.id), 'P0909');
      await rejectInSavepoint(client, () => client.query("UPDATE restaurant_orders SET status = 'canceled'"), '42501');
      assert.equal((await client.query('SELECT quantity::text FROM restaurant_order_items')).rows[0].quantity, '1.500');
      await scope(ownerA, restaurant);
      assert.equal((await client.query('SELECT id FROM restaurant_orders')).rowCount, 0);
      await rejectInSavepoint(client, () => save(menuItem.id, order.id, 1), '42501');
      await scope(cashier, restaurant);
      await client.query('SELECT cancel_restaurant_order($1,$2,1)', [restaurant, order.id]);
      await rejectInSavepoint(client, () => save(menuItem.id, order.id, 1), 'P0909');
      assert.equal((await client.query('SELECT status FROM restaurant_orders WHERE id = $1', [order.id])).rows[0].status, 'canceled');
    });
  } finally {
    await client.query('ROLLBACK').catch(() => undefined);
    await client.end();
    await runtime.end();
    await database.close();
  }
});
