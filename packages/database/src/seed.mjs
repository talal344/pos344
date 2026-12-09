import { randomUUID } from 'node:crypto';
import { Client } from 'pg';

const {
  DATABASE_MIGRATION_URL, DEMO_SEED_ENABLED, DEMO_OWNER_ID, DEMO_CASHIER_ID,
  DEMO_OWNER_EMAIL, DEMO_CASHIER_EMAIL, NODE_ENV,
} = process.env;
const localHosts = new Set(['localhost', '127.0.0.1', '[::1]']);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
if (DEMO_SEED_ENABLED !== 'true' || NODE_ENV === 'production'
    || !DATABASE_MIGRATION_URL || !localHosts.has(new URL(DATABASE_MIGRATION_URL).hostname)) {
  throw new Error('Demo data is restricted to an explicitly enabled local database.');
}
if (!uuid.test(DEMO_OWNER_ID ?? '') || !uuid.test(DEMO_CASHIER_ID ?? '') || DEMO_OWNER_ID === DEMO_CASHIER_ID
    || !DEMO_OWNER_EMAIL || !DEMO_CASHIER_EMAIL) {
  throw new Error('Provision separate local Supabase Auth identities before seeding their business data.');
}

const sampleBusinesses = [
  { name: 'Northstar Retail', industry: 'retail', initials: 'NSR', count: 180,
    branchNames: ['Karachi Central', 'Clifton Outlet', 'Gulshan Outlet'] },
  { name: 'Aster Essentials', industry: 'retail', initials: 'AES', count: 170,
    branchNames: ['Lahore Central', 'Gulberg Outlet'] },
  { name: 'Indus Supply Co.', industry: 'wholesale', initials: 'ISC', count: 150,
    branchNames: ['Islamabad Central', 'Rawalpindi Outlet'] },
];
const products = [
  ['Basmati Rice', 'Grocery', 'Mehran', 44000],
  ['Whole Wheat Flour', 'Grocery', 'Sunridge', 24000],
  ['Red Lentils', 'Grocery', 'Mehran', 32000],
  ['Black Tea', 'Beverages', 'Tapal', 51000],
  ['Mineral Water', 'Beverages', 'Safa', 8500],
  ['Mango Nectar', 'Beverages', 'Pakola', 24000],
  ['Oat Biscuits', 'Snacks', 'Bisconni', 28000],
  ['Roasted Cashews', 'Snacks', 'Nature’s Best', 93000],
  ['Sea Salt Crisps', 'Snacks', 'Bisconni', 19500],
  ['Laundry Powder', 'Home Care', 'Bright', 79000],
  ['Dishwashing Liquid', 'Home Care', 'Bright', 45000],
  ['Kitchen Towel Roll', 'Home Care', 'Softline', 36000],
  ['Moisturizing Hand Wash', 'Personal Care', 'Safa', 39000],
  ['Daily Shampoo', 'Personal Care', 'Softline', 69000],
  ['Natural Olive Soap', 'Personal Care', 'Nature’s Best', 37000],
  ['Ground Cumin', 'Grocery', 'Mehran', 16500],
  ['Cold Pressed Oil', 'Grocery', 'Sunridge', 115000],
  ['Orange Juice', 'Beverages', 'Pakola', 34000],
  ['Almond Cookies', 'Snacks', 'Bisconni', 47000],
  ['Multipurpose Cleaner', 'Home Care', 'Bright', 52000],
];
const packs = ['Standard', 'Family Pack', 'Value Pack', 'Mini Pack', 'Reserve', 'Original', 'Select', 'Pantry Pack', 'Economy'];
const client = new Client({ connectionString: DATABASE_MIGRATION_URL, application_name: 'pos-pro-demo-seed', connectionTimeoutMillis: 5000 });

async function id(sql, values) {
  return (await client.query(sql, values)).rows[0].id;
}

async function createCatalog(businessId, definition, businessIndex) {
  const categories = new Map();
  const brands = new Map();
  for (const [, category, brand] of products) {
    if (!categories.has(category)) {
      categories.set(category, await id('INSERT INTO categories (business_id, name) VALUES ($1, $2) RETURNING id', [businessId, category]));
    }
    if (!brands.has(brand)) {
      brands.set(brand, await id('INSERT INTO brands (business_id, name) VALUES ($1, $2) RETURNING id', [businessId, brand]));
    }
  }
  const unit = await id("SELECT id FROM units WHERE business_id = $1 AND abbreviation = 'pc'", [businessId]);
  const catalog = [];
  for (let index = 0; index < definition.count; index += 1) {
    const line = products[index % products.length];
    const pack = packs[Math.floor(index / products.length)];
    const name = `${line[0]} · ${pack}`;
    const sku = `${definition.initials}-${String(index + 1).padStart(4, '0')}`;
    const barcode = `${896100 + businessIndex}${String(index + 1).padStart(6, '0')}`;
    const price = line[3] + Math.floor(index / products.length) * 8500;
    const cost = Math.floor(price * 7 / 10);
    const productId = await id(`INSERT INTO products (
      business_id, name, sku, barcode, description, category_id, brand_id, unit_id, sale_price_minor, cost_price_minor, reorder_level, created_by
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 8, $11) RETURNING id`, [
      businessId, name, sku, barcode, `${line[0]}, ${pack.toLowerCase()}.`, categories.get(line[1]), brands.get(line[2]), unit, price, cost, DEMO_OWNER_ID,
    ]);
    catalog.push({ id: productId, name, sku, price, cost, lowStock: index % 11 === 0 });
  }
  return catalog;
}

async function createOpeningStock(businessId, productIds = null) {
  await client.query(`WITH opening AS (
    SELECT product.id AS product_id, warehouse.id AS warehouse_id, product.cost_price_minor,
      CASE WHEN right(product.sku, 4)::int % 11 = 1 THEN
        CASE warehouse.code WHEN 'MAIN' THEN 3 ELSE 0 END
      ELSE 35 + right(product.sku, 4)::int % 35 END AS quantity
    FROM products AS product JOIN warehouses AS warehouse USING (business_id)
    WHERE product.business_id = $1 AND ($3::uuid[] IS NULL OR product.id = ANY($3))
  ), movements AS (
    INSERT INTO inventory_movements (
      business_id, warehouse_id, product_id, movement_type, quantity_delta, unit_cost_minor, value_delta_minor, created_by, created_at
    ) SELECT $1, warehouse_id, product_id, 'receipt', quantity, cost_price_minor, quantity * cost_price_minor, $2, now() - interval '91 days'
      FROM opening WHERE quantity > 0
      RETURNING id, product_id, warehouse_id, quantity_delta, value_delta_minor, created_at
  ), balances AS (
    INSERT INTO inventory_balances (business_id, warehouse_id, product_id, quantity, value_minor, updated_at)
      SELECT $1, warehouse_id, product_id, quantity_delta, value_delta_minor, created_at FROM movements
    RETURNING product_id
  ), entries AS (
    INSERT INTO journal_entries (business_id, source_inventory_movement_id, description, created_by, created_at)
      SELECT $1, id, 'Demo opening stock', $2, created_at FROM movements
    RETURNING id, source_inventory_movement_id
  )
  INSERT INTO journal_entry_lines (business_id, journal_entry_id, account_id, debit_minor, credit_minor)
    SELECT $1, entry.id, account.id,
      CASE account.code WHEN '1200' THEN movement.value_delta_minor ELSE 0 END,
      CASE account.code WHEN '3000' THEN movement.value_delta_minor ELSE 0 END
    FROM entries AS entry JOIN movements AS movement ON entry.source_inventory_movement_id = movement.id
    CROSS JOIN chart_of_accounts AS account WHERE account.business_id = $1 AND account.code IN ('1200', '3000')`,
  [businessId, DEMO_OWNER_ID, productIds]);
}

async function createSales(businessId, locations, catalog, businessIndex, currentDate) {
  const sellable = catalog.filter((product) => !product.lowStock);
  let saleNumber = 0;
  for (let daysAgo = 29; daysAgo >= 0; daysAgo -= 1) {
    const count = daysAgo === 0 ? 2 : 4 + ((daysAgo * 13 + businessIndex * 7) % 21);
    for (let sequence = 0; sequence < count; sequence += 1) {
      const branchIndex = sequence % 5 === 3 ? 1 + (daysAgo + sequence) % (locations.length - 1) : 0;
      const location = locations[branchIndex];
      const product = sellable[(daysAgo * 13 + sequence * 7) % sellable.length];
      const quantity = 1 + ((daysAgo + sequence) % 4);
      const actor = businessIndex === 0 && sequence % 2 === 0 ? DEMO_CASHIER_ID : DEMO_OWNER_ID;
      const createdAt = new Date(currentDate);
      if (daysAgo === 0) {
        createdAt.setUTCMinutes(createdAt.getUTCMinutes() - sequence * 11 - 1);
      } else {
        createdAt.setUTCDate(createdAt.getUTCDate() - daysAgo);
        createdAt.setUTCHours(4 + sequence % 10, (sequence * 23) % 60, 0, 0);
      }
      saleNumber += 1;
      const number = `INV-${String(saleNumber).padStart(6, '0')}`;
      const total = quantity * product.price;
      const cost = quantity * product.cost;
      await client.query(`WITH sale AS (
        INSERT INTO sales (business_id, branch_id, warehouse_id, cashier_id, client_id, payload_hash, sale_number, number, currency, total_minor, created_at)
          VALUES ($1, $2, $3, $4, $5, 'seed', $6, $7, 'PKR', $8, $9) RETURNING id
      ), item AS (
        INSERT INTO sale_items (business_id, sale_id, product_id, product_name, product_sku, quantity, unit_price_minor, unit_cost_minor, total_minor, cost_total_minor)
          SELECT $1, id, $10, $11, $12, $13, $14, $15, $8, $16 FROM sale
      ), payment AS (
        INSERT INTO sale_payments (business_id, sale_id, method, amount_minor, created_at) SELECT $1, id, 'cash', $8, $9 FROM sale
      ), stock AS (
        UPDATE inventory_balances SET quantity = quantity - $13::numeric, value_minor = value_minor - $16::bigint, updated_at = $9
          WHERE business_id = $1 AND warehouse_id = $3 AND product_id = $10
      ), movement AS (
        INSERT INTO inventory_movements (business_id, warehouse_id, product_id, movement_type, quantity_delta, unit_cost_minor, value_delta_minor, sale_id, created_by, created_at)
          SELECT $1, $3, $10, 'sale', -$13::numeric, $15, -$16::bigint, id, $4, $9 FROM sale
      ), entry AS (
        INSERT INTO journal_entries (business_id, source_sale_id, description, created_by, created_at)
          SELECT $1, id, 'Demo cash sale ' || $7, $4, $9 FROM sale RETURNING id
      )
      INSERT INTO journal_entry_lines (business_id, journal_entry_id, account_id, debit_minor, credit_minor)
        SELECT $1, entry.id, account.id,
          CASE account.code WHEN '1000' THEN $8::bigint WHEN '5000' THEN $16::bigint ELSE 0 END,
          CASE account.code WHEN '4000' THEN $8::bigint WHEN '1200' THEN $16::bigint ELSE 0 END
        FROM entry CROSS JOIN chart_of_accounts AS account
        WHERE account.business_id = $1 AND account.code IN ('1000', '1200', '4000', '5000')`, [
        businessId, location.branchId, location.warehouseId, actor, randomUUID(), saleNumber, number, total, createdAt,
        product.id, product.name, product.sku, quantity, product.price, product.cost, cost,
      ]);
    }
  }
  await client.query('UPDATE sale_counters SET next_number = $2 WHERE business_id = $1', [businessId, saleNumber + 1]);
}

async function seedRecipeBusiness() {
  const seedKey = 'restaurant-recipes-v1';
  const { rowCount } = await client.query('SELECT 1 FROM pos_metadata.demo_installations WHERE seed_key = $1', [seedKey]);
  if (rowCount) return false;

  const businessId = await id("SELECT create_business($1, 'PK', 'PKR', 'Asia/Karachi', 'cafe', 'Main Dining Room', 'Pantry') AS id",
    ['Kettle Cafe Demo']);
  await client.query("SELECT set_config('pos.business_id', $1, true)", [businessId]);
  const { rows: [location] } = await client.query('SELECT id, branch_id FROM warehouses WHERE business_id = $1', [businessId]);
  const unit = await id("SELECT id FROM units WHERE business_id = $1 AND abbreviation = 'pc'", [businessId]);
  const kilo = await id("INSERT INTO units (business_id, name, abbreviation) VALUES ($1, 'Kilogram', 'kg') RETURNING id", [businessId]);
  const product = (name, sku, unitId, price, cost) => id(`
    INSERT INTO products (business_id, name, sku, unit_id, sale_price_minor, cost_price_minor, created_by)
    VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`, [businessId, name, sku, unitId, price, cost, DEMO_OWNER_ID]);
  const sandwich = await product('Grilled cheese sandwich', 'KCD-0001', unit, 49000, 0);
  const bread = await product('Bread slice', 'KCD-0002', unit, 2500, 1400);
  const cheese = await product('Cheddar cheese', 'KCD-0003', kilo, 165000, 120000);
  await createOpeningStock(businessId, [bread, cheese]);
  await client.query('SELECT save_restaurant_recipe($1,$2,0,$3,$4)', [businessId, sandwich, [bread, cheese], ['2', '0.060']]);
  const table = await id(`INSERT INTO restaurant_tables (business_id, branch_id, name, created_by, area, layout_column, layout_row)
    VALUES ($1,$2,'Window 1',$3,'Dining Room',1,1) RETURNING id`, [businessId, location.branch_id, DEMO_OWNER_ID]);
  const station = await id(`INSERT INTO kitchen_stations (business_id, branch_id, name, created_by)
    VALUES ($1,$2,'Grill',$3) RETURNING id`, [businessId, location.branch_id, DEMO_OWNER_ID]);
  const order = await id('SELECT save_restaurant_order($1,$2,$3,$4,NULL,NULL,$5,$6) AS id',
    [businessId, location.branch_id, location.id, table, [sandwich], ['1']]);
  await client.query('SELECT send_kitchen_ticket($1,$2,1,$3)', [businessId, order, station]);
  await client.query('INSERT INTO pos_metadata.demo_installations (seed_key, owner_id, cashier_id) VALUES ($1,$2,$3)',
    [seedKey, DEMO_OWNER_ID, DEMO_CASHIER_ID]);
  return true;
}

async function run() {
  await client.query('BEGIN');
  await client.query("SELECT pg_advisory_xact_lock(hashtext('pos-pro:demo-seed'))");
  await client.query('SET LOCAL search_path = pg_catalog, pos, pg_temp');
  await client.query(`CREATE TABLE IF NOT EXISTS pos_metadata.demo_installations (
    seed_key text PRIMARY KEY, owner_id uuid NOT NULL, cashier_id uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
  )`);
  const previous = (await client.query("SELECT owner_id, cashier_id FROM pos_metadata.demo_installations WHERE seed_key = 'foundation-v1'")).rows[0];
  await client.query("SELECT set_config('pos.user_id', $1, true)", [DEMO_OWNER_ID]);
  if (previous) {
    if (previous.owner_id !== DEMO_OWNER_ID || previous.cashier_id !== DEMO_CASHIER_ID) {
      throw new Error('Existing demo data belongs to a different Auth installation. Use a separate local database.');
    }
    const added = await seedRecipeBusiness();
    await client.query('COMMIT');
    console.log(added ? 'Seeded the separate Kettle Cafe Demo workspace.' : 'Demo data already exists for these accounts.');
    return;
  }
  await client.query(`INSERT INTO users (id, email, full_name) VALUES ($1, $2, 'Ayesha Khan'), ($3, $4, 'Bilal Ahmed')
    ON CONFLICT (id) DO UPDATE SET email = excluded.email, full_name = excluded.full_name, updated_at = now()`,
  [DEMO_OWNER_ID, DEMO_OWNER_EMAIL, DEMO_CASHIER_ID, DEMO_CASHIER_EMAIL]);
  const now = (await client.query('SELECT now()')).rows[0].now;
  for (const [index, business] of sampleBusinesses.entries()) {
    const businessId = await id("SELECT create_business($1, 'PK', 'PKR', 'Asia/Karachi', $2, $3, 'Main Warehouse') AS id",
      [business.name, business.industry, business.branchNames[0]]);
    await client.query("UPDATE businesses SET created_at = now() + $2::integer * interval '1 millisecond' WHERE id = $1",
      [businessId, index]);
    const first = (await client.query('SELECT branch_id AS "branchId", id AS "warehouseId" FROM warehouses WHERE business_id = $1 AND code = \'MAIN\'', [businessId])).rows[0];
    const locations = [first];
    for (const [location, branchName] of business.branchNames.slice(1).entries()) {
      const code = `B${location + 2}`;
      const branchId = await id(`INSERT INTO branches (business_id, name, code, created_at)
        VALUES ($1, $2, $3, now() + $4::integer * interval '1 millisecond') RETURNING id`, [businessId, branchName, code, location + 1]);
      const warehouseId = await id("INSERT INTO warehouses (business_id, branch_id, name, code) VALUES ($1, $2, 'Outlet Stock', $3) RETURNING id",
        [businessId, branchId, code]);
      locations.push({ branchId, warehouseId });
    }
    if (index === 0) {
      await client.query(`INSERT INTO business_memberships (business_id, user_id, role_id)
        SELECT business_id, $2, id FROM roles WHERE business_id = $1 AND name = 'Cashier'`, [businessId, DEMO_CASHIER_ID]);
    }
    const catalog = await createCatalog(businessId, business, index);
    await createOpeningStock(businessId);
    await createSales(businessId, locations, catalog, index, now);
  }
  await client.query("INSERT INTO pos_metadata.demo_installations (seed_key, owner_id, cashier_id) VALUES ('foundation-v1', $1, $2)",
    [DEMO_OWNER_ID, DEMO_CASHIER_ID]);
  await seedRecipeBusiness();
  await client.query('COMMIT');
  console.log('Seeded three sample businesses with balanced sales and the separate Kettle Cafe Demo workspace.');
}

await client.connect();
try {
  await run();
} catch (error) {
  await client.query('ROLLBACK');
  throw error;
} finally {
  await client.end();
}
