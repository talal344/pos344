import assert from 'node:assert/strict';
import { createPublicKey, generateKeyPairSync, randomUUID, sign, verify } from 'node:crypto';
import { createServer } from 'node:http';
import test from 'node:test';
import { createClient } from '@supabase/supabase-js';
import { Database } from '@pos-pro/database';
import { Client } from 'pg';
import { offlineSalePayload, type SignedGrant } from '@pos-pro/sync-engine';
import { createApp } from '../src/app.js';
import { fixtureKeys, startAuthFixture } from './auth-fixture.mjs';

const localHosts = new Set(['127.0.0.1', 'localhost', '[::1]']);
function localUrl(name: string) {
  const value = process.env[name];
  assert.ok(value, `${name} is required.`);
  assert.ok(localHosts.has(new URL(value).hostname), `${name} must be local because this test writes business records.`);
  return value;
}

const fixtureMode = process.env.POS_API_AUTH_FIXTURE === '1';

test(`${fixtureMode ? 'Auth HTTP fixture' : 'Verified Supabase sessions'} enforces tenant scope and completes idempotent sales`, async (t) => {
  const databaseUrl = localUrl('DATABASE_URL');
  if (fixtureMode) {
    const fixture = await startAuthFixture();
    process.env.SUPABASE_URL = fixture.url;
    process.env.SUPABASE_PUBLISHABLE_KEY = fixtureKeys.publishable;
    t.after(() => fixture.close());
  }
  const auth = createClient(localUrl('SUPABASE_URL'), process.env.SUPABASE_PUBLISHABLE_KEY || process.env.SUPABASE_ANON_KEY || '', { auth: { autoRefreshToken: false, persistSession: false } });
  const password = process.env.DEMO_PASSWORD ?? 'PosPro-local-2026!';
  async function signIn(email: string) {
    const { data, error } = await auth.auth.signInWithPassword({ email, password });
    assert.ifError(error);
    assert.ok(data.session);
    return data.session.access_token;
  }
  const owner = await signIn(process.env.DEMO_OWNER_EMAIL ?? 'owner@pos-pro.test');
  const cashier = await signIn(process.env.DEMO_CASHIER_EMAIL ?? 'cashier@pos-pro.test');
  const app = await createApp();
  await app.listen(0, '127.0.0.1');
  t.after(async () => { await app.close(); });
  const base = `${await app.getUrl()}/api`;
  async function request<T>(path: string, status: number, options: { token?: string; method?: string; body?: unknown } = {}) {
    const { token, method = 'GET', body } = options;
    const response = await fetch(base + path, { method, headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}),
    }, body: body ? JSON.stringify(body) : undefined });
    const json = await response.json();
    assert.equal(response.status, status, `${method} ${path}: ${JSON.stringify(json)}`);
    return json as T;
  }
  type Data<T> = { data: T };
  type PaymentAmounts = { sales: string; returns: string; net: string };
  type PaymentReport = { items: Array<PaymentAmounts & { method: string }>; totals: PaymentAmounts };
  type Scope = { id: string; permissions: string[]; branches: Array<{ id: string; warehouses: Array<{ id: string }> }> };
  await request('/health', 200);
  if (process.env.NODE_ENV !== 'production') {
    const document = await request<{ paths: Record<string, unknown> }>('/docs-json', 200);
    assert.ok(document.paths['/api/businesses/{businessId}/products']);
  }
  await request('/me', 401);
  await request('/me', 401, { token: 'invalid' });
  const { data: ownerProfile } = await request<Data<{ id: string }>>('/me', 200, { token: owner });
  const { data: cashierProfile } = await request<Data<{ id: string; businesses: Scope[] }>>('/me', 200, { token: cashier });
  const cashierScope = cashierProfile.businesses.find((business) => business.permissions.includes('sales.write'));
  assert.ok(cashierScope);
  assert.equal(cashierScope.permissions.includes('products.write'), false);
  const cashierProducts = await request<Data<{ items: Array<{ cost: string | null }> }>>(`/businesses/${cashierScope.id}/products`, 200, { token: cashier });
  assert.ok(cashierProducts.data.items.length > 0);
  assert.ok(cashierProducts.data.items.every((item) => item.cost === null));
  await request(`/businesses/${cashierScope.id}/products`, 403, { token: cashier, method: 'POST', body: { name: 'Forbidden', sku: 'FORBIDDEN', price: '2.00' } });
  const { data: business } = await request<Data<Scope>>('/businesses', 201, { token: owner, method: 'POST', body: { name: `API test ${randomUUID()}`, category: 'Retail', currency: 'PKR' } });
  const [branch] = business.branches;
  assert.ok(branch);
  const [warehouse] = branch.warehouses;
  assert.ok(warehouse);
  const scope = `/businesses/${business.id}`;
  type CatalogItem = { id: string; name: string; version: number; abbreviation?: string };
  const { data: category } = await request<Data<CatalogItem>>(`${scope}/catalog/categories`, 201, {
    token: owner, method: 'POST', body: { name: 'Beverages' },
  });
  await request(`${scope}/catalog/categories`, 409, { token: owner, method: 'POST', body: { name: 'Beverages' } });
  await request(`${scope}/catalog/categories`, 400, { token: owner, method: 'POST', body: { name: 'Other', abbreviation: 'x' } });
  await request(`${scope}/catalog/unknown`, 400, { token: owner, method: 'POST', body: { name: 'Other' } });
  await request(`/businesses/${cashierScope.id}/catalog/brands`, 403, { token: cashier, method: 'POST', body: { name: 'Forbidden' } });
  const categoryPath = `${scope}/catalog/categories/${category.id}`;
  await request(`/businesses/${cashierScope.id}/catalog/categories/${category.id}`, 404, {
    token: owner, method: 'PATCH', body: { name: 'Wrong scope', version: category.version },
  });
  const { data: renamed } = await request<Data<CatalogItem>>(categoryPath, 200, {
    token: owner, method: 'PATCH', body: { name: 'Coffee and tea', version: category.version },
  });
  assert.deepEqual(renamed, { id: category.id, name: 'Coffee and tea', version: 2 });
  await request(categoryPath, 409, { token: owner, method: 'PATCH', body: { name: 'Stale', version: category.version } });
  await request(`${scope}/catalog/units`, 400, { token: owner, method: 'POST', body: { name: 'Bag' } });
  const { data: unit } = await request<Data<CatalogItem>>(`${scope}/catalog/units`, 201, {
    token: owner, method: 'POST', body: { name: 'Bag', abbreviation: 'bag' },
  });
  const { data: brand } = await request<Data<CatalogItem>>(`${scope}/catalog/brands`, 201, {
    token: owner, method: 'POST', body: { name: 'Roaster' },
  });
  const { data: references } = await request<Data<{ categories: CatalogItem[]; units: CatalogItem[]; brands: CatalogItem[] }>>(
    `${scope}/catalog`, 200, { token: owner });
  assert.deepEqual(references.categories, [renamed]);
  assert.ok(references.units.some((item) => item.id === unit.id && item.abbreviation === 'bag'));
  assert.deepEqual(references.brands, [brand]);
  const product = { name: 'Coffee', sku: 'COFFEE', description: 'Ground', price: '140.25', cost: '80.01', reorderLevel: '1.5', categoryId: category.id, brandId: brand.id, unitId: unit.id };
  const { data: created } = await request<Data<{ id: string; version: number; stock: string }>>(`${scope}/products`, 201, { token: owner, method: 'POST', body: product });
  const productPath = `${scope}/products/${created.id}`;
  assert.equal(Number(created.stock), 0);
  await request(`${scope}/accounting/accounts`, 404, { token: cashier });
  await request(`/businesses/${cashierScope.id}/accounting/accounts`, 403, { token: cashier });
  const accounts = await request<Data<Array<{ code: string; type: string }>>>(`${scope}/accounting/accounts`, 200, { token: owner });
  assert.ok(accounts.data.some(({ code, type }) => code === '1000' && type === 'asset'));
  const stockUrl = `${scope}/products?warehouseId=${warehouse.id}&stock=`;
  const empty = await request<Data<{ items: Array<{ id: string }>; total: number }>>(`${stockUrl}empty`, 200, { token: owner });
  assert.deepEqual(empty.data.items.map(({ id }) => id), [created.id]);
  assert.equal(empty.data.total, 1);
  const low = await request<Data<{ total: number }>>(`${stockUrl}low`, 200, { token: owner });
  assert.equal(low.data.total, 0);
  await request(`${scope}/products?stock=low`, 400, { token: owner });
  await request(`${stockUrl}empty`, 404, { token: cashier });
  await request(`${scope}/products/export`, 401);
  await request(`${scope}/products/export`, 404, { token: cashier });
  const exported = await request<Data<Array<{ sku: string; price: string }>>>(`${scope}/products/export`, 200, { token: owner });
  assert.deepEqual(exported.data, [{ name: product.name, sku: product.sku, barcode: null, price: product.price, status: 'active' }]);
  await request(productPath, 404, { token: cashier });
  await request(`/businesses/${cashierScope.id}/products/${created.id}`, 404, { token: cashier });
  await request(`${scope}/products`, 409, { token: owner, method: 'POST', body: { ...product, sku: 'coffee' } });
  const { data: edited } = await request<Data<{ version: number }>>(productPath, 200, { token: owner, method: 'PATCH', body: { name: 'Ground Coffee', version: created.version } });
  await request(productPath, 409, { token: owner, method: 'PATCH', body: { name: 'Stale update', version: created.version } });
  const stockCommand = { clientId: randomUUID(), warehouseId: warehouse.id, productId: created.id, quantity: '2.5' };
  const { data: stock } = await request<Data<{ id: string; stock: string }>>(`${scope}/inventory/receipts`, 201, { token: owner, method: 'POST', body: stockCommand });
  assert.equal(stock.stock, '2.500');
  await request(`${productPath}?version=${edited.version}`, 409, { token: owner, method: 'DELETE' });
  const stockRetry = await request<Data<{ id: string; stock: string }>>(`${scope}/inventory/receipts`, 201, { token: owner, method: 'POST', body: stockCommand });
  assert.equal(stockRetry.data.id, stock.id);
  assert.equal(stockRetry.data.stock, stock.stock);
  const registerInput = { branchId: branch.id, label: 'Main drawer', opening: '50.00', clientId: randomUUID() };
  const openRegister = (body: typeof registerInput, status = 201) => request<Data<{ id: string }>>(`${scope}/cash-registers/shifts`, status, {
    token: owner, method: 'POST', body,
  });
  const shift = (await openRegister(registerInput)).data;
  assert.equal((await openRegister(registerInput)).data.id, shift.id);
  await openRegister({ ...registerInput, clientId: randomUUID() }, 409);
  const sale = { clientId: randomUUID(), branchId: branch.id, warehouseId: warehouse.id,
    items: [{ productId: created.id, quantity: '1.5', unitPrice: product.price }], payment: { method: 'cash', amount: '210.38' } };
  await request(`${scope}/sales`, 400, { token: owner, method: 'POST', body: { ...sale, payment: { method: 'cash', amount: '1.00' } } });
  type Sale = Data<{ id: string; total: string }>;
  const sales = await Promise.all(Array.from({ length: 2 }, () => request<Sale>(`${scope}/sales`, 201, { token: owner, method: 'POST', body: sale })));
  const [original, retried] = sales;
  assert.ok(original && retried);
  assert.equal(original.data.total, '210.38');
  assert.equal(original.data.id, retried.data.id);
  await request(`${scope}/sales`, 409, { token: owner, method: 'POST', body: { ...sale, payment: { method: 'cash', amount: '1.00' } } });
  await request(`${scope}/sales`, 409, { token: owner, method: 'POST', body: { ...sale, clientId: randomUUID() } });
  const { data: catalog } = await request<Data<{ total: number; items: Array<{ stock: string }> }>>(`${scope}/products?q=coffee&warehouseId=${warehouse.id}`, 200, { token: owner });
  assert.equal(catalog.total, 1);
  assert.equal(catalog.items[0]?.stock, '1.000');
  const { data: dashboard } = await request<Data<{ metrics: { salesCount: number; revenue: string; lowStockCount: number }; dailySales: unknown[] }>>(`${scope}/dashboard?branchId=${branch.id}&days=7`, 200, { token: owner });
  assert.equal(dashboard.metrics.salesCount, 1);
  assert.equal(dashboard.metrics.revenue, '210.38');
  assert.equal(dashboard.metrics.lowStockCount, 1);
  assert.equal(dashboard.dailySales.length, 7);
  const database = new Database(databaseUrl);
  t.after(() => database.close());
  const postings = await database.asBusiness(ownerProfile.id, business.id, async (client) => {
    const { rows } = await client.query<{ code: string; debit: string; credit: string }>(`
      SELECT account.code, line.debit_minor AS debit, line.credit_minor AS credit
      FROM journal_entries entry JOIN journal_entry_lines line ON (line.business_id, line.journal_entry_id) = (entry.business_id, entry.id)
      JOIN chart_of_accounts account ON (account.business_id, account.id) = (line.business_id, line.account_id)
      WHERE entry.business_id = $1 AND entry.source_sale_id = $2 ORDER BY account.code
    `, [business.id, original.data.id]);
    return rows;
  });
  assert.deepEqual(postings, [
    { code: '1000', debit: '21038', credit: '0' }, { code: '1200', debit: '0', credit: '12002' },
    { code: '4000', debit: '0', credit: '21038' }, { code: '5000', debit: '12002', credit: '0' },
  ]);
  await t.test('reads exact journal lines and page-independent ledger balances with scoped access', async () => {
    const days = await database.asBusiness(ownerProfile.id, business.id, async (client) => {
      const { rows: [result] } = await client.query<{ today: string; tomorrow: string }>(`
        SELECT day::text AS today, (day + 1)::text AS tomorrow FROM (
          SELECT (now() AT TIME ZONE time_zone)::date AS day FROM businesses WHERE id = $1
        ) calendar`, [business.id]);
      return result;
    });
    assert.ok(days);
    const dates = `from=${days.today}&through=${days.today}`;
    const journalPath = `${scope}/accounting/journals`;
    const ledgerPath = `${scope}/accounting/ledger`;
    type Entries = Data<{ total: number; items: Array<{ id: string; source: string; debit: string; credit: string }> }>;
    const first = await request<Entries>(`${journalPath}?${dates}&limit=1`, 200, { token: owner });
    assert.equal(first.data.total, 2);
    const [entry] = first.data.items;
    assert.ok(entry);
    assert.equal(entry.source, 'sale');
    assert.equal(entry.debit, '330.40');
    assert.equal(entry.credit, '330.40');
    const journal = await request<Data<{ lines: Array<{ code: string; debit: string; credit: string }> }>>(
      `${journalPath}/${entry.id}`, 200, { token: owner });
    assert.deepEqual(journal.data.lines.map(({ code, debit, credit }) => [code, debit, credit]), [
      ['1000', '210.38', '0.00'], ['1200', '0.00', '120.02'], ['4000', '0.00', '210.38'], ['5000', '120.02', '0.00'],
    ]);
    const empty = await request<Entries>(`${journalPath}?${dates}&limit=1&page=3`, 200, { token: owner });
    assert.deepEqual([empty.data.total, empty.data.items], [2, []]);
    type AccountLedger = Data<{ opening: string; debit: string; credit: string; balance: string; total: number;
      items: Array<{ id: string; balance: string }> }>;
    const inventory = await request<AccountLedger>(`${ledgerPath}?${dates}&account=1200&limit=1&page=2`, 200, { token: owner });
    const { opening, debit, credit, balance, total, items } = inventory.data;
    assert.deepEqual({ opening, debit, credit, balance, total, running: items[0]?.balance },
      { opening: '0.00', debit: '200.03', credit: '120.02', balance: '80.01', total: 2, running: '80.01' });
    const cash = await request<AccountLedger>(`${ledgerPath}?from=${days.tomorrow}&through=${days.tomorrow}&account=1000`, 200, { token: owner });
    assert.equal(cash.data.opening, '210.38');
    assert.equal(cash.data.balance, '210.38');
    assert.deepEqual(cash.data.items, []);
    await request(`${ledgerPath}?${dates}&account=unknown`, 404, { token: owner });
    await request(`${journalPath}?from=2000-01-01&through=2001-01-02`, 400, { token: owner });
    await request(`${journalPath}/${entry.id}`, 404, { token: cashier });
    await request(`/businesses/${cashierScope.id}/accounting/journals/${entry.id}`, 404, { token: owner });
    await request(`/businesses/${cashierScope.id}/accounting/ledger?${dates}&account=1000`, 403, { token: cashier });
    await assert.rejects(database.asBusiness(cashierProfile.id, cashierScope.id, (client) =>
      client.query('SELECT pos.read_accounting_journal($1, $2)', [cashierScope.id, entry.id])), { code: '42501' });
    await assert.rejects(database.asUser(ownerProfile.id, (client) =>
      client.query('SELECT pos.read_accounting_journal($1, $2)', [business.id, entry.id])), { code: '42501' });
  });
  await t.test('reconciles the register once for an idempotent cash checkout', async () => {
    const counted = { counted: '258.00', clientId: randomUUID() };
    const path = `${scope}/cash-registers/shifts/${shift.id}/close`;
    type Close = Data<{ expected: string; received: string; counted: string; variance: string }>;
    const close = (status = 201, body = counted) => request<Close>(path, status, { token: owner, method: 'POST', body });
    const statement = (await close()).data;
    assert.equal(statement.received, '210.38');
    assert.equal(statement.expected, '260.38');
    assert.equal(statement.counted, '258.00');
    assert.equal(statement.variance, '-2.38');
    assert.deepEqual((await close()).data, statement);
    await close(409, { ...counted, counted: '260.38' });
    const openShifts = await request<Data<{ items: Array<{ id: string }> }>>(
      `${scope}/cash-registers/shifts?branchId=${branch.id}&active=true&mine=true`, 200, { token: owner });
    assert.ok(openShifts.data.items.every(({ id }) => id !== shift.id));
    const previousClosings = await request<Data<{ total: number }>>(
      `${scope}/cash-registers/shifts?branchId=${branch.id}&closedOn=2000-01-01`, 200, { token: owner });
    assert.equal(previousClosings.data.total, 0);
    await request(`/businesses/${cashierScope.id}/cash-registers/shifts/${shift.id}/close`, 404, {
      token: cashier, method: 'POST', body: counted,
    });
  });
  await t.test('posts and reverses exact drawer transfers and serializes competing withdrawals and closing', async () => {
    const { data: testBusiness } = await request<Data<Scope>>('/businesses', 201, {
      token: owner, method: 'POST', body: { name: `Drawer transfer ${randomUUID()}`, category: 'Retail' },
    });
    const site = testBusiness.branches[0];
    assert.ok(site);
    const basePath = `/businesses/${testBusiness.id}`;
    const registers = `${basePath}/cash-registers/shifts`;
    const { data: drawer } = await request<Data<{ id: string }>>(registers, 201, { token: owner, method: 'POST',
      body: { branchId: site.id, label: 'Transfer drawer', opening: '50.00', clientId: randomUUID() } });
    const path = `${registers}/${drawer.id}/transfers`;
    type Transfer = { id: string; amount: string; direction: string; reversesId: string | null; reversed: boolean };
    const post = (path: string, body: unknown, status = 201) => request<Data<Transfer>>(path, status, { token: owner, method: 'POST', body });
    const send = (path: string, body: unknown) => fetch(base + path, { method: 'POST',
      headers: { Authorization: `Bearer ${owner}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const incoming = { direction: 'in', amount: '20.25', reason: 'Reserve float', clientId: randomUUID() };
    const [first, retry] = await Promise.all([post(path, incoming), post(path, incoming)]);
    assert.deepEqual(first, retry);
    await post(path, { ...incoming, amount: '20.26' }, 409);
    await post(path, { ...incoming, amount: '0', clientId: randomUUID() }, 400);
    await request(path, 401);
    await request(path, 404, { token: cashier });
    await request(`/businesses/${cashierScope.id}/cash-registers/shifts/${drawer.id}/transfers`, 404, { token: cashier });
    await assert.rejects(database.asBusiness(ownerProfile.id, testBusiness.id, (client) => client.query(
      'UPDATE cash_register_transfers SET reason = $1 WHERE id = $2', ['Altered', first.data.id])), { code: '42501' });
    const outgoing = { direction: 'out', amount: '9.25', reason: 'Reserve drop', clientId: randomUUID() };
    const { data: removed } = await post(path, outgoing);
    const reversalPath = `${path}/${removed.id}/reverse`;
    const reversal = { reason: 'Drop cancelled', clientId: randomUUID() };
    const reversed = await post(reversalPath, reversal);
    assert.deepEqual([reversed.data.reversesId, reversed.data.direction, reversed.data.amount], [removed.id, 'in', '9.25']);
    assert.deepEqual(await post(reversalPath, reversal), reversed);
    await post(reversalPath, { ...reversal, clientId: randomUUID() }, 409);
    await post(`${path}/${reversed.data.id}/reverse`, { ...reversal, clientId: randomUUID() }, 409);

    const withdrawals = await Promise.all([1, 2].map((sequence) => send(path,
      { direction: 'out', amount: '50.00', reason: `Drop ${sequence}`, clientId: randomUUID() })));
    assert.deepEqual(withdrawals.map(({ status }) => status).sort(), [201, 409]);
    const history = await request<Data<{ total: number; items: Transfer[] }>>(`${path}?limit=2&page=2`, 200, { token: owner });
    assert.equal(history.data.total, 4);
    assert.ok(history.data.items.some(({ id, reversed }) => id === removed.id && reversed));

    const balances = await database.asBusiness(ownerProfile.id, testBusiness.id, async (client) => (await client.query(`
      SELECT a.code, sum(l.debit_minor)::text AS debit, sum(l.credit_minor)::text AS credit
      FROM journal_entries j JOIN journal_entry_lines l ON (j.business_id, j.id) = (l.business_id, l.journal_entry_id)
      JOIN chart_of_accounts a ON (l.business_id, l.account_id) = (a.business_id, a.id)
      WHERE j.business_id = $1 AND j.source_register_transfer_id IS NOT NULL GROUP BY a.code ORDER BY a.code`, [testBusiness.id])).rows);
    assert.deepEqual(balances, [{ code: '1000', debit: '2950', credit: '5925' }, { code: '1005', debit: '5925', credit: '2950' }]);
    const closing = await request<Data<{ expected: string; variance: string; cashIn: string; cashOut: string }>>(`${registers}/${drawer.id}/close`, 201,
      { token: owner, method: 'POST', body: { counted: '20.25', clientId: randomUUID() } });
    const { expected, variance, cashIn, cashOut } = closing.data;
    assert.deepEqual({ expected, variance, cashIn, cashOut }, { expected: '20.25', variance: '0.00', cashIn: '29.50', cashOut: '59.25' });
    await post(path, { ...incoming, clientId: randomUUID() }, 409);
    assert.equal((await post(path, incoming)).data.id, first.data.id);

    const { data: second } = await request<Data<{ id: string }>>(registers, 201, { token: owner, method: 'POST',
      body: { branchId: site.id, label: 'Second drawer', opening: '50.00', clientId: randomUUID() } });
    const [racingTransfer, racingClose] = await Promise.all([
      send(`${registers}/${second.id}/transfers`, { ...incoming, clientId: randomUUID() }),
      request<Data<{ expected: string }>>(`${registers}/${second.id}/close`, 201,
        { token: owner, method: 'POST', body: { counted: '50.00', clientId: randomUUID() } }),
    ]);
    assert.ok(racingTransfer.status === 201 || racingTransfer.status === 409);
    assert.equal(racingClose.data.expected, racingTransfer.ok ? '70.25' : '50.00');
  });
  await t.test('reconciles a branch reserve against posted drawer movements and rejects stale physical counts', async () => {
    const { data: target } = await request<Data<Scope>>('/businesses', 201, { token: owner, method: 'POST',
      body: { name: `Reserve test ${randomUUID()}`, category: 'Retail' } });
    const site = target.branches[0];
    assert.ok(site);
    const fixture = new Client({ connectionString: localUrl('DATABASE_MIGRATION_URL') });
    await fixture.connect();
    const other = await (async () => {
      try {
        const { rows: [branch] } = await fixture.query<{ id: string }>(`INSERT INTO pos.branches (business_id, name, code)
          VALUES ($1, 'Second site', 'SECOND') RETURNING id`, [target.id]);
        assert.ok(branch);
        await fixture.query(`INSERT INTO pos.business_memberships (business_id, user_id, role_id)
          SELECT business_id, $2, id FROM pos.roles WHERE business_id = $1 AND name = 'Cashier'`, [target.id, cashierProfile.id]);
        return branch;
      } finally {
        await fixture.end();
      }
    })();
    const basePath = `/businesses/${target.id}`;
    const reserve = `${basePath}/cash-reserves/${site.id}`;
    const registers = `${basePath}/cash-registers/shifts`;
    type Balance = { opening: string | null; received: string | null; issued: string | null; expected: string | null };
    type Count = Balance & { id: string; previousCountId: string | null; counted: string; variance: string | null; reason: string | null };
    type Current = Balance & { revision: string; openingCountId: string | null };
    const report = async (path = reserve) => (await request<Data<{ current: Current; items: Count[]; total: number }>>(path, 200, { token: owner })).data;
    const post = <T>(path: string, body: object, status = 201, token = owner) =>
      request<Data<T>>(path, status, { token, method: 'POST', body });
    const drawer = async (branchId: string, token: string) => (await post<{ id: string }>(registers,
      { branchId, label: 'Reserve test drawer', opening: '50.00', clientId: randomUUID() }, 201, token)).data;
    const shift = await drawer(site.id, cashier);
    const movements = `${registers}/${shift.id}/transfers`;
    const transfer = (direction: 'out' | 'in', amount: string, reason: string) => post<{ id: string }>(movements,
      { direction, amount, reason, clientId: randomUUID() }, 201, cashier);
    const initial = await report();
    assert.equal(initial.current.openingCountId, null);
    await request(reserve, 403, { token: cashier });
    await post(`${reserve}/counts`, { counted: '100.00', expectedRevision: initial.current.revision, clientId: randomUUID() }, 403, cashier);
    const oldTransfer = await transfer('out', '1.00', 'Before opening count');
    const openingRequest = { counted: '100.00', expectedRevision: initial.current.revision, clientId: randomUUID() };
    await post(`${reserve}/counts`, openingRequest, 409);
    openingRequest.expectedRevision = (await report()).current.revision;
    const { data: opening } = await post<Count>(`${reserve}/counts`, openingRequest);
    assert.deepEqual([opening.previousCountId, opening.counted, opening.expected, opening.variance], [null, '100.00', null, null]);
    assert.deepEqual((await post<Count>(`${reserve}/counts`, openingRequest)).data, opening);
    await post(`${reserve}/counts`, { ...openingRequest, counted: '100.01' }, 409);
    const period = `${reserve}/counts/${opening.id}/movements`;
    const rows = async () => (await request<Data<{ items: { id: string; reversesId: string | null }[] }>>(period, 200, { token: owner })).data.items;
    const beforeReversal = (await report()).current;
    const cancelled = await transfer('out', '8.25', 'Cancelled drop');
    const reversal = await post<{ id: string }>(`${movements}/${cancelled.data.id}/reverse`, { reason: 'Drop returned', clientId: randomUUID() }, 201, cashier);
    assert.equal((await report()).current.expected, beforeReversal.expected);
    await post(`${reserve}/counts`, { counted: '100.00', expectedRevision: beforeReversal.revision, clientId: randomUUID() }, 409);
    await transfer('in', '20.25', 'Float issued');
    await transfer('out', '10.50', 'Cash drop');
    const current = (await report()).current;

    const otherShift = await drawer(other.id, owner);
    await post(`${registers}/${otherShift.id}/transfers`, { direction: 'out', amount: '5.00', reason: 'Other branch', clientId: randomUUID() });
    assert.deepEqual((await report()).current, current);
    await request(`${basePath}/cash-reserves/${other.id}/counts/${opening.id}/movements`, 404, { token: owner });
    assert.deepEqual([current.opening, current.received, current.issued, current.expected], ['100.00', '18.75', '28.50', '90.25']);
    const observed = await rows();
    assert.equal(observed.length, 4);
    assert.ok(observed.some(({ id, reversesId }) => id === reversal.data.id && reversesId === cancelled.data.id));
    assert.ok(observed.every(({ id }) => id !== oldTransfer.data.id));

    const journalCount = () => database.asBusiness(ownerProfile.id, target.id, async (client) =>
      (await client.query('SELECT id FROM journal_entries WHERE business_id = $1', [target.id])).rowCount);
    const beforeCount = await journalCount();
    const counted = { counted: '90.20', expectedRevision: current.revision, clientId: randomUUID() };
    await post(`${reserve}/counts`, counted, 400);
    const body = { ...counted, reason: 'Counted five cents short' };
    const [closed, retried] = await Promise.all([post<Count>(`${reserve}/counts`, body), post<Count>(`${reserve}/counts`, body)]);
    assert.deepEqual(closed, retried);
    assert.deepEqual([closed.data.previousCountId, closed.data.expected, closed.data.counted, closed.data.variance, closed.data.reason],
      [opening.id, '90.25', '90.20', '-0.05', body.reason]);
    const second = await report(`${reserve}?page=2&limit=1`);
    assert.equal(second.total, 2);
    assert.equal(second.items[0]?.id, opening.id);
    assert.deepEqual([second.current.opening, second.current.received, second.current.issued, second.current.expected], ['90.20', '0.00', '0.00', '90.20']);
    assert.equal(await journalCount(), beforeCount);

    const racingCount = fetch(`${base}${reserve}/counts`, { method: 'POST', headers: { Authorization: `Bearer ${owner}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ counted: '90.20', expectedRevision: second.current.revision, clientId: randomUUID() }) });
    const [result, received] = await Promise.all([racingCount, transfer('out', '1.05', 'Concurrent drop')]);
    assert.ok(result.status === 201 || result.status === 409);
    assert.equal((await report()).current.expected, '91.25');
    assert.ok((await rows()).every(({ id }) => id !== received.data.id));
    assert.equal((await report()).total, result.ok ? 3 : 2);
  });
  await t.test('posts exact manual journals and reverses them once without changing closed periods', async () => {
    const { data: target } = await request<Data<Scope>>('/businesses', 201, { token: owner, method: 'POST',
      body: { name: `Manual postings ${randomUUID()}`, category: 'Retail' } });
    const accountBase = `/businesses/${target.id}/accounting`;
    const journals = `${accountBase}/journals`;
    const days = await database.asBusiness(ownerProfile.id, target.id, async (client) => {
      const { rows: [row] } = await client.query<{ today: string; yesterday: string; earlier: string; tomorrow: string }>(`
        SELECT day::text AS today, (day - 1)::text AS yesterday, (day - 2)::text AS earlier, (day + 1)::text AS tomorrow
        FROM (SELECT (now() AT TIME ZONE time_zone)::date AS day FROM businesses WHERE id = $1) clock`, [target.id]);
      return row;
    });
    assert.ok(days);
    const lines = [
      { account: '1000', debit: '25.15', credit: '0.00' },
      { account: '5200', debit: '10.20', credit: '0.00' },
      { account: '3000', debit: '0.00', credit: '35.35' },
    ];
    const posting = { clientId: randomUUID(), postingDate: days.yesterday, description: 'Manual journal test', lines };
    const post = (body: object, status = 201, path = journals, token = owner) => request<Data<{ id: string }>>(path, status,
      { token, method: 'POST', body });
    await post(posting, 403, `/businesses/${cashierScope.id}/accounting/journals`, cashier);
    await post({ ...posting, lines: [{ ...lines[0], debit: '25.16' }, ...lines.slice(1)] }, 400);
    await post({ ...posting, lines: [{ ...lines[0], account: '1200' }, ...lines.slice(1)] }, 400);
    await post({ ...posting, lines: [{ ...lines[0], account: 'unknown' }, ...lines.slice(1)] }, 400);
    await post({ ...posting, postingDate: days.tomorrow }, 400);
    const [first, duplicate] = await Promise.all([post(posting), post({ ...posting, lines: [...lines].reverse() })]);
    assert.deepEqual(first, duplicate);
    await post({ ...posting, description: 'Different command' }, 409);

    const id = first.data.id;
    type ManualEntry = { id: string; source: string; debit: string; credit: string;
      lines: { code: string; debit: string; credit: string }[];
      manual: { postingDate: string; reversesId: string | null; reversedById: string | null } };
    const detail = async (id: string) => (await request<Data<ManualEntry>>(`${journals}/${id}`, 200, { token: owner })).data;
    const original = await detail(id);
    assert.deepEqual([original.source, original.debit, original.credit, original.manual.postingDate],
      ['manual_journal', '35.35', '35.35', days.yesterday]);
    assert.deepEqual(original.lines.map(({ code, debit, credit }) => ({ account: code, debit, credit })),
      [...lines].sort((left, right) => left.account.localeCompare(right.account)));
    await request(`${scope}/accounting/journals/${id}`, 404, { token: owner });
    const ledger = async (account: string) => (await request<Data<{ total: number; balance: string }>>(
      `${accountBase}/ledger?from=${days.yesterday}&through=${days.today}&account=${account}`, 200, { token: owner })).data;
    assert.equal((await ledger('1000')).balance, '25.15');
    assert.equal((await ledger('5200')).balance, '10.20');

    await request(`${accountBase}/periods/close`, 201, { token: owner, method: 'POST', body: { through: days.yesterday } });
    await post({ ...posting, clientId: randomUUID() }, 409);
    assert.deepEqual(await post(posting), first);
    const reversal = { clientId: randomUUID(), postingDate: days.today, reason: 'Correct journal posting' };
    const reversePath = `${journals}/${id}/reverse`;
    await post({ ...reversal, postingDate: days.earlier }, 400, reversePath);
    await post({ ...reversal, postingDate: days.yesterday }, 409, reversePath);
    await post(reversal, 404, `${scope}/accounting/journals/${id}/reverse`);

    const bodies = [reversal, { ...reversal, clientId: randomUUID() }];
    const results = await Promise.all(bodies.map((body) => fetch(base + reversePath, { method: 'POST',
      headers: { Authorization: `Bearer ${owner}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) })));
    assert.deepEqual(results.map(({ status }) => status).sort(), [201, 409]);
    const winner = results.findIndex(({ ok }) => ok);
    const saved = await results[winner]!.json() as Data<{ id: string }>;
    assert.deepEqual(await post(bodies[winner]!, 201, reversePath), saved);
    await post({ ...reversal, clientId: randomUUID() }, 409, `${journals}/${saved.data.id}/reverse`);
    const inverse = await detail(saved.data.id);
    assert.deepEqual([inverse.source, inverse.manual.reversesId, (await detail(id)).manual.reversedById],
      ['manual_journal_reversal', id, saved.data.id]);
    assert.deepEqual(inverse.lines.map(({ code, debit, credit }) => ({ code, debit, credit })),
      original.lines.map(({ code, debit, credit }) => ({ code, debit: credit, credit: debit })));
    assert.deepEqual([(await ledger('1000')).balance, (await ledger('5200')).balance], ['0.00', '0.00']);
    const report = await request<Data<{ profitAndLoss: { netIncome: string }; trialBalance: { balance: string } }>>(
      `${accountBase}/report?from=${days.yesterday}&through=${days.today}`, 200, { token: owner });
    assert.deepEqual([report.data.profitAndLoss.netIncome, report.data.trialBalance.balance], ['0.00', '0.00']);
  });
  await t.test('reconciles consecutive bank statements with exact matches and an audited reopen', async () => {
    const businessId = await database.asUser(ownerProfile.id, async (client) => {
      const { rows: [fixture] } = await client.query<{ id: string }>(
        "SELECT create_business($1, 'PK', 'PKR', 'Asia/Karachi', 'Retail', 'Main', 'Stock') AS id",
        [`Bank reconciliation ${randomUUID()}`]);
      assert.ok(fixture);
      return fixture.id;
    });
    const accountBase = `/businesses/${businessId}/accounting`;
    const bank = `${accountBase}/bank-reconciliation`;
    const days = await database.asBusiness(ownerProfile.id, businessId, async (client) => {
      const { rows: [row] } = await client.query<{ today: string; yesterday: string; tomorrow: string }>(`
        SELECT day::text AS today, (day - 1)::text AS yesterday, (day + 1)::text AS tomorrow
        FROM (SELECT (now() AT TIME ZONE time_zone)::date AS day FROM businesses WHERE id = $1) clock`, [businessId]);
      return row;
    });
    assert.ok(days);
    const get = async <T>(path: string, status = 200, token = owner) =>
      (await request<Data<T>>(path, status, { token })).data;
    const post = async (path: string, body: object, status = 201, token = owner) =>
      (await request<Data<{ id: string }>>(path, status, { token, method: 'POST', body })).data;
    const journal = (description: string, account: string, debit: string, credit: string) =>
      post(`${accountBase}/journals`, { clientId: randomUUID(), postingDate: days.yesterday, description, lines: [
        { account, debit, credit }, { account: '3000', debit: credit, credit: debit },
      ] });
    const receipt = await journal('Deposit', '1020', '10.30', '0');
    const withdrawal = await journal('Withdrawal', '1020', '0', '0.40');
    const cash = await journal('Cash receipt', '1000', '1', '0');
    const range = `from=${days.yesterday}&through=${days.today}`;
    type History = { revision: string; current: null | { id: string; nextFrom: string; ending: string }; total: number;
      items: Array<{ id: string; reopenReason: string | null; matchedCount: number; opening: string }> };
    type Movements = { items: Array<{ id: string; amount: string }>; total: number };
    const movements = (extra = '') => get<Movements>(`${bank}/movements?${range}${extra}`);
    assert.equal((await movements('&limit=1&page=3')).total, 2);
    assert.deepEqual(new Map((await movements()).items.map(({ id, amount }) => [id, amount])),
      new Map([[receipt.id, '10.30'], [withdrawal.id, '-0.40']]));
    await get(`${bank}/movements?${range}`, 404, cashier);
    await get(`/businesses/${cashierScope.id}/accounting/bank-reconciliation`, 403, cashier);

    const opening = { clientId: randomUUID(), revision: '0', first: { from: days.yesterday, opening: '-0.05' },
      through: days.yesterday, ending: '10.25', journalIds: [receipt.id] };
    await post(bank, { ...opening, journalIds: [receipt.id, receipt.id] }, 400);
    await post(bank, { ...opening, through: days.tomorrow }, 400);
    await post(bank, { ...opening, ending: '10.26' }, 400);
    await post(bank, { ...opening, journalIds: [cash.id] }, 409);
    await post(bank, { ...opening, journalIds: [randomUUID()] }, 409);
    const competitor = { ...opening, clientId: randomUUID() };
    const race = await Promise.all([opening, competitor].map((body) => fetch(base + bank, { method: 'POST',
      headers: { Authorization: `Bearer ${owner}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) })));
    assert.deepEqual(race.map(({ status }) => status).sort(), [201, 409]);
    const index = race.findIndex(({ ok }) => ok);
    const { data: saved } = await race[index]!.json() as Data<{ id: string }>;
    const winningCommand = index === 0 ? opening : competitor;
    assert.deepEqual(await post(bank, winningCommand), saved);
    await post(bank, { ...winningCommand, ending: '10.26' }, 409);
    assert.deepEqual((await movements()).items.map(({ id }) => id), [withdrawal.id]);
    const first = await get<History>(bank);
    assert.equal(first.items[0]?.opening, '-0.05');
    assert.deepEqual([first.revision, first.current?.nextFrom, first.current?.ending], ['1', days.today, '10.25']);

    const next = { clientId: randomUUID(), revision: first.revision, through: days.today, ending: '9.85', journalIds: [withdrawal.id] };
    await post(bank, { ...next, journalIds: [receipt.id, withdrawal.id] }, 409);
    const second = await post(bank, next);
    assert.equal((await movements()).total, 0);
    const reopen = { clientId: randomUUID(), reason: 'Bank moved the withdrawal to the next statement' };
    await post(`${bank}/${saved.id}/reopen`, reopen, 409);
    await get(`${scope}/accounting/bank-reconciliation/${second.id}/matches`, 404);
    assert.deepEqual(await post(`${bank}/${second.id}/reopen`, reopen), second);
    assert.deepEqual(await post(`${bank}/${second.id}/reopen`, reopen), second);
    await post(`${bank}/${second.id}/reopen`, { ...reopen, reason: 'Changed replay' }, 409);
    await post(bank, { ...next, clientId: randomUUID() }, 409);
    assert.equal((await get<Movements>(`${bank}/${second.id}/matches`)).items[0]?.amount, '-0.40');
    const reopened = await get<History>(`${bank}?limit=1`);
    assert.deepEqual([reopened.revision, reopened.current?.id, reopened.total, reopened.items[0]?.reopenReason],
      ['3', saved.id, 2, reopen.reason]);
    assert.deepEqual((await movements()).items.map(({ id }) => id), [withdrawal.id]);
    const ledger = await get<{ total: number; balance: string }>(`${accountBase}/ledger?${range}&account=1020`);
    assert.deepEqual([ledger.total, ledger.balance], [2, '9.90']);
  });
  await t.test('reconciles statements to postings and enforces completed period closes', async () => {
    const days = await database.asBusiness(ownerProfile.id, business.id, async (client) => {
      const { rows: [result] } = await client.query<{ today: string; yesterday: string; earlier: string }>(`
        SELECT local_day::text AS today, (local_day - 1)::text AS yesterday, (local_day - 2)::text AS earlier
        FROM (SELECT (now() AT TIME ZONE time_zone)::date AS local_day FROM businesses WHERE id = $1) dates
      `, [business.id]);
      return result;
    });
    assert.ok(days);
    const filters = `?from=${days.today}&through=${days.today}`;
    const report = await request<Data<{
      trialBalance: { balance: string; debit: string; credit: string };
      profitAndLoss: { netIncome: string };
      balanceSheet: { assets: string; liabilitiesAndEquity: string };
    }>>(`${scope}/accounting/report${filters}`, 200, { token: owner });
    assert.equal(report.data.trialBalance.balance, '0.00');
    assert.equal(report.data.trialBalance.debit, report.data.trialBalance.credit);
    assert.equal(report.data.profitAndLoss.netIncome, '90.36');
    assert.equal(report.data.balanceSheet.assets, '290.39');
    assert.equal(report.data.balanceSheet.assets, report.data.balanceSheet.liabilitiesAndEquity);
    await request(`/businesses/${cashierScope.id}/accounting/report${filters}`, 403, { token: cashier });
    await request(`/businesses/${cashierScope.id}/accounting/periods/close`, 403, {
      token: cashier, method: 'POST', body: { through: days.yesterday },
    });
    const close = (through: string, status: number) => request(`${scope}/accounting/periods/close`, status, {
      token: owner, method: 'POST', body: { through },
    });
    await close(days.today, 409);
    await close(days.yesterday, 201);
    await close(days.yesterday, 201);
    await close(days.earlier, 409);
    const history = await request<Data<Array<{ through: string }>>>(`${scope}/accounting/periods`, 200, { token: owner });
    assert.deepEqual(history.data.map(({ through }) => through), [days.yesterday]);
    await assert.rejects(database.asBusiness(ownerProfile.id, business.id, (client) => client.query(`
      INSERT INTO journal_entries (business_id, source_inventory_movement_id, description, created_by, created_at)
      SELECT id, $2, 'Backdated posting', $3, $4::date::timestamp AT TIME ZONE time_zone
      FROM businesses WHERE id = $1
    `, [business.id, stock.id, ownerProfile.id, days.yesterday])), { code: 'P0401' });
  });
  await t.test('posts a credit sale, collects it in part, and restores the balance through a reversal', async () => {
    const post = <T>(url: string, body: unknown, status = 201) => request<Data<T>>(scope + url, status, { token: owner, method: 'POST', body });
    const creditProduct = (await post<{ id: string }>('/products', { name: 'Credit item', sku: 'CREDIT', price: '50.00', cost: '15.00' })).data;
    const customer = (await post<{ id: string }>('/customers', { name: 'Credit customer', phone: null, email: null, address: null, taxNumber: null, notes: null })).data;
    await post('/inventory/receipts', { clientId: randomUUID(), warehouseId: warehouse.id, productId: creditProduct.id, quantity: '1' });
    const body = { clientId: randomUUID(), branchId: branch.id, warehouseId: warehouse.id, customerId: customer.id,
      items: [{ productId: creditProduct.id, quantity: '1', unitPrice: '50.00' }], payment: { method: 'on_account', amount: '50.00' } };
    await post('/sales', { ...body, customerId: undefined }, 400);
    const credit = (await post<{ id: string }>('/sales', body)).data;
    assert.equal((await post<{ id: string }>('/sales', body)).data.id, credit.id);
    const receivable = '/receivables/sales/' + credit.id;
    const balance = async () => (await request<Data<{ balance: string }>>(scope + receivable, 200, { token: owner })).data.balance;
    assert.equal(await balance(), '50.00');
    await post(receivable + '/payments', { clientId: randomUUID(), amount: '60.00', method: 'cash' }, 409);
    const settlement = { clientId: randomUUID(), amount: '15.25', method: 'bank_transfer', reference: 'CREDIT-PAY-1' };
    const payment = (await post<{ id: string }>(receivable + '/payments', settlement)).data;
    assert.equal((await post<{ id: string }>(receivable + '/payments', settlement)).data.id, payment.id);
    assert.equal(await balance(), '34.75');
    const creditDay = await database.asBusiness(ownerProfile.id, business.id, async (client) => {
      const { rows: [row] } = await client.query<{ day: string }>(`
        SELECT (s.created_at AT TIME ZONE b.time_zone)::date::text AS day
        FROM sales s JOIN businesses b ON b.id = s.business_id WHERE (s.business_id, s.id) = ($1, $2)
      `, [business.id, credit.id]);
      return row?.day;
    });
    assert.ok(creditDay);
    const tenders = async () => (await request<Data<PaymentReport>>(
      `${scope}/reports/payment-methods?from=${creditDay}&through=${creditDay}&branchId=${branch.id}`, 200, { token: owner })).data.items;
    const afterCollection = await tenders();
    assert.deepEqual(afterCollection.find(({ method }) => method === 'on_account'),
      { method: 'on_account', sales: '50.00', returns: '0.00', net: '50.00' });
    assert.ok(afterCollection.every(({ method }) => method !== 'bank_transfer'));
    const returnPath = '/sale-returns/sales/' + credit.id;
    const refund = { clientId: randomUUID(), reason: 'Returned credit sale', refunds: [] };
    await post(returnPath, refund, 409);
    await post('/receivables/payments/' + payment.id + '/reverse', { clientId: randomUUID(), note: 'Reversed bank transfer' });
    assert.equal(await balance(), '50.00');
    const returned = (await post<{ id: string; total: string }>(returnPath, refund)).data;
    assert.equal(returned.total, '50.00');
    assert.equal((await post<{ id: string }>(returnPath, refund)).data.id, returned.id);
    assert.equal(await balance(), '0.00');
    assert.deepEqual((await tenders()).find(({ method }) => method === 'on_account'),
      { method: 'on_account', sales: '50.00', returns: '50.00', net: '0.00' });
    const receivables = await database.asBusiness(ownerProfile.id, business.id, async (client) => {
      const { rows: [result] } = await client.query<{ total: string }>(`
        SELECT sum(debit_minor - credit_minor)::text AS total FROM journal_entry_lines l
        JOIN chart_of_accounts a ON (a.business_id, a.id) = (l.business_id, l.account_id)
        WHERE a.business_id = $1 AND a.code = '1100'
      `, [business.id]);
      return result?.total;
    });
    assert.equal(receivables, '0');
  });
  await t.test('binds cash commands to approved browsers and retains manager resolutions', async (deviceTest) => {
    if (!process.env.POS_OFFLINE_SIGNING_KEY) { deviceTest.skip('Set the isolated offline signing key.'); return; }
    const keys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const device = { id: randomUUID(), label: 'Integration browser',
      publicKey: keys.publicKey.export({ format: 'der', type: 'spki' }).toString('base64') };
    const checkoutSite = cashierScope.branches[0]?.warehouses[0];
    assert.ok(checkoutSite);
    const staffPath = `/businesses/${cashierScope.id}/offline-sync`;
    await request(staffPath + '/devices', 201, { token: cashier, method: 'POST', body: device });
    const deviceRequest = { deviceId: device.id, warehouseId: checkoutSite.id };
    await request(staffPath + '/prepare', 409, { token: cashier, method: 'POST', body: deviceRequest });
    await request(staffPath + '/devices/' + device.id, 403, { token: cashier, method: 'PUT', body: { approve: true } });
    await request(staffPath + '/devices/' + device.id, 200, { token: owner, method: 'PUT', body: { approve: true } });
    const staffLease = await request<Data<SignedGrant>>(staffPath + '/prepare', 201, { token: cashier, method: 'POST', body: deviceRequest });
    assert.ok(verify('sha256', Buffer.from(staffLease.data.payload), {
      key: createPublicKey({ key: Buffer.from(staffLease.data.publicKey, 'base64'), format: 'der', type: 'spki' }), dsaEncoding: 'ieee-p1363',
    }, Buffer.from(staffLease.data.signature, 'base64')));
    assert.equal('cost' in JSON.parse(staffLease.data.payload).catalog[0], false);

    const product = (await request<Data<{ id: string }>>(scope + '/products', 201, {
      token: owner, method: 'POST', body: { name: 'Offline item', sku: 'OFFLINE', price: '5.00' },
    })).data;
    await request(scope + '/inventory/receipts', 201, { token: owner, method: 'POST',
      body: { clientId: randomUUID(), warehouseId: warehouse.id, productId: product.id, quantity: '2' } });
    const sync = scope + '/offline-sync';
    await request(sync + '/devices', 201, { token: owner, method: 'POST', body: device });
    const { data: signed } = await request<Data<SignedGrant>>(sync + '/prepare', 201,
      { token: owner, method: 'POST', body: { deviceId: device.id, warehouseId: warehouse.id } });
    const { id: leaseId, issuedAt } = JSON.parse(signed.payload);
    const cmd = { clientId: randomUUID(), branchId: branch.id, warehouseId: warehouse.id,
      items: [{ productId: product.id, quantity: '1', unitPrice: '5.00' }], payment: { method: 'cash', amount: '5.00' } };
    const withProof = (command: typeof cmd) => {
      const proof = { leaseId, signedAt: new Date(Math.max(Date.now(), Date.parse(issuedAt) + 1)).toISOString() };
      const signature = sign('sha256', Buffer.from(offlineSalePayload(business.id, proof, command, '5.00')),
        { key: keys.privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64');
      return { ...command, offline: { ...proof, signature } };
    };
    const first = withProof(cmd);
    const post = <T>(body: unknown, status: number) => request<T>(scope + '/sales', status, { token: owner, method: 'POST', body });
    assert.equal((await post<{ error: { code: string } }>({ ...first, items: [{ ...cmd.items[0], quantity: '2' }] }, 409)).error.code, 'OFFLINE_SIGNATURE_INVALID');
    const accepted = await post<Data<{ id: string }>>(first, 201);
    await request(sync + '/devices/' + device.id, 200, { token: owner, method: 'PUT', body: { approve: false } });
    assert.equal((await post<Data<{ id: string }>>(first, 201)).data.id, accepted.data.id);
    const rejected = withProof({ ...cmd, clientId: randomUUID() });
    assert.equal((await post<{ error: { code: string } }>(rejected, 409)).error.code, 'OFFLINE_LEASE_UNAVAILABLE');
    await request(sync + '/conflicts', 201, { token: owner, method: 'POST',
      body: { clientId: rejected.clientId, total: '5.00', reason: 'Expired or revoked lease' } });
    await request(sync + '/conflicts/' + rejected.clientId, 200, { token: owner, method: 'PUT',
      body: { resolution: 'Customer cash returned' } });
    const onlineAttempt = { ...cmd, clientId: rejected.clientId };
    assert.equal((await post<{ error: { code: string } }>(onlineAttempt, 409)).error.code, 'SALE_REVIEWED');
  });
  const lastUnit = { ...sale, items: [{ productId: created.id, quantity: '1', unitPrice: product.price }], payment: { method: 'cash', amount: product.price } };
  const concurrentResults = await Promise.all(Array.from({ length: 2 }, () => fetch(`${base}${scope}/sales`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${owner}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...lastUnit, clientId: randomUUID() }),
  })));
  assert.deepEqual(concurrentResults.map(({ status }) => status).sort(), [201, 409]);
  const { data: soldOut } = await request<Data<{ stock: string }>>(productPath, 200, { token: owner });
  assert.equal(soldOut.stock, '0.000');
  await request(`${scope}/sales/${original.data.id}`, 200, { token: owner });
  await request(`${scope}/sales`, 200, { token: owner });
  await request(`${scope}/catalog`, 200, { token: owner });
  const archived = await request<Data<{ status: string }>>(`${productPath}?version=${edited.version}`, 200, { token: owner, method: 'DELETE' });
  assert.equal(archived.data.status, 'archived');

  await t.test('records and reconciles external tenders with isolated, idempotent references', async () => {
    const { data: secondProduct } = await request<Data<{ id: string }>>(`${scope}/products`, 201, {
      token: owner, method: 'POST', body: { ...product, sku: 'TENDER-TEST' },
    });
    await request(`${scope}/inventory/receipts`, 201, { token: owner, method: 'POST',
      body: { ...stockCommand, productId: secondProduct.id, clientId: randomUUID(), quantity: '3' } });
    const { data: customer } = await request<Data<{ id: string }>>(`${scope}/customers`, 201, {
      token: owner, method: 'POST', body: { name: 'Tender test customer' },
    });
    const cashierCustomers = `/businesses/${cashierScope.id}/customers`;
    await request(cashierCustomers, 403, { token: cashier, method: 'POST', body: { name: 'Forbidden customer' } });
    await request(`${cashierCustomers}/${customer.id}`, 404, { token: owner });
    const cardPayment = { method: 'card', amount: '140.25', reference: 'external-001' };
    const cardSale = {
      ...lastUnit, clientId: randomUUID(), customerId: customer.id,
      items: [{ ...lastUnit.items[0], productId: secondProduct.id }], payment: cardPayment,
    };
    type TenderReceipt = Data<{ id: string; number: string; payment: typeof cardPayment; customerName: string }>;
    const checkout = (body: unknown, status = 201, token = owner) =>
      request<TenderReceipt>(`${scope}/sales`, status, { token, method: 'POST', body });

    await checkout(cardSale, 404, cashier);
    await checkout({ ...cardSale, payment: { method: 'card', amount: cardPayment.amount } }, 400);
    await checkout({ ...cardSale, payment: { ...cardPayment, method: 'cash' } }, 400);
    await checkout({ ...cardSale, payment: { ...cardPayment, amount: '1.00' } }, 400);
    const cardResults = await Promise.all([checkout(cardSale), checkout({
      ...cardSale, payment: { ...cardPayment, amount: '0140.25', reference: ' external-001 ' },
    })]);
    const cardReceipt = cardResults[0].data;
    assert.deepEqual(cardResults[1].data, cardReceipt);
    assert.deepEqual(cardReceipt.payment, cardPayment);
    assert.equal(cardReceipt.customerName, 'Tender test customer');
    await checkout({ ...cardSale, payment: { ...cardPayment, reference: 'different' } }, 409);
    await checkout({ ...cardSale, payment: { ...cardPayment, method: 'bank_transfer' } }, 409);
    const duplicate = await request<{ error: { code: string } }>(`${scope}/sales`, 409, {
      token: owner, method: 'POST', body: { ...cardSale, clientId: randomUUID() },
    });
    assert.equal(duplicate.error.code, 'PAYMENT_REFERENCE_USED');
    const bankPayment = { ...cardPayment, method: 'bank_transfer' };
    const bankReceipt = (await checkout({ ...cardSale, clientId: randomUUID(), payment: bankPayment })).data;
    assert.deepEqual(bankReceipt.payment, bankPayment);
    assert.equal(Number(bankReceipt.number.split('-').at(-1)), Number(cardReceipt.number.split('-').at(-1)) + 1);
    assert.deepEqual((await request<TenderReceipt>(`${scope}/sales/${bankReceipt.id}`, 200, { token: owner })).data, bankReceipt);
    const history = await request<Data<{ total: number }>>(`${scope}/sales?customerId=${customer.id}`, 200, { token: owner });
    assert.equal(history.data.total, 2);
    const remaining = await request<Data<{ stock: string }>>(`${scope}/products/${secondProduct.id}`, 200, { token: owner });
    assert.equal(remaining.data.stock, '1.000');

    const tenderPostings = await database.asBusiness(ownerProfile.id, business.id, async (client) => {
      const { rows } = await client.query(`
        SELECT account.code, line.debit_minor AS debit, line.credit_minor AS credit, payment.method
        FROM journal_entries AS entry
        JOIN journal_entry_lines AS line ON (line.business_id, line.journal_entry_id) = (entry.business_id, entry.id)
        JOIN chart_of_accounts AS account ON (account.business_id, account.id) = (line.business_id, line.account_id)
        JOIN sale_payments AS payment ON (payment.business_id, payment.sale_id) = (entry.business_id, entry.source_sale_id)
        WHERE entry.business_id = $1 AND entry.source_sale_id = ANY($2::uuid[])
        ORDER BY payment.method, account.code
      `, [business.id, [cardReceipt.id, bankReceipt.id]]);
      return rows;
    });
    assert.deepEqual(tenderPostings, [['bank_transfer', '1020'], ['card', '1010']].flatMap(([method, code]) => [
      { method, code, debit: '14025', credit: '0' }, { method, code: '1200', debit: '0', credit: '8001' },
      { method, code: '4000', debit: '0', credit: '14025' }, { method, code: '5000', debit: '8001', credit: '0' },
    ]));

    await assert.rejects(database.asBusiness(ownerProfile.id, business.id, (client) => client.query(`
      INSERT INTO journal_entry_lines (business_id, journal_entry_id, account_id, debit_minor, credit_minor)
      SELECT $1, entry.id, account.id, CASE WHEN account.code = '1000' THEN 1 ELSE 0 END,
        CASE WHEN account.code = '4000' THEN 1 ELSE 0 END
      FROM journal_entries AS entry JOIN chart_of_accounts AS account ON account.business_id = entry.business_id
      WHERE entry.business_id = $1 AND entry.source_sale_id = $2 AND account.code IN ('1000', '4000')
    `, [business.id, cardReceipt.id])), /does not match the sale tender/);
  });

  await t.test('reconciles a fractional sale, discount, tax, payment and dashboard revenue', async () => {
    const taxPath = `${scope}/checkout-tax`;
    const taxChange = { taxRateBps: 825, expectedTaxRateBps: 0 };
    const setTax = (taxRateBps: number, expectedTaxRateBps: number, status = 200) =>
      request<Data<{ taxRateBps: number }>>(taxPath, status, { token: owner, method: 'PUT', body: { taxRateBps, expectedTaxRateBps } });
    await request(`/businesses/${cashierScope.id}/checkout-tax`, 403, { token: cashier, method: 'PUT', body: taxChange });
    await request(taxPath, 404, { token: cashier, method: 'PUT', body: taxChange });
    await setTax(10_001, 0, 400);
    assert.equal((await setTax(825, 0)).data.taxRateBps, 825);
    await setTax(0, 0, 409);
    const profile = await request<Data<{ businesses: Array<{ id: string; taxRateBps: number }> }>>('/me', 200, { token: owner });
    assert.equal(profile.data.businesses.find(({ id }) => id === business.id)?.taxRateBps, 825);

    const { data: taxableProduct } = await request<Data<{ id: string }>>(`${scope}/products`, 201, {
      token: owner, method: 'POST', body: { ...product, sku: 'PRICING-TEST' },
    });
    await request(`${scope}/inventory/receipts`, 201, { token: owner, method: 'POST',
      body: { ...stockCommand, productId: taxableProduct.id, clientId: randomUUID(), quantity: '2.5' } });

    const command = {
      ...lastUnit, clientId: randomUUID(), taxRateBps: 825, discount: '0.13',
      items: [{ ...lastUnit.items[0], productId: taxableProduct.id, quantity: '0.5' }],
      payment: { method: 'cash', amount: '75.78' },
    };
    await request(`/businesses/${cashierScope.id}/sales`, 403, { token: cashier, method: 'POST', body: command });
    type PricedReceipt = Data<{ id: string; subtotal: string; discount: string; tax: string; taxRateBps: number; total: string }>;
    const checkout = (body: unknown, status = 201) =>
      request<PricedReceipt>(`${scope}/sales`, status, { token: owner, method: 'POST', body });
    await checkout({ ...command, taxRateBps: undefined }, 409);
    await checkout({ ...command, discount: '70.13' }, 400);
    await checkout({ ...command, payment: { method: 'cash', amount: '75.77' } }, 400);
    const before = await request<Data<typeof dashboard>>(`${scope}/dashboard?days=7`, 200, { token: owner });
    const { data: receipt } = await checkout(command);
    assert.equal(receipt.subtotal, '70.13');
    assert.equal(receipt.discount, '0.13');
    assert.equal(receipt.taxRateBps, 825);
    assert.equal(receipt.tax, '5.78');
    assert.equal(receipt.total, '75.78');
    const after = await request<Data<typeof dashboard>>(`${scope}/dashboard?days=7`, 200, { token: owner });
    assert.equal(BigInt(after.data.metrics.revenue.replace('.', '')) - BigInt(before.data.metrics.revenue.replace('.', '')), 7_000n);
    assert.equal(after.data.metrics.salesCount, before.data.metrics.salesCount + 1);

    const postings = await database.asBusiness(ownerProfile.id, business.id, async (client) => (await client.query(`
      SELECT account.code, line.debit_minor AS debit, line.credit_minor AS credit
      FROM journal_entries AS entry
      JOIN journal_entry_lines AS line ON (entry.business_id, entry.id) = (line.business_id, line.journal_entry_id)
      JOIN chart_of_accounts AS account ON (account.business_id, account.id) = (line.business_id, line.account_id)
      WHERE entry.business_id = $1 AND entry.source_sale_id = $2 ORDER BY account.code
    `, [business.id, receipt.id])).rows);
    assert.deepEqual(postings, [
      { code: '1000', debit: '7578', credit: '0' }, { code: '1200', debit: '0', credit: '4001' },
      { code: '2100', debit: '0', credit: '578' }, { code: '4000', debit: '0', credit: '7000' },
      { code: '5000', debit: '4001', credit: '0' },
    ]);
    await assert.rejects(database.asBusiness(ownerProfile.id, business.id, (client) => client.query(`
      INSERT INTO journal_entry_lines (business_id, journal_entry_id, account_id, debit_minor, credit_minor)
      SELECT $1, entry.id, account.id, CASE WHEN account.code = '4000' THEN 1 ELSE 0 END,
        CASE WHEN account.code = '2100' THEN 1 ELSE 0 END
      FROM journal_entries AS entry JOIN chart_of_accounts AS account ON account.business_id = entry.business_id
      WHERE entry.business_id = $1 AND entry.source_sale_id = $2 AND account.code IN ('4000', '2100')
    `, [business.id, receipt.id])), /does not match sale revenue and tax/);

    assert.equal((await setTax(0, 825)).data.taxRateBps, 0);
    const replay = await checkout({ ...command, discount: '00.13' });
    assert.deepEqual(replay.data, receipt);
    assert.equal((await checkout({ ...sale, discount: '0.00', taxRateBps: 0 })).data.id, original.data.id);
    const { payment, ...legacySale } = sale;
    const arrayReplay = await checkout({ ...legacySale, payments: [payment] });
    assert.equal(arrayReplay.data.id, original.data.id);
    await checkout({ ...command, discount: '0.14' }, 409);
    await checkout({ ...command, taxRateBps: 0 }, 409);
    const remaining = await request<Data<{ stock: string }>>(`${scope}/products/${taxableProduct.id}`, 200, { token: owner });
    assert.equal(remaining.data.stock, '2.000');
  });

  await t.test('posts split tenders atomically and retries the same allocations', async () => {
    await request(`${scope}/checkout-tax`, 200, { token: owner, method: 'PUT', body: { taxRateBps: 825, expectedTaxRateBps: 0 } });
    const { data: splitProduct } = await request<Data<{ id: string }>>(`${scope}/products`, 201, {
      token: owner, method: 'POST', body: { ...product, sku: 'SPLIT-TEST' },
    });
    await request(`${scope}/inventory/receipts`, 201, { token: owner, method: 'POST',
      body: { ...stockCommand, productId: splitProduct.id, clientId: randomUUID(), quantity: '2.5' } });
    const payments = [
      { method: 'bank_transfer', amount: '10.78', reference: 'transfer-01' },
      { method: 'card', amount: '20.25', reference: 'card-01' },
      { method: 'card', amount: '15.25', reference: 'card-02' },
      { method: 'cash', amount: '29.50' },
    ];
    const command = {
      clientId: randomUUID(), branchId: branch.id, warehouseId: warehouse.id,
      taxRateBps: 825, discount: '0.13', items: [{ productId: splitProduct.id, quantity: '0.5', unitPrice: product.price }], payments,
    };
    type SplitReceipt = Data<{ id: string; total: string; payments: typeof payments; payment?: unknown }>;
    const checkout = (body: unknown, status = 201) =>
      request<SplitReceipt>(`${scope}/sales`, status, { token: owner, method: 'POST', body });

    await checkout({ ...command, payment: { method: 'cash', amount: '75.78' } }, 400);
    await checkout({ ...command, payments: [] }, 400);
    await checkout({ ...command, payments: [...payments, { method: 'cash', amount: '1' }] }, 400);
    await checkout({ ...command, payments: [...payments, { method: 'card', reference: ' card-02 ', amount: '1' }] }, 400);
    await checkout({ ...command, payments: [...payments.slice(0, 3), { method: 'cash', amount: '0.00' }] }, 400);
    await checkout({ ...command, payments: payments.slice(0, 3) }, 400);
    await checkout({ ...command, payments: [...payments.slice(0, 3), { method: 'cash', amount: '29.51' }] }, 400);

    const [first, replay] = await Promise.all([
      checkout(command),
      checkout({ ...command, payments: [{ method: 'cash', amount: '029.5' }, ...payments.slice(0, 3).reverse()] }),
    ]);
    const receipt = first.data;
    assert.deepEqual(replay.data, receipt);
    assert.equal(receipt.total, '75.78');
    assert.deepEqual(receipt.payments, payments);
    assert.equal(receipt.payment, undefined);
    const historyReceipt = await request<SplitReceipt>(`${scope}/sales/${receipt.id}`, 200, { token: owner });
    assert.deepEqual(historyReceipt.data, receipt);
    await checkout({ ...command, payments: [...payments.slice(0, 3), { method: 'cash', amount: '29.51' }] }, 409);
    const duplicate = await request<{ error: { code: string } }>(`${scope}/sales`, 409, {
      token: owner, method: 'POST', body: { ...command, clientId: randomUUID() },
    });
    assert.equal(duplicate.error.code, 'PAYMENT_REFERENCE_USED');
    const remaining = await request<Data<{ stock: string }>>(`${scope}/products/${splitProduct.id}`, 200, { token: owner });
    assert.equal(remaining.data.stock, '2.000');

    const postings = await database.asBusiness(ownerProfile.id, business.id, async (client) => (await client.query(`
      SELECT account.code, line.debit_minor AS debit, line.credit_minor AS credit
      FROM journal_entries AS entry
      JOIN journal_entry_lines AS line ON (line.business_id, line.journal_entry_id) = (entry.business_id, entry.id)
      JOIN chart_of_accounts AS account ON (account.business_id, account.id) = (line.business_id, line.account_id)
      WHERE entry.business_id = $1 AND entry.source_sale_id = $2 ORDER BY account.code
    `, [business.id, receipt.id])).rows);
    assert.deepEqual(postings, [
      { code: '1000', debit: '2950', credit: '0' }, { code: '1010', debit: '3550', credit: '0' },
      { code: '1020', debit: '1078', credit: '0' }, { code: '1200', debit: '0', credit: '4001' },
      { code: '2100', debit: '0', credit: '578' }, { code: '4000', debit: '0', credit: '7000' },
      { code: '5000', debit: '4001', credit: '0' },
    ]);
    await assert.rejects(database.asBusiness(ownerProfile.id, business.id, (client) => client.query(`
      INSERT INTO journal_entry_lines (business_id, journal_entry_id, account_id, debit_minor, credit_minor)
      SELECT $1, entry.id, account.id, CASE WHEN account.code = '1000' THEN 1 ELSE 0 END,
        CASE WHEN account.code = '1010' THEN 1 ELSE 0 END
      FROM journal_entries AS entry JOIN chart_of_accounts AS account ON account.business_id = entry.business_id
      WHERE entry.business_id = $1 AND entry.source_sale_id = $2 AND account.code IN ('1000', '1010')
    `, [business.id, receipt.id])), /does not match the sale tender/);
    await assert.rejects(database.asBusiness(ownerProfile.id, business.id, (client) => client.query(`
      INSERT INTO sale_payments (business_id, sale_id, method, amount_minor, reference) VALUES ($1, $2, 'card', 1, 'extra-payment')
    `, [business.id, receipt.id])), /missing a matching payment/);
  });
  await t.test('procures traced stock, transfers it, reconciles counts and preserves exact valuation', async (inventoryTest) => {
    const { data: inventoryBusiness } = await request<Data<Scope>>('/businesses', 201, {
      token: owner, method: 'POST', body: { name: 'Inventory test ' + randomUUID(), category: 'Retail' },
    });
    const path = `/businesses/${inventoryBusiness.id}`;
    const [site] = inventoryBusiness.branches;
    assert.ok(site);
    const [source] = site.warehouses;
    assert.ok(source);
    const post = <T>(url: string, body: unknown, status = 201) =>
      request<Data<T>>(path + url, status, { token: owner, method: 'POST', body });
    const get = <T>(url: string) => request<Data<T>>(path + url, 200, { token: owner });
    await request(`/businesses/${cashierScope.id}/purchases/orders`, 403, { token: cashier });
    await request(`/businesses/${cashierScope.id}/inventory/valuation?warehouseId=${cashierScope.branches[0]?.warehouses[0]?.id}`, 403, { token: cashier });
    const { data: supplier } = await post<{ id: string; version: number }>('/purchases/suppliers', { name: 'Local supplier', phone: '555-0100' });
    await post('/purchases/suppliers', { name: 'LOCAL SUPPLIER' }, 409);
    await request(`${path}/purchases/suppliers/${supplier.id}`, 200, {
      token: owner, method: 'PUT', body: { name: 'Local supply', status: 'active', version: supplier.version },
    });
    await request(`${path}/purchases/suppliers/${supplier.id}`, 409, {
      token: owner, method: 'PUT', body: { name: 'Stale edit', status: 'active', version: supplier.version },
    });
    const { data: destination } = await post<{ id: string }>('/inventory/warehouses', { branchId: site.id, name: 'Secondary', code: 'BACK' });
    const makeProduct = async (name: string, price: string) =>
      (await post<{ id: string }>('/products', { name, sku: name, price, cost: '0' })).data;
    const batchProduct = await makeProduct('PHASE3-BATCH', '15.00');
    const serialProduct = await makeProduct('PHASE3-SERIAL', '50.00');
    const looseProduct = await makeProduct('PHASE3-LOOSE', '20.00');
    type Order = { id: string; status: string; receipts: Array<{ id: string }> };
    const orderInput = { clientId: randomUUID(), supplierId: supplier.id, warehouseId: source.id, items: [
      { productId: batchProduct.id, quantity: '5', unitCost: '10.00' },
      { productId: serialProduct.id, quantity: '2', unitCost: '40.00' },
    ] };
    const { data: order } = await post<Order>('/purchases/orders', orderInput);
    assert.equal(order.status, 'open');
    assert.equal((await post<Order>('/purchases/orders', orderInput)).data.id, order.id);
    await request(`/businesses/${cashierScope.id}/purchases/orders/${order.id}`, 404, { token: owner });
    const purchase = `/purchases/orders/${order.id}`;
    type StockDocument = { id: string; kind: string; tracking: Array<{ code: string }>; items: Array<{ quantityDelta: string; value: string }> };
    const expiredInput = { clientId: randomUUID(), items: [
      { productId: batchProduct.id, quantity: '2', batch: 'EXPIRED', expiresOn: '2020-01-01' },
    ] };
    const [expiredReceipt, retry] = await Promise.all([
      post<StockDocument>(purchase + '/receipts', expiredInput), post<StockDocument>(purchase + '/receipts', expiredInput),
    ]);
    assert.equal(expiredReceipt.data.id, retry.data.id);
    assert.deepEqual(expiredReceipt.data.tracking.map(({ code }) => code), ['EXPIRED']);
    assert.equal((await get<Order>(purchase)).data.status, 'partially_received');
    await post(purchase + '/receipts', { clientId: randomUUID(), items: [{ productId: batchProduct.id, quantity: '4' }] }, 409);
    await post(purchase + '/receipts', { clientId: randomUUID(), items: [{ productId: serialProduct.id, quantity: '2', serials: ['ONE'] }] }, 400);
    await post(purchase + '/receipts', { clientId: randomUUID(), items: [
      { productId: batchProduct.id, quantity: '3', batch: 'FRESH', expiresOn: '2099-01-01' },
      { productId: serialProduct.id, quantity: '2', serials: ['SER-01', 'SER-02'], batch: 'SERIAL-BATCH' },
    ] });
    const completed = (await get<Order>(purchase)).data;
    assert.equal(completed.status, 'received');
    assert.equal(completed.receipts.length, 2);
    await inventoryTest.test('matches supplier invoices to receipts and reverses settlements through the ledger', async () => {
      const receiptIds = completed.receipts.map(({ id }) => id);
      const body = { clientId: randomUUID(), receiptIds, reference: 'SUP-001', dueOn: '2099-01-01' };
      await request(`/businesses/${cashierScope.id}/payables/invoices`, 403, { token: cashier });
      await post('/payables/invoices', { ...body, receiptIds: [receiptIds[0], receiptIds[0]] }, 409);
      const { data: invoice } = await post<{ id: string }>('/payables/invoices', body);
      assert.equal((await post<{ id: string }>('/payables/invoices', { ...body, receiptIds: receiptIds.slice().reverse() })).data.id, invoice.id);
      await post('/payables/invoices', { ...body, clientId: randomUUID(), reference: 'SUP-002' }, 409);
      const invoicePath = '/payables/invoices/' + invoice.id;
      const read = () => get<{ amount: string; balance: string; reversed: boolean }>(invoicePath);
      assert.equal((await read()).data.amount, '130.00');
      const payment = { clientId: randomUUID(), amount: '80.25', method: 'bank_transfer', reference: 'SUP-PAY-01' };
      const { data: paid } = await post<{ id: string }>(invoicePath + '/payments', payment);
      assert.equal((await post<{ id: string }>(invoicePath + '/payments', payment)).data.id, paid.id);
      await post(invoicePath + '/payments', { clientId: randomUUID(), amount: '50.00', method: 'cash' }, 409);
      const reverse = (id: string, status = 201) => post(`/payables/documents/${id}/reverse`,
        { clientId: randomUUID(), note: 'Correct supplier entry' }, status);
      await reverse(invoice.id, 409);
      assert.equal((await read()).data.balance, '49.75');
      const booked = await database.asBusiness(ownerProfile.id, inventoryBusiness.id, async (client) => {
        const { rows } = await client.query<{ code: string; balance: string }>(`
          SELECT a.code, sum(l.debit_minor - l.credit_minor)::text AS balance
          FROM journal_entries j JOIN journal_entry_lines l ON (l.business_id, l.journal_entry_id) = (j.business_id, j.id)
          JOIN chart_of_accounts a ON (a.business_id, a.id) = (l.business_id, l.account_id)
          WHERE (j.business_id, j.source_payable_id) IN (($1, $2), ($1, $3)) GROUP BY a.code ORDER BY a.code
        `, [inventoryBusiness.id, invoice.id, paid.id]);
        return rows;
      });
      assert.deepEqual(booked, [{ code: '1020', balance: '-8025' }, { code: '2000', balance: '-4975' }, { code: '2110', balance: '13000' }]);
      await reverse(paid.id);
      assert.equal((await read()).data.balance, '130.00');
      await reverse(invoice.id);
      assert.equal((await read()).data.reversed, true);
      assert.equal((await read()).data.balance, '0.00');
      const available = await get<Array<{ id: string }>>('/payables/receipts');
      assert.deepEqual(available.data.map(({ id }) => id).sort(), receiptIds.sort());
    });
    await post(purchase + '/cancel', {}, 409);
    const { data: cancelled } = await post<Order>('/purchases/orders', { ...orderInput, clientId: randomUUID() });
    assert.equal((await post<Order>(`/purchases/orders/${cancelled.id}/cancel`, {})).data.status, 'cancelled');
    await post(`/purchases/orders/${cancelled.id}/receipts`, expiredInput, 409);

    type Trace = { id: string; code: string; quantity: string };
    const trace = (warehouseId: string, suffix = '') => get<{ items: Trace[] }>(`/inventory/trace?warehouseId=${warehouseId}${suffix}`);
    assert.deepEqual((await trace(source.id, '&expiry=expired')).data.items.map(({ code }) => code), ['EXPIRED']);
    const sourceTags = (await trace(source.id)).data.items;
    const fresh = sourceTags.find(({ code }) => code === 'FRESH');
    const expired = sourceTags.find(({ code }) => code === 'EXPIRED');
    const serial = sourceTags.find(({ code }) => code === 'SER-01');
    assert.ok(fresh && expired && serial);
    const { data: shown } = await get<{ items: Array<{ stock: string; sellableStock: string }> }>(`/products?q=PHASE3-BATCH&warehouseId=${source.id}`);
    assert.deepEqual(shown.items.map(({ stock, sellableStock }) => [Number(stock), Number(sellableStock)]), [[5, 3]]);
    const saleCommand = { clientId: randomUUID(), branchId: site.id, warehouseId: source.id,
      items: [{ productId: batchProduct.id, quantity: '4', unitPrice: '15.00' }], payment: { method: 'cash', amount: '60.00' } };
    await post('/sales', saleCommand, 409);
    const { data: picked } = await post<{ tracking: Trace[] }>('/sales', {
      ...saleCommand, items: [{ ...saleCommand.items[0], quantity: '1' }], payment: { method: 'cash', amount: '15.00' },
    });
    assert.deepEqual(picked.tracking.map(({ code }) => code), ['FRESH']);

    const docs = '/inventory/documents';
    const transfer = { clientId: randomUUID(), kind: 'transfer', warehouseId: source.id, destinationId: destination.id, note: 'Move sellable inventory', items: [
      { productId: batchProduct.id, quantity: '1', tagId: fresh.id }, { productId: serialProduct.id, quantity: '1', tagId: serial.id },
    ] };
    const moved = (await post<StockDocument>(docs, transfer)).data;
    assert.equal((await post<StockDocument>(docs, transfer)).data.id, moved.id);
    assert.equal(moved.tracking.length, 4);
    const movedTags = (await trace(destination.id)).data.items;
    assert.deepEqual(movedTags.map(({ code, quantity }) => [code, Number(quantity)]), [['FRESH', 1], ['SER-01', 1]]);
    const serialHistory = await get<{ items: Array<{ movementType: string }> }>(`/inventory/trace/${serial.id}/movements`);
    assert.deepEqual(serialHistory.data.items.map(({ movementType }) => movementType).sort(), ['purchase', 'transfer_in', 'transfer_out']);
    await post(docs, { clientId: randomUUID(), kind: 'adjustment', warehouseId: source.id, note: 'Expired goods removed',
      items: [{ productId: batchProduct.id, direction: 'decrease', quantity: '2', tagId: expired.id }] });
    await post(docs, { clientId: randomUUID(), kind: 'adjustment', warehouseId: destination.id, note: 'Found saleable loose stock',
      items: [{ productId: looseProduct.id, direction: 'increase', quantity: '1', unitCost: '19.00' }] });
    const count = { clientId: randomUUID(), kind: 'count', warehouseId: source.id, note: 'Cycle count', items: [
      { productId: serialProduct.id, expectedQuantity: '0', countedQuantity: '0' },
    ] };
    await post(docs, count, 409);
    const { data: counted } = await post<StockDocument>(docs, { ...count, items: [
      { productId: serialProduct.id, expectedQuantity: '1', countedQuantity: '0' },
      { productId: batchProduct.id, expectedQuantity: '1', countedQuantity: '1' },
    ] });
    assert.deepEqual(counted.items.map(({ quantityDelta }) => Number(quantityDelta)), [0, -1]);
    const valuation = await get<{ businessValue: string; generalLedger: string; warehouseValue: string; reconciled: boolean }>(
      `/inventory/valuation?warehouseId=${destination.id}`);
    assert.equal(valuation.data.warehouseValue, '69.00');
    assert.equal(valuation.data.businessValue, '79.00');
    assert.equal(valuation.data.generalLedger, '79.00');
    assert.equal(valuation.data.reconciled, true);
    const originValuation = await get<{ warehouseValue: string; reconciled: boolean }>(`/inventory/valuation?warehouseId=${source.id}`);
    assert.equal(originValuation.data.warehouseValue, '10.00');
    assert.equal(originValuation.data.reconciled, true);
    const { data: history } = await get<{ items: Array<{ movementType: string }> }>(`/inventory/movements?warehouseId=${source.id}`);
    assert.ok(history.items.some((row) => row.movementType === 'transfer_out'));
    assert.ok(history.items.some((row) => row.movementType === 'count'));
    await assert.rejects(database.asBusiness(ownerProfile.id, inventoryBusiness.id, (client) => client.query(`
      INSERT INTO journal_entry_lines (business_id, journal_entry_id, account_id, debit_minor, credit_minor)
      SELECT $1, j.id, a.id, CASE WHEN a.code = '1200' THEN 1 ELSE 0 END,
        CASE WHEN a.code = '2110' THEN 1 ELSE 0 END
      FROM inventory_movements m JOIN journal_entries j ON (j.business_id, j.source_inventory_movement_id) = (m.business_id, m.id)
      JOIN chart_of_accounts a ON a.business_id = j.business_id
      WHERE (m.business_id, m.document_id) = ($1, $2) AND a.code IN ('1200', '2110')
    `, [inventoryBusiness.id, expiredReceipt.data.id])), /Journal does not match its inventory movement/);
  });

  await t.test('reverses a tracked split sale once and restores the original tax and inventory value', async () => {
    const { data: returnsBusiness } = await request<Data<Scope>>('/businesses', 201, {
      token: owner, method: 'POST', body: { name: 'Returns test ' + randomUUID(), category: 'Retail' },
    });
    const [site] = returnsBusiness.branches;
    assert.ok(site);
    const [warehouse] = site.warehouses;
    assert.ok(warehouse);
    const path = `/businesses/${returnsBusiness.id}`;
    const post = <T>(url: string, body: unknown, status = 201) =>
      request<Data<T>>(path + url, status, { token: owner, method: 'POST', body });
    const get = <T>(url: string) => request<Data<T>>(path + url, 200, { token: owner });
    const { data: product } = await post<{ id: string }>('/products', { name: 'Returned tracked item', sku: 'RET-SERIAL', price: '100.00' });
    await post('/inventory/documents', {
      kind: 'adjustment', clientId: randomUUID(), warehouseId: warehouse.id, note: 'Initial test stock',
      items: [{ productId: product.id, direction: 'increase', quantity: '1', unitCost: '18.25', serials: ['SER-R1'] }],
    });
    await request(path + '/checkout-tax', 200, { token: owner, method: 'PUT', body: { expectedTaxRateBps: 0, taxRateBps: 825 } });
    const saleBody = { clientId: randomUUID(), branchId: site.id, warehouseId: warehouse.id, discount: '20.00', taxRateBps: 825,
      items: [{ productId: product.id, quantity: '1', unitPrice: '100.00' }],
      payments: [{ method: 'cash', amount: '10.00' }, { method: 'card', amount: '30.00', reference: 'original-card' },
        { method: 'bank_transfer', amount: '46.60', reference: 'original-bank' }] };
    const { data: sale } = await post<{ id: string; number: string; total: string }>('/sales', saleBody);
    assert.equal(sale.total, '86.60');
    const { data: preview } = await get<{ payments: Array<{ id: string; method: string; amount: string }>; blocked: string | null }>(
      '/sale-returns/preview/' + sale.id);
    assert.equal(preview.blocked, null);
    const refunds = preview.payments.filter(({ method }) => method !== 'cash').map((payment) => ({
      paymentId: payment.id, reference: 'refund-' + payment.method,
    }));
    assert.equal(refunds.length, 2);
    const command = { clientId: randomUUID(), reason: 'Returned unopened', refunds };
    const route = '/sale-returns/sales/' + sale.id;
    await request(`/businesses/${cashierScope.id}${route}`, 403, { token: cashier, method: 'POST', body: command });
    await request(`/businesses/${cashierScope.id}${route}`, 404, { token: owner, method: 'POST', body: command });
    await post(route, { ...command, refunds: refunds.slice(0, 1) }, 400);
    await request(path + '/checkout-tax', 200, { token: owner, method: 'PUT', body: { expectedTaxRateBps: 825, taxRateBps: 0 } });

    type RefundReceipt = { id: string; saleId: string; total: string; tax: string; refunds: Array<{ method: string; amount: string; reference: string | null }> };
    const [first, retry] = await Promise.all([
      post<RefundReceipt>(route, command), post<RefundReceipt>(route, { ...command, refunds: [...refunds].reverse() }),
    ]);
    assert.deepEqual(retry.data, first.data);
    const receipt = first.data;
    assert.equal(receipt.total, '86.60');
    assert.equal(receipt.tax, '6.60');
    assert.equal(receipt.saleId, sale.id);
    assert.deepEqual(receipt.refunds.map(({ method, amount, reference }) => ({ method, amount, reference })), [
      { method: 'bank_transfer', amount: '46.60', reference: 'refund-bank_transfer' },
      { method: 'card', amount: '30.00', reference: 'refund-card' },
      { method: 'cash', amount: '10.00', reference: null },
    ]);
    await post(route, { ...command, reason: 'Changed reason' }, 409);
    await post(route, { ...command, clientId: randomUUID() }, 409);
    assert.deepEqual((await get<RefundReceipt>('/sale-returns/' + receipt.id)).data, receipt);
    assert.equal((await get<{ total: number }>('/sale-returns?branchId=' + site.id)).data.total, 1);
    const after = await get<{ status: string; returnId: string; total: string }>('/sales/' + sale.id);
    assert.equal(after.data.status, 'returned');
    assert.equal(after.data.returnId, receipt.id);
    assert.equal(after.data.total, sale.total);
    const dashboard = await get<{ metrics: { revenue: string; salesCount: number; averageSale: string } }>('/dashboard?days=7');
    assert.equal(dashboard.data.metrics.revenue, '0.00');
    assert.equal(dashboard.data.metrics.salesCount, 1);
    assert.equal(dashboard.data.metrics.averageSale, '80.00');
    const trace = await get<{ items: Array<{ code: string; quantity: string }> }>(`/inventory/trace?warehouseId=${warehouse.id}&q=SER-R1`);
    assert.deepEqual(trace.data.items.map(({ code, quantity }) => [code, Number(quantity)]), [['SER-R1', 1]]);
    const value = await get<{ reconciled: boolean; warehouseValue: string }>(`/inventory/valuation?warehouseId=${warehouse.id}`);
    assert.equal(value.data.warehouseValue, '18.25');
    assert.equal(value.data.reconciled, true);

    const postings = await database.asBusiness(ownerProfile.id, returnsBusiness.id, async (client) => (await client.query(`
      SELECT a.code, l.debit_minor AS debit, l.credit_minor AS credit
      FROM journal_entries j JOIN journal_entry_lines l ON (l.business_id, l.journal_entry_id) = (j.business_id, j.id)
      JOIN chart_of_accounts a ON (a.business_id, a.id) = (l.business_id, l.account_id)
      WHERE (j.business_id, j.source_sale_return_id) = ($1, $2) ORDER BY a.code
    `, [returnsBusiness.id, receipt.id])).rows);
    assert.deepEqual(postings, [
      { code: '1000', debit: '0', credit: '1000' }, { code: '1010', debit: '0', credit: '3000' },
      { code: '1020', debit: '0', credit: '4660' }, { code: '1200', debit: '1825', credit: '0' },
      { code: '2100', debit: '660', credit: '0' }, { code: '4000', debit: '8000', credit: '0' },
      { code: '5000', debit: '0', credit: '1825' },
    ]);
    const localDate = await database.asBusiness(ownerProfile.id, returnsBusiness.id, async (client) => {
      const { rows: [row] } = await client.query<{ today: string }>(
        'SELECT (now() AT TIME ZONE time_zone)::date::text AS today FROM businesses WHERE id = $1', [returnsBusiness.id]);
      return row?.today;
    });
    assert.ok(localDate);
    const { data: cashbook } = await get<{ balance: string; items: Array<{ source: string; debit: string; credit: string; balance: string }> }>(
      `/accounting/ledger?account=1000&from=${localDate}&through=${localDate}`);
    assert.equal(cashbook.balance, '0.00');
    assert.deepEqual(cashbook.items.map(({ source, debit, credit, balance }) => [source, debit, credit, balance]), [
      ['sale', '10.00', '0.00', '10.00'], ['sale_return', '0.00', '10.00', '0.00'],
    ]);
    await assert.rejects(database.asBusiness(ownerProfile.id, returnsBusiness.id, (client) => client.query(`
      INSERT INTO journal_entry_lines (business_id, journal_entry_id, account_id, debit_minor)
      SELECT $1, j.id, a.id, 1 FROM journal_entries j JOIN chart_of_accounts a ON a.business_id = j.business_id
      WHERE (j.business_id, j.source_sale_return_id) = ($1, $2) AND a.code = '1200'
    `, [returnsBusiness.id, receipt.id])), { code: '42501' });
    const { data: secondSale } = await post<{ id: string }>('/sales', {
      ...saleBody, clientId: randomUUID(), taxRateBps: 0, payments: [
        { method: 'cash', amount: '3.40' }, { method: 'card', amount: '30.00', reference: 'second-card' },
        { method: 'bank_transfer', amount: '46.60', reference: 'second-bank' },
      ],
    });
    const secondPreview = await get<typeof preview>('/sale-returns/preview/' + secondSale.id);
    const repeatedRefunds = secondPreview.data.payments.filter(({ method }) => method !== 'cash').map((payment) => ({
      paymentId: payment.id, reference: 'refund-' + payment.method,
    }));
    await post('/sale-returns/sales/' + secondSale.id, { ...command, clientId: randomUUID(), refunds: repeatedRefunds }, 409);
    assert.equal((await get<{ returnId: string | null }>('/sales/' + secondSale.id)).data.returnId, null);
    assert.equal((await get<{ warehouseValue: string }>(`/inventory/valuation?warehouseId=${warehouse.id}`)).data.warehouseValue, '0.00');

    const { data: fractional } = await post<{ id: string }>('/products', { name: 'Partial tracked item', sku: 'PARTIAL-SERIAL', price: '10.01' });
    await post('/inventory/documents', {
      kind: 'adjustment', clientId: randomUUID(), warehouseId: warehouse.id, note: 'Three returnable serials',
      items: [{ productId: fractional.id, direction: 'increase', quantity: '3', unitCost: '2.33', serials: ['PART-1', 'PART-2', 'PART-3'] }],
    });
    await request(path + '/checkout-tax', 200, { token: owner, method: 'PUT', body: { expectedTaxRateBps: 0, taxRateBps: 825 } });
    const { data: split } = await post<{ id: string }>('/sales', {
      ...saleBody, clientId: randomUUID(), discount: '0.01',
      items: [{ productId: fractional.id, quantity: '3', unitPrice: '10.01' }],
      payments: [{ method: 'cash', amount: '5.00' }, { method: 'card', amount: '27.50', reference: 'partial-original' }],
    });
    const splitPath = '/sale-returns/sales/' + split.id;
    type Remaining = Array<{ quantity: string; tags: Array<{ id: string; code: string }> }>;
    const available = (await get<Remaining>(splitPath + '/remaining')).data;
    assert.equal(available[0]?.quantity, '3.000');
    const tags = available[0]?.tags ?? [];
    assert.deepEqual(tags.map(({ code }) => code), ['PART-1', 'PART-2', 'PART-3']);
    const select = (selected: typeof tags) => ({
      items: [{ productId: fractional.id, quantity: String(selected.length), tags: selected.map(({ id }) => ({ tagId: id, quantity: '1' })) }],
    });
    type Quote = { version: number; total: string; tax: string; refunds: Array<{ id: string; method: string; amount: string }> };
    const quote = (selected: typeof tags) => post<Quote>(splitPath + '/partial/quote', select(selected), 201);
    const firstQuote = (await quote(tags.slice(0, 1))).data;
    assert.equal(firstQuote.total, '10.84');
    assert.equal(firstQuote.tax, '0.83');
    assert.deepEqual(firstQuote.refunds.map(({ method, amount }) => [method, amount]), [['cash', '5.00'], ['card', '5.84']]);
    const postPartial = (selected: typeof tags, offer: Quote, clientId: string, reference: string, status = 201) =>
      post<RefundReceipt & { items: Array<{ quantity: string }> }>(splitPath + '/partial', {
        ...select(selected), clientId, version: offer.version, reason: 'Selected serials returned',
        refunds: offer.refunds.filter(({ method }) => method !== 'cash').map(({ id }) => ({ paymentId: id, reference })),
      }, status);
    const firstId = randomUUID();
    const partial = (await postPartial(tags.slice(0, 1), firstQuote, firstId, 'partial-refund-one')).data;
    assert.equal(partial.items[0]?.quantity, '1.000');
    const payments = (await get<PaymentReport>(`/reports/payment-methods?from=${localDate}&through=${localDate}&branchId=${site.id}`)).data;
    assert.deepEqual(payments.items, [
      { method: 'bank_transfer', sales: '93.20', returns: '46.60', net: '46.60' },
      { method: 'card', sales: '87.50', returns: '35.84', net: '51.66' },
      { method: 'cash', sales: '18.40', returns: '15.00', net: '3.40' },
    ]);
    assert.deepEqual(payments.totals, { sales: '199.10', returns: '97.44', net: '101.66' });
    assert.equal((await postPartial(tags.slice(0, 1), firstQuote, firstId, 'partial-refund-one')).data.id, partial.id);
    assert.equal((await get<{ status: string }>('/sales/' + split.id)).data.status, 'partially_returned');
    await postPartial(tags.slice(1), firstQuote, randomUUID(), 'stale-quote', 409);
    await post(splitPath + '/partial/quote', select(tags.slice(0, 1)), 409);
    const finalQuote = (await quote(tags.slice(1))).data;
    assert.equal(finalQuote.total, '21.66');
    assert.equal(finalQuote.tax, '1.65');
    const final = (await postPartial(tags.slice(1), finalQuote, randomUUID(), 'partial-refund-two')).data;
    assert.equal(final.items[0]?.quantity, '2.000');
    assert.equal((await get<{ status: string }>('/sales/' + split.id)).data.status, 'returned');
    assert.deepEqual((await get<Remaining>(splitPath + '/remaining')).data, []);
    const restored = await get<{ warehouseValue: string; reconciled: boolean }>(`/inventory/valuation?warehouseId=${warehouse.id}`);
    assert.equal(restored.data.warehouseValue, '6.99');
    assert.equal(restored.data.reconciled, true);
  });

  await t.test('creates apparel SKUs atomically and sells the selected variant through ordinary checkout', async () => {
    const clothing = (await request<Data<Scope>>('/businesses', 201, {
      token: owner, method: 'POST', body: { name: `Apparel API ${randomUUID()}`, category: 'Clothing' },
    })).data;
    const [site] = clothing.branches;
    assert.ok(site);
    const [location] = site.warehouses;
    assert.ok(location);
    const basePath = `/businesses/${clothing.id}`;
    const styles = `${basePath}/apparel/styles`;
    const create = <T>(path: string, body: unknown, status = 201) => request<Data<T>>(path, status, { token: owner, method: 'POST', body });
    const styleName = 'Linen tee';
    await request(`${scope}/apparel/styles`, 404, { token: owner });
    await request(styles, 404, { token: cashier });
    const { data: style } = await create<{ id: string; version: number }>(styles, { code: 'TEE-01', name: styleName });
    await create(styles, { code: 'tee-01', name: 'Duplicate' }, 409);
    const path = `${styles}/${style.id}/variants`;
    const small = { size: 'S', color: 'Blue', sku: 'TEE-BLUE-S', barcode: 'APPAREL001', price: '120.25', cost: '49.99' };
    const large = { ...small, size: 'L', sku: 'TEE-BLUE-L', barcode: 'APPAREL002' };
    const { data: first } = await create<{ productId: string }>(path, small);
    const { data: second } = await create<{ productId: string }>(path, large);
    const duplicate = await request<{ error: { code: string } }>(path, 409, {
      token: owner, method: 'POST', body: { ...small, size: 's', color: 'BLUE', sku: 'ROLLED-BACK', barcode: null },
    });
    assert.equal(duplicate.error.code, 'APPAREL_VARIANT_EXISTS');
    const rolledBack = await request<Data<{ total: number }>>(`${basePath}/products?q=ROLLED-BACK`, 200, { token: owner });
    assert.equal(rolledBack.data.total, 0);
    await request(`${scope}/apparel/styles/${style.id}/variants?warehouseId=${warehouse.id}`, 404, { token: owner });
    await request(`${path}?warehouseId=${warehouse.id}`, 404, { token: owner });
    await create(`${basePath}/inventory/receipts`, { clientId: randomUUID(), warehouseId: location.id, productId: second.productId, quantity: '3' });
    const receipt = (await create<{ items: Array<{ productId: string; name: string }>; total: string }>(`${basePath}/sales`, {
      clientId: randomUUID(), branchId: site.id, warehouseId: location.id,
      items: [{ productId: second.productId, quantity: '1', unitPrice: large.price }], payment: { method: 'cash', amount: large.price },
    })).data;
    assert.equal(receipt.total, '120.25');
    assert.equal(receipt.items[0]?.productId, second.productId);
    assert.equal(receipt.items[0]?.name, `${styleName} · L · Blue`);
    const { data: listing } = await request<Data<{ items: Array<{ productId: string; stock: string }> }>>(
      `${path}?warehouseId=${location.id}`, 200, { token: owner });
    assert.deepEqual(listing.items.map(({ productId, stock }) => [productId, Number(stock)]), [[second.productId, 2], [first.productId, 0]]);
    const stylePath = `${styles}/${style.id}`;
    const update = { code: 'TEE-NEW', name: 'Summer linen', version: style.version };
    const updated = await request<Data<{ version: number; name: string }>>(stylePath, 200, { token: owner, method: 'PATCH', body: update });
    assert.equal(updated.data.version, 2);
    await request(stylePath, 409, { token: owner, method: 'PATCH', body: update });
    const { data: existing } = await create<{ id: string }>(`${basePath}/products`,
      { name: 'Existing polo', sku: 'POLO-M', price: '70.50' });
    const link = (productId: string, status: number) => create(`${path}/link`, { productId, size: 'M', color: 'White' }, status);
    assert.deepEqual(await link(existing.id, 201), { data: { productId: existing.id } });
    await link(existing.id, 409);
    await link(created.id, 404);
    const original = await request<Data<{ name: string; price: string }>>(`${basePath}/products/${existing.id}`, 200, { token: owner });
    assert.equal(original.data.name, 'Existing polo');
    assert.equal(original.data.price, '70.50');
    const bulk = [{ ...small, size: 'M', color: 'Black', sku: 'NEW-BULK-M', barcode: null },
      { ...small, size: 'L', color: 'Black', sku: 'NEW-BULK-L', barcode: null }];
    await create(`${path}/bulk`, { items: [bulk[0], small] }, 409);
    const noPartial = await request<Data<{ total: number }>>(`${basePath}/products?q=NEW-BULK-M`, 200, { token: owner });
    assert.equal(noPartial.data.total, 0);
    const { data: batch } = await create<{ productIds: string[] }>(`${path}/bulk`, { items: bulk });
    assert.equal(new Set(batch.productIds).size, 2);
  });

  await t.test('preserves per-sale warranty terms and updates only the returned serial', async () => {
    const electronics = (await request<Data<Scope>>('/businesses', 201, {
      token: owner, method: 'POST', body: { name: `Electronics API ${randomUUID()}`, category: 'Electronics' },
    })).data;
    const [site] = electronics.branches;
    assert.ok(site);
    const [location] = site.warehouses;
    assert.ok(location);
    const path = `/businesses/${electronics.id}`;
    const post = <T>(url: string, body: unknown) => request<Data<T>>(path + url, 201, { token: owner, method: 'POST', body });
    type Warranty = { saleId: string; serial: string; soldOn: string; coveredThrough: string | null; warrantyDays: number | null; status: string };
    const lookup = async (serial: string) => (await request<Data<{ items: Warranty[] }>>(
      `${path}/electronics/warranties?serial=${serial}`, 200, { token: owner },
    )).data.items;
    await request(`${path}/electronics/warranties?serial=EL-01`, 404, { token: cashier });
    await request(`${scope}/electronics/warranties?serial=EL-01`, 404, { token: owner });
    await request(`${scope}/products`, 403, { token: owner, method: 'POST',
      body: { name: 'Retail warranty attempt', sku: 'NO-WARRANTY', price: '100.25', warrantyDays: 365 } });
    const { data: sku } = await post<{ id: string; version: number }>('/products',
      { name: 'Serial test device', sku: 'DEVICE-01', price: '100.25', warrantyDays: 365 });
    const receive = (serials: string[]) => post('/inventory/documents', {
      kind: 'adjustment', clientId: randomUUID(), warehouseId: location.id, note: 'Test serialized stock',
      items: [{ productId: sku.id, direction: 'increase', quantity: String(serials.length), unitCost: '55.00', serials }],
    });
    await receive(['EL-01', 'EL-02']);
    assert.deepEqual(await lookup('EL-01'), []);
    const saleBody = { clientId: randomUUID(), branchId: site.id, warehouseId: location.id,
      items: [{ productId: sku.id, quantity: '2', unitPrice: '100.25' }], payment: { method: 'cash', amount: '200.50' } };
    const { data: sale } = await post<{ id: string }>('/sales', saleBody);
    const claims = `${path}/electronics/claims`;
    const intake = { clientId: randomUUID(), saleId: sale.id, sku: 'DEVICE-01', serial: 'el-02', reason: 'Intermittent power' };
    const { data: claim } = await post<{ id: string }>('/electronics/claims', intake);
    assert.deepEqual((await post('/electronics/claims', intake)).data, claim);
    await request(claims, 409, { token: owner, method: 'POST', body: { ...intake, reason: 'Changed command' } });
    await request(claims, 409, { token: owner, method: 'POST', body: { ...intake, clientId: randomUUID() } });
    const claimPath = `${claims}/${claim.id}`;
    await request(claimPath, 404, { token: cashier });
    const transition = (version: number, status: string, note: string, expected = 200) =>
      request(claimPath + '/status', expected, { token: owner, method: 'POST', body: { version, status, note } });
    await transition(1, 'in_repair', 'Inspect connector');
    await transition(1, 'resolved', 'Stale', 409);
    await transition(2, 'resolved', 'Replaced damaged cable');
    type Claim = { status: string; events: Array<{ version: number; note: string }> };
    const history = (await request<Data<Claim>>(claimPath, 200, { token: owner })).data;
    assert.equal(history.status, 'resolved');
    assert.deepEqual(history.events.map(({ version, note }) => [version, note]),
      [[1, 'Intermittent power'], [2, 'Inspect connector'], [3, 'Replaced damaged cable']]);
    const [first] = await lookup('el-01');
    assert.ok(first?.coveredThrough);
    assert.equal(first.serial, 'EL-01');
    assert.equal(first.status, 'active');
    assert.equal(first.warrantyDays, 365);
    assert.equal(Date.parse(first.coveredThrough) - Date.parse(first.soldOn), 364 * 86_400_000);
    const patchTerms = (version: number, warrantyDays: number) => request<Data<{ version: number }>>(
      `${path}/products/${sku.id}`, 200, { token: owner, method: 'PATCH', body: { version, warrantyDays } },
    );
    const { data: updated } = await patchTerms(sku.version, 30);
    assert.equal((await post<{ id: string }>('/sales', saleBody)).data.id, sale.id);
    assert.deepEqual(await lookup('EL-01'), [first]);
    const returnPath = `${path}/sale-returns/sales/${sale.id}`;
    const remaining = await request<Data<Array<{ tags: Array<{ id: string; code: string }> }>>>(`${returnPath}/remaining`, 200, { token: owner });
    const serial = remaining.data[0]?.tags.find(({ code }) => code === 'EL-01');
    assert.ok(serial);
    const items = [{ productId: sku.id, quantity: '1', tags: [{ tagId: serial.id, quantity: '1' }] }];
    const quote = await request<Data<{ version: number }>>(`${returnPath}/partial/quote`, 201, { token: owner, method: 'POST', body: { items } });
    await request(`${returnPath}/partial`, 201, { token: owner, method: 'POST',
      body: { items, clientId: randomUUID(), version: quote.data.version, reason: 'Returned first serial', refunds: [] } });
    assert.equal((await lookup('EL-01'))[0]?.status, 'returned');
    assert.equal((await lookup('EL-02'))[0]?.status, 'active');
    await request(claims, 409, { token: owner, method: 'POST', body: { ...intake, clientId: randomUUID(), serial: 'EL-01' } });
    const sellOne = () => post<{ id: string }>('/sales', { ...saleBody, clientId: randomUUID(),
      items: [{ productId: sku.id, quantity: '1', unitPrice: '100.25' }], payment: { method: 'cash', amount: '100.25' } });
    const resold = (await sellOne()).data;
    assert.deepEqual((await lookup('EL-01')).map(({ saleId, warrantyDays, status }) => [saleId, warrantyDays, status]),
      [[resold.id, 30, 'active'], [sale.id, 365, 'returned']]);
    await patchTerms(updated.version, 0);
    await receive(['EL-03']);
    await sellOne();
    const [unrecorded] = await lookup('EL-03');
    assert.equal(unrecorded?.status, 'unrecorded');
    assert.equal(unrecorded?.coveredThrough, null);
  });

  await t.test('holds and settles restaurant table orders with one atomic receipt', async () => {
    const restaurant = (await request<Data<Scope>>('/businesses', 201, {
      token: owner, method: 'POST', body: { name: `Restaurant API ${randomUUID()}`, category: 'Restaurant' },
    })).data;
    const [site] = restaurant.branches;
    assert.ok(site);
    const [location] = site.warehouses;
    assert.ok(location);
    const path = `/businesses/${restaurant.id}`;
    const tables = `/restaurant/tables?branchId=${site.id}`;
    const post = <T>(url: string, body: unknown, status = 201) => request<T>(path + url, status, { token: owner, method: 'POST', body });
    const list = async () => (await request<Data<{ items: Array<{ orderId: string | null; lastSaleId: string | null }> }>>(
      path + tables, 200, { token: owner },
    )).data.items;
    await request(path + tables, 404, { token: cashier });
    await request(`${scope}/restaurant/tables?branchId=${branch.id}`, 404, { token: owner });
    const { data: table } = await post<Data<{ id: string; version: number }>>('/restaurant/tables',
      { branchId: site.id, name: 'Table 1', area: 'Window', column: 2, row: 1 });
    await post('/restaurant/tables', { branchId: site.id, name: 'table 1' }, 409);
    await post('/restaurant/tables', { branchId: site.id, name: 'Duplicate position', area: 'window', column: 2, row: 1 }, 409);
    const place = { branchId: site.id, name: 'Table 1', area: 'Patio', column: 3, row: 1, version: table.version };
    const layout = await request<Data<{ area: string; column: number; version: number }>>(`${path}/restaurant/tables/${table.id}`, 200,
      { token: owner, method: 'PATCH', body: place });
    assert.deepEqual([layout.data.area, layout.data.column, layout.data.version], ['Patio', 3, 2]);
    await request(`${path}/restaurant/tables/${table.id}`, 409, { token: owner, method: 'PATCH', body: place });
    const { data: menuItem } = await post<Data<{ id: string }>>('/products', { name: 'Pasta', sku: 'PASTA', price: '8.25', cost: '3.00' });
    await post('/inventory/receipts', { clientId: randomUUID(), warehouseId: location.id, productId: menuItem.id, quantity: '8' });
    type Draft = { id: string; version: number; status: string; saleId: string | null; items: Array<{ quantity: string }> };
    const orderPath = '/restaurant/orders';
    const kitchen = '/restaurant/kitchen';
    const { data: station } = await post<Data<{ id: string }>>(`${kitchen}/stations`, { branchId: site.id, name: 'Hot food' });
    const board = async () => (await request<Data<{ items: Array<{ id: string; status: string; tableName: string;
      items: Array<{ quantity: string }>; previous: { items: Array<{ quantity: string }> } | null }> }>>(
      `${path}${kitchen}/tickets?branchId=${site.id}`, 200, { token: owner })).data.items;
    const start = { branchId: site.id, warehouseId: location.id, tableId: table.id, items: [{ productId: menuItem.id, quantity: '1' }] };
    await post(orderPath, { ...start, items: [{ productId: created.id, quantity: '1' }] }, 409);
    assert.equal((await list())[0]?.orderId, null);
    const { data: first } = await post<Data<Draft>>(orderPath, start, 200);
    assert.equal((await list())[0]?.orderId, first.id);
    const dispatch = (order: Draft, status = 200, stationId = station.id) =>
      post<Data<{ id: string }>>(`${kitchen}/tickets`, { orderId: order.id, version: order.version, stationId }, status);
    await dispatch(first, 404, randomUUID());
    const { data: firstTicket } = await dispatch(first);
    assert.equal((await dispatch(first)).data.id, firstTicket.id);
    assert.equal((await board())[0]?.items[0]?.quantity, '1.000');
    const advance = (ticket: string, expected: string, status = 200) =>
      post(`${kitchen}/tickets/${ticket}/advance`, { expected }, status);
    await advance(firstTicket.id, 'queued');
    await post(orderPath, start, 409);
    const edit = { ...start, order: { id: first.id, version: first.version }, items: [{ productId: menuItem.id, quantity: '2.5' }] };
    const { data: updated } = await post<Data<Draft>>(orderPath, edit, 200);
    await advance(firstTicket.id, 'preparing', 409);
    assert.equal((await board()).find(({ id }) => id === firstTicket.id)?.status, 'superseded');
    const { data: secondTicket } = await dispatch(updated);
    const revised = (await board()).find(({ id }) => id === secondTicket.id);
    assert.equal(revised?.items[0]?.quantity, '2.500');
    assert.equal(revised?.previous?.items[0]?.quantity, '1.000');
    await post(orderPath, edit, 409);
    const read = async () => (await request<Data<Draft>>(`${path}${orderPath}/${first.id}?warehouseId=${location.id}`, 200, { token: owner })).data;
    assert.equal((await read()).items[0]?.quantity, '2.500');
    await request(`${path}${orderPath}/${first.id}?warehouseId=${warehouse.id}`, 404, { token: owner });
    const pointer = { id: first.id, version: updated.version };
    const sale = { clientId: randomUUID(), branchId: site.id, warehouseId: location.id, restaurantOrder: pointer,
      items: [{ productId: menuItem.id, quantity: '2.5', unitPrice: '8.25' }], payment: { method: 'cash', amount: '20.63' } };
    await post('/sales', { ...sale, restaurantOrder: edit.order }, 409);
    const mismatch = await post<{ error: { code: string } }>('/sales', { ...sale,
      items: [{ ...sale.items[0], quantity: '1' }], payment: { method: 'cash', amount: '8.25' } }, 409);
    assert.equal(mismatch.error.code, 'RESTAURANT_ORDER_ITEMS_CHANGED');
    assert.equal((await read()).status, 'open');
    const product = async () => (await request<Data<{ stock: string }>>(
      `${path}/products/${menuItem.id}`, 200, { token: owner },
    )).data;
    assert.equal((await product()).stock, '8.000');
    const commands = [sale, { ...sale, clientId: randomUUID() }];
    const attempts = await Promise.all(commands.map((body) => fetch(`${base}${path}/sales`, {
      method: 'POST', headers: { Authorization: `Bearer ${owner}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    })));
    assert.deepEqual(attempts.map(({ status }) => status).sort(), [201, 409]);
    const winningIndex = attempts.findIndex(({ status }) => status === 201);
    const { data: receipt } = (await attempts[winningIndex]?.json()) as Data<{ id: string; number: string; total: string }>;
    assert.equal(receipt.number, 'INV-000001');
    assert.equal(receipt.total, '20.63');
    assert.deepEqual((await post<Data<typeof receipt>>('/sales', commands[winningIndex])).data, receipt);
    const paid = await read();
    assert.equal(paid.status, 'paid');
    assert.equal(paid.saleId, receipt.id);
    await advance(secondTicket.id, 'queued');
    await advance(secondTicket.id, 'preparing');
    assert.equal((await board()).find(({ id }) => id === secondTicket.id)?.status, 'ready');
    assert.equal((await product()).stock, '5.500');
    assert.deepEqual((await list()).map(({ orderId, lastSaleId }) => [orderId, lastSaleId]), [[null, receipt.id]]);
    await post(orderPath + '/cancel', { id: first.id, version: paid.version }, 409);
    const { data: next } = await post<Data<Draft>>(orderPath, start, 200);
    const { data: destination } = await post<Data<{ id: string }>>('/restaurant/tables', { branchId: site.id, name: 'Table 2' });
    await post(orderPath + '/transfer', { id: next.id, version: 1, tableId: destination.id }, 200);
    assert.deepEqual((await list()).map(({ orderId }) => orderId), [null, next.id]);
    const { data: moved } = await dispatch({ ...next, version: next.version + 1 });
    assert.equal((await board()).find(({ id }) => id === moved.id)?.tableName, 'Table 2');
    await post(orderPath + '/cancel', { id: next.id, version: next.version }, 409);
    await post(orderPath + '/cancel', { id: next.id, version: next.version + 1 }, 200);
    assert.equal((await board()).find(({ id }) => id === moved.id)?.status, 'canceled');
    assert.equal((await list())[0]?.orderId, null);
    assert.equal((await product()).stock, '5.500');

    const { data: dish } = await post<Data<{ id: string }>>('/products', { name: 'Fresh soup', sku: 'SOUP', price: '8.25' });
    const { data: ingredient } = await post<Data<{ id: string }>>('/products', { name: 'Soup stock', sku: 'STOCK', price: '3.00' });
    const clock = await database.asBusiness(ownerProfile.id, restaurant.id, async (client) =>
      (await client.query<{ yesterday: string }>(
        "SELECT ((now() AT TIME ZONE time_zone)::date - 1)::text AS yesterday FROM businesses WHERE id = $1", [restaurant.id])).rows[0]);
    assert.ok(clock);
    await post('/inventory/documents', { kind: 'adjustment', clientId: randomUUID(), warehouseId: location.id, note: 'Expired ingredient fixture',
      items: [{ productId: ingredient.id, direction: 'increase', quantity: '1', unitCost: '2.00', batch: 'EXPIRED', expiresOn: clock.yesterday }] });
    await post('/inventory/documents', { kind: 'adjustment', clientId: randomUUID(), warehouseId: location.id, note: 'Fresh ingredient fixture',
      items: [{ productId: ingredient.id, direction: 'increase', quantity: '3', unitCost: '3.00', batch: 'FRESH' }] });
    const recipePath = `${path}/restaurant/recipes/${dish.id}`;
    const putRecipe = (version: number, ingredientId: string, status = 200) => request<Data<{ productId: string; version: number }>>(
      recipePath, status, { token: owner, method: 'PUT', body: { version, ingredients: [{ productId: ingredientId, quantity: '1.500' }] } });
    await putRecipe(0, created.id, 400);
    await putRecipe(0, dish.id, 400);
    assert.equal((await putRecipe(0, ingredient.id)).data.version, 1);
    await putRecipe(0, ingredient.id, 409);
    await request(recipePath, 404, { token: cashier });
    const saleCatalog = await request<Data<{ items: Array<{ stock: string; sellableStock: string; recipe: boolean }> }>>(
      `${path}/products?forCheckout=true&q=Fresh%20soup&warehouseId=${location.id}`, 200, { token: owner });
    const soup = saleCatalog.data.items[0];
    assert.deepEqual([soup?.stock, soup?.sellableStock, soup?.recipe], ['0', '2', true]);
    const recipeSale = { clientId: randomUUID(), branchId: site.id, warehouseId: location.id,
      items: [{ productId: dish.id, quantity: '2', unitPrice: '8.25' }], payment: { method: 'cash', amount: '16.50' } };
    const stockOf = async (id: string) => (await request<Data<{ stock: string }>>(`${path}/products/${id}`, 200, { token: owner })).data.stock;
    await post('/sales', { ...recipeSale, payment: { method: 'cash', amount: '16.49' } }, 400);
    assert.equal(await stockOf(ingredient.id), '4.000');
    const [sold, replayed] = await Promise.all([post<Data<{ id: string }>>('/sales', recipeSale), post<Data<{ id: string }>>('/sales', recipeSale)]);
    assert.deepEqual(sold, replayed);
    assert.deepEqual([await stockOf(ingredient.id), await stockOf(dish.id)], ['1.000', '0.000']);
    const batches = await database.asBusiness(ownerProfile.id, restaurant.id, async (client) => (await client.query<{
      version: number; type: string; amount: string; tag: string | null;
    }>(`
      SELECT b.recipe_version AS version, m.movement_type AS type, m.value_delta_minor AS amount, t.code AS tag
      FROM restaurant_recipe_batches b JOIN inventory_movements m ON (m.business_id, m.recipe_batch_id) = (b.business_id, b.id)
      LEFT JOIN stock_tag_movements a ON (a.business_id, a.movement_id) = (m.business_id, m.id)
      LEFT JOIN stock_tags t ON (t.business_id, t.id) = (a.business_id, a.tag_id)
      WHERE (b.business_id, b.sale_command) = ($1, $2) ORDER BY type
    `, [restaurant.id, recipeSale.clientId])).rows);
    assert.deepEqual(batches, [
      { version: 1, type: 'recipe_consume', amount: '-825', tag: 'FRESH' },
      { version: 1, type: 'recipe_prepare', amount: '825', tag: null },
    ]);
    await post('/sales', { ...recipeSale, clientId: randomUUID() }, 409);
    await post(`/sale-returns/sales/${sold.data.id}`, { clientId: randomUUID(), reason: 'Return recipe item', refunds: [] });
    assert.deepEqual([await stockOf(ingredient.id), await stockOf(dish.id)], ['1.000', '2.000']);
    await post('/sales', { ...recipeSale, clientId: randomUUID() });
    assert.deepEqual([await stockOf(ingredient.id), await stockOf(dish.id)], ['1.000', '0.000']);
    const recipeValuation = await request<Data<{ reconciled: boolean }>>(
      `${path}/inventory/valuation?warehouseId=${location.id}`, 200, { token: owner });
    assert.equal(recipeValuation.data.reconciled, true);

    const { data: registry } = await request<Data<{ presets: Array<{ code: string }>; modules: Array<{ code: string }> }>>(
      '/industry-presets', 200, { token: owner });
    assert.equal(registry.presets.length, 22);
    assert.equal(registry.modules.length, 8);
    const configure = (preset: string, modules: string[], version: number, status = 200) => request<Data<{ version: number }>>(
      `${path}/industry`, status, { token: owner, method: 'PUT', body: { preset, modules, version } });
    await request(`${path}/industry`, 404, { token: cashier });
    await request(`/businesses/${cashierScope.id}/industry`, 403, { token: cashier });
    await configure('retail', [], 0, 409);
    await configure('cafe', ['unknown'], 0, 400);
    assert.equal((await configure('cafe', ['clothing', 'electronics'], 0)).data.version, 1);
    await configure('cafe', ['electronics'], 0, 409);
    const { data: configured } = await request<Data<{ preset: string; modules: string[] }>>(`${path}/industry`, 200, { token: owner });
    assert.deepEqual(configured, { category: 'cafe', preset: 'cafe', version: 1, modules: ['clothing', 'electronics', 'restaurant'] });
    await request(`${path}/restaurant/recipes`, 200, { token: owner });
    await request(`${path}/apparel/styles`, 200, { token: owner });
    await request<Data<{ id: string }>>(`${path}/products`, 201, { token: owner, method: 'POST',
      body: { name: 'Warranty fixture', sku: 'CAFE-WARRANTY', price: '10.00', warrantyDays: 30 } });
    await configure('cafe', ['clothing'], 1, 409);
    await configure('cafe', ['electronics'], 1);
    await request(`${path}/apparel/styles`, 404, { token: owner });
    assert.equal(await stockOf(ingredient.id), '1.000');

    const production = '/restaurant/production';
    const plan = { clientId: randomUUID(), warehouseId: location.id, productId: dish.id, recipeVersion: 1,
      quantity: '2', scheduledDate: '2030-01-15' };
    type Order = { id: string; status: string; plannedQuantity: string; actualQuantity: string | null; cost: string | null;
      movements: Array<{ quantity: string; movementType: string; batches: string[] }> };
    const viewOrder = async (order: string) => (await request<Data<Order>>(`${path}${production}/${order}`, 200, { token: owner })).data;
    await request(`${path}${production}?warehouseId=${location.id}`, 404, { token: cashier });
    await request(`/businesses/${cashierScope.id}${production}`, 403, { token: cashier, method: 'POST', body: plan });
    await post(production, { ...plan, warehouseId: warehouse.id }, 404);
    await post(production, { ...plan, recipeVersion: 2 }, 409);
    await post(production, { ...plan, quantity: '1.5' }, 400);
    const [firstPlan, replayPlan] = await Promise.all([
      post<Data<{ id: string }>>(production, plan), post<Data<{ id: string }>>(production, plan),
    ]);
    assert.deepEqual(replayPlan, firstPlan);
    const orderId = firstPlan.data.id;
    assert.equal((await viewOrder(orderId)).status, 'planned');
    assert.equal(await stockOf(ingredient.id), '1.000');
    await post(production, { ...plan, quantity: '3' }, 409);
    await post(`${production}/${orderId}/post`, { quantity: '1' }, 409);
    assert.equal((await viewOrder(orderId)).status, 'planned');
    const { data: canceled } = await post<Data<{ id: string }>>(production, { ...plan, clientId: randomUUID() });
    await post(`${production}/${canceled.id}/cancel`, {});
    await post(`${production}/${canceled.id}/cancel`, {});
    assert.equal((await viewOrder(canceled.id)).status, 'canceled');
    await post(`${production}/${canceled.id}/post`, { quantity: '1' }, 409);

    await post('/inventory/documents', { kind: 'adjustment', clientId: randomUUID(), warehouseId: location.id, note: 'Ingredients for production',
      items: [{ productId: ingredient.id, direction: 'increase', quantity: '3', unitCost: '3.00', batch: 'PREP' }] });
    await Promise.all([post(`${production}/${orderId}/post`, { quantity: '1' }), post(`${production}/${orderId}/post`, { quantity: '1' })]);
    await post(`${production}/${orderId}/post`, { quantity: '2' }, 409);
    const actual = await viewOrder(orderId);
    assert.deepEqual([actual.status, actual.plannedQuantity, actual.actualQuantity, actual.cost], ['posted', '2.000', '1.000', '8.81']);
    assert.deepEqual(actual.movements.map(({ movementType, quantity, batches }) => [movementType, quantity, batches]), [
      ['recipe_consume', '3.000', ['PREP']], ['recipe_prepare', '1.000', []],
    ]);
    assert.deepEqual([await stockOf(ingredient.id), await stockOf(dish.id)], ['1.000', '1.000']);
    const { data: salesFromProduction } = await post<Data<{ id: string }>>('/sales', {
      ...recipeSale, clientId: randomUUID(), items: [{ productId: dish.id, quantity: '1', unitPrice: '8.25' }],
      payment: { method: 'cash', amount: '8.25' },
    });
    assert.ok(salesFromProduction.id);
    assert.deepEqual([await stockOf(ingredient.id), await stockOf(dish.id)], ['1.000', '0.000']);
    const { data: stale } = await post<Data<{ id: string }>>(production, { ...plan, clientId: randomUUID() });
    await putRecipe(1, ingredient.id);
    await post(`${production}/${stale.id}/post`, { quantity: '1' }, 409);
    assert.equal((await viewOrder(stale.id)).status, 'planned');
    assert.equal((await request<Data<{ reconciled: boolean }>>(
      `${path}/inventory/valuation?warehouseId=${location.id}`, 200, { token: owner })).data.reconciled, true);
  });

  await t.test('forecasts branch revenue from complete local dates and checks access', async () => {
    const target = (await request<Data<Scope>>('/businesses', 201, { token: owner, method: 'POST',
      body: { name: `Forecast API ${randomUUID()}`, category: 'Retail', timeZone: 'Asia/Karachi' } })).data;
    const [site] = target.branches;
    assert.ok(site);
    const [location] = site.warehouses;
    assert.ok(location);
    const path = `/businesses/${target.id}`;
    const forecast = path + '/dashboard/sales-forecast';
    const url = `${forecast}?branchId=${site.id}`;
    type Estimate = { status: string; estimatedTotal: string | null; hasFullWindow: boolean; salesDays: number;
      history: Array<{ date: string; revenue: string; salesCount: number }>;
      estimates: Array<{ date: string; revenue: string }> };
    const get = async (endpoint = url) => (await request<Data<Estimate>>(endpoint, 200, { token: owner })).data;
    const post = <T>(endpoint: string, body: unknown) => request<Data<T>>(path + endpoint, 201, { token: owner, method: 'POST', body });
    await request(url, 401);
    await request(url, 404, { token: cashier });
    await request(`${forecast}?branchId=${branch.id}`, 404, { token: owner });
    await request(forecast, 400, { token: owner });
    await request(url + '&days=30', 400, { token: owner });
    assert.equal((await get()).status, 'insufficient_history');

    await request(path + '/checkout-tax', 200, { token: owner, method: 'PUT', body: { taxRateBps: 1000, expectedTaxRateBps: 0 } });
    const { data: product } = await post<{ id: string }>('/products', { name: 'Forecast SKU', sku: 'FORECAST-1', price: '10.04' });
    await post('/inventory/receipts', { clientId: randomUUID(), warehouseId: location.id, productId: product.id, quantity: '20' });
    const ages = [28, 7, 6, 5, 4, 3, 2, 0];
    const sales = [];
    for (const age of ages) {
      const { data: result } = await post<{ id: string }>('/sales', { branchId: site.id, warehouseId: location.id,
        clientId: randomUUID(), taxRateBps: 1000, items: [{ productId: product.id, quantity: '1', unitPrice: '10.04' }],
        payment: { method: 'cash', amount: '11.04' } });
      sales.push({ id: result.id, age });
    }
    const returnedSale = sales.find(({ age }) => age === 2);
    assert.ok(returnedSale);
    const { data: reversal } = await post<{ id: string }>(`/sale-returns/sales/${returnedSale.id}`,
      { clientId: randomUUID(), reason: 'Forecast return fixture', refunds: [] });

    const fixtures = new Client({ connectionString: localUrl('DATABASE_MIGRATION_URL') });
    await fixtures.connect();
    try {
      // Move only synthetic sales and the return to five minutes after business-local midnight.
      const { rows: [clock] } = await fixtures.query<{ today: string; yesterday: string; first: string }>(`
        SELECT day::text AS today, (day - 1)::text AS yesterday, (day - 28)::text AS first
        FROM (SELECT (now() AT TIME ZONE time_zone)::date AS day FROM pos.businesses WHERE id = $1) local
      `, [target.id]);
      assert.ok(clock);
      const historical = sales.filter(({ age }) => age > 0);
      await fixtures.query(`
        UPDATE pos.sales s SET created_at = ((($4::date - f.age)::timestamp + interval '5 minutes') AT TIME ZONE b.time_zone)
        FROM unnest($2::uuid[], $3::integer[]) f(id, age), pos.businesses b
        WHERE (s.business_id, s.id) = ($1, f.id) AND b.id = s.business_id
      `, [target.id, historical.map(({ id }) => id), historical.map(({ age }) => age), clock.today]);
      await fixtures.query(`
        UPDATE pos.sale_returns r SET created_at = (($3::date::timestamp + interval '5 minutes') AT TIME ZONE b.time_zone)
        FROM pos.businesses b WHERE (r.business_id, r.id) = ($1,$2) AND b.id = r.business_id
      `, [target.id, reversal.id, clock.yesterday]);
      const result = await get();
      assert.equal(result.status, 'estimate');
      assert.equal(result.hasFullWindow, true);
      assert.equal(result.salesDays, 7);
      assert.equal(result.history.length, 28);
      assert.deepEqual(result.history[0], { date: clock.first, revenue: '10.04', salesCount: 1 });
      assert.deepEqual(result.history.at(-1), { date: clock.yesterday, revenue: '-10.04', salesCount: 0 });
      assert.deepEqual(result.estimates[0], { date: clock.today, revenue: '5.02' });
      assert.equal(result.estimatedTotal, '15.06');
      const extended = await get(url + '&days=14');
      assert.equal(extended.estimates.length, 14);
      assert.equal(extended.estimatedTotal, '30.12');
      const period = `from=${clock.first}&through=${clock.yesterday}&branchId=${site.id}`;
      const report = await request<Data<{ totals: Record<string, string | number>; items: unknown[] }>>(
        `${path}/reports/sales?${period}&groupBy=branch`, 200, { token: owner });
      assert.equal(report.data.items.length, 1);
      assert.deepEqual(report.data.totals, { saleCount: 7, returnCount: 1, sales: '70.28', returns: '10.04',
        discount: '0.00', netRevenue: '60.24', tax: '6.00', total: '66.24' });
      for (const groupBy of ['day', 'week', 'month', 'year']) {
        const grouped = await request<Data<{ totals: typeof report.data.totals }>>(
          `${path}/reports/sales?${period}&groupBy=${groupBy}`, 200, { token: owner });
        assert.deepEqual(grouped.data.totals, report.data.totals);
      }
      await request(`${path}/reports/sales?${period}&groupBy=branch`, 404, { token: cashier });
      await request(`${path}/reports/sales?from=2020-01-01&through=2026-01-01`, 400, { token: owner });
      const tenderPath = `${path}/reports/payment-methods`;
      const paid = (await request<Data<PaymentReport>>(`${tenderPath}?${period}`, 200, { token: owner })).data;
      assert.deepEqual(paid.items, [{ method: 'cash', sales: '77.28', returns: '11.04', net: '66.24' }]);
      const returnDay = (await request<Data<PaymentReport>>(
        `${tenderPath}?from=${clock.yesterday}&through=${clock.yesterday}`, 200, { token: owner })).data;
      assert.deepEqual(returnDay.items, [{ method: 'cash', sales: '0.00', returns: '11.04', net: '-11.04' }]);
      await request(`${tenderPath}?${period}`, 404, { token: cashier });
      await request(`${tenderPath}?from=${clock.first}&through=${clock.yesterday}&branchId=${branch.id}`, 404, { token: owner });
      await request(`${tenderPath}?from=0000-01-01&through=0000-02-01`, 400, { token: owner });
      await request(`${tenderPath}?from=2020-01-01&through=2026-01-01`, 400, { token: owner });
      await request(`${path}/reports/transactions?${period}&after=garbage`, 400, { token: owner });
      type Event = { id: string; type: string; postedAt: string; total: string; tax: string; netRevenue: string };
      const events: Event[] = [];
      let next: string | null = null;
      for (let page = 0; page < 4; page++) {
        const { data: listed } = await request<Data<{ next: string | null; items: Event[] }>>(
          `${path}/reports/transactions?${period}&limit=2${next ? `&after=${next}` : ''}`, 200, { token: owner });
        events.push(...listed.items);
        next = listed.next;
      }
      assert.equal(next, null);
      assert.equal(new Set(events.map(({ id }) => id)).size, 8);
      assert.ok(events.every(({ postedAt }) => /\.\d{6}Z$/.test(postedAt)));
      assert.deepEqual(events.at(-1), { id: reversal.id, type: 'return', postedAt: events.at(-1)?.postedAt,
        saleId: returnedSale.id, number: 'INV-000007', branchId: site.id, currency: 'PKR',
        total: '-11.04', tax: '-1.00', discount: '0.00', netRevenue: '-10.04' });

      await fixtures.query("DELETE FROM pos.role_permissions WHERE business_id = $1 AND permission_key = 'dashboard.read'", [target.id]);
      await request(url, 403, { token: owner });
    } finally {
      await fixtures.end();
    }
  });

  await t.test('requires receipt email confirmation and reuses the provider key across failures', async () => {
    const config = ['POS_RESEND_API_KEY', 'POS_RECEIPT_EMAIL_FROM', 'POS_RESEND_TEST_URL'] as const;
    const previous = config.map((name) => process.env[name]);
    const received: Array<{ key: unknown; body: { to: string[]; subject: string; text: string; from: string } }> = [];
    const server = createServer(async (incoming, outgoing) => {
      const chunks = [];
      for await (const chunk of incoming) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      received.push({ key: incoming.headers['idempotency-key'], body });
      outgoing.writeHead(received.length === 1 ? 503 : 200, { 'Content-Type': 'application/json' });
      outgoing.end(JSON.stringify({ id: 'fixture-provider-id' }));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    try {
      process.env.POS_RESEND_API_KEY = 'local-fixture-key';
      process.env.POS_RECEIPT_EMAIL_FROM = 'receipts@pos-pro.test';
      process.env.POS_RESEND_TEST_URL = `http://127.0.0.1:${address.port}/emails`;
      const availability = await request<Data<{ enabled: boolean }>>(`${scope}/receipt-email`, 200, { token: owner });
      assert.equal(availability.data.enabled, true);
      const path = `${scope}/receipt-email/${original.data.id}`;
      const body = { recipient: 'buyer@POS-PRO.test', confirmed: true };
      const send = (status: number, payload = body, token = owner) => request<Data<{ accepted: boolean }>>(path, status, {
        method: 'POST', body: payload, token,
      });
      await send(400, { ...body, confirmed: false });
      await send(404, body, cashier);
      assert.equal(received.length, 0);
      await send(503);
      assert.equal((await send(200)).data.accepted, true);
      assert.equal((await send(200)).data.accepted, true);
      assert.equal(received.length, 2);
      assert.deepEqual(received[0], received[1]);
      assert.match(String(received[0]?.key), /^pos-receipt\/[a-f\d-]{36}$/u);
      assert.deepEqual(received[0]?.body.to, ['buyer@pos-pro.test']);
      assert.equal(received[0]?.body.from, 'receipts@pos-pro.test');
      assert.match(received[0]?.body.text ?? '', /Total PKR 210\.38/);
    } finally {
      config.forEach((name, index) => {
        const oldValue = previous[index];
        if (oldValue === undefined) delete process.env[name];
        else process.env[name] = oldValue;
      });
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  await t.test('applies subscription changes and handles support while preserving tenant boundaries', async () => {
    const path = '/platform/subscriptions';
    const target = `${path}/${business.id}`;
    const subscription = { plan: 'offline', status: 'paused', version: 1, validThrough: null, reason: 'Manual licensing test' };
    const change = (body: typeof subscription, status: number, token = cashier) =>
      request<Data<{ version: number }>>(target, status, { token, method: 'PUT', body });
    await request(path, 401);
    await request(path, 403, { token: owner });
    await change(subscription, 403, owner);
    const supportPath = `${scope}/support/cases`;
    const supportDesk = '/platform/support/cases';
    const supportCase = { id: randomUUID(), subject: 'Checkout activation', message: 'Could you review our plan?' };
    const newCase = (body: typeof supportCase, status = 201) => request(supportPath, status, { token: owner, method: 'POST', body });
    await newCase(supportCase);
    await newCase(supportCase);
    await newCase({ ...supportCase, message: 'Different details' }, 409);
    await request(`${supportDesk}/${supportCase.id}`, 403, { token: owner });
    await request(`/businesses/${cashierScope.id}/support/cases`, 403, { token: cashier });
    await request(`/businesses/${cashierScope.id}/support/cases/${supportCase.id}`, 404, { token: owner });
    const manager = new Client({ connectionString: localUrl('DATABASE_MIGRATION_URL') });
    await manager.connect();
    let granted = false;
    try {
      await manager.query('INSERT INTO pos.platform_administrators (user_id) VALUES ($1)', [cashierProfile.id]);
      granted = true;
      const { data: access } = await request<Data<{ administrator: boolean }>>('/platform/access', 200, { token: cashier });
      assert.equal(access.administrator, true);
      await request(`${scope}/products`, 404, { token: cashier });
      await request(`${supportPath}/${supportCase.id}`, 404, { token: cashier });
      const reply = { requestId: randomUUID(), action: 'message', message: 'We reviewed your request.', version: 1 };
      const postEvent = (eventPath: string, body: typeof reply, token: string, status = 200) =>
        request(`${eventPath}/${supportCase.id}/events`, status, { token, method: 'POST', body });
      await postEvent(supportDesk, reply, cashier);
      await postEvent(supportDesk, reply, cashier);
      await postEvent(supportPath, { ...reply, requestId: randomUUID(), message: 'Stale reply' }, owner, 409);
      await postEvent(supportDesk, { requestId: randomUUID(), action: 'resolve', message: 'Plan verified.', version: 2 }, cashier);
      const filtered = await request<Data<{ items: Array<{ id: string }> }>>(`${supportPath}?status=resolved`, 200, { token: owner });
      assert.ok(filtered.data.items.some((item) => item.id === supportCase.id));
      await postEvent(supportPath, { requestId: randomUUID(), action: 'reopen', message: 'The issue persists.', version: 3 }, owner);
      const conversation = await request<Data<{ status: string; events: Array<{ version: number; author: string; action: string }> }>>(
        `${supportPath}/${supportCase.id}`, 200, { token: owner });
      assert.equal(conversation.data.status, 'open');
      assert.deepEqual(conversation.data.events.map(({ version, author, action }) => [version, author, action]), [
        [4, 'business', 'reopen'], [3, 'platform', 'resolve'], [2, 'platform', 'message'], [1, 'business', 'message'],
      ]);
      const prior = await request<Data<{ events: Array<{ version: number }> }>>(`${supportDesk}/${supportCase.id}?before=2`, 200, { token: cashier });
      assert.deepEqual(prior.data.events.map(({ version }) => version), [1]);
      const { data: listing } = await request<Data<{ items: Array<{ id: string; version: number }> }>>(
        `${path}?q=${business.id}`, 200, { token: cashier });
      assert.equal(listing.items[0]?.id, business.id);
      assert.equal(listing.items[0]?.version, 1);
      assert.equal((await change(subscription, 200)).data.version, 2);
      await change(subscription, 409);
      const denied = await request<{ error: { code: string } }>(`${scope}/sales`, 403, {
        token: owner, method: 'POST', body: { ...sale, clientId: randomUUID() },
      });
      assert.equal(denied.error.code, 'CHECKOUT_UNAVAILABLE');
      const saved = await request<Sale>(`${scope}/sales`, 201, { token: owner, method: 'POST', body: sale });
      assert.equal(saved.data.id, original.data.id);
      await request(`${scope}/sales/${original.data.id}`, 200, { token: owner });
      await request(`${target}/history`, 403, { token: owner });
      const history = await request<Data<Array<{ actorId: string; reason: string; current: { status: string } }>>>(`${target}/history`, 200, { token: cashier });
      assert.deepEqual(history.data.map(({ actorId, reason, current }) => [actorId, reason, current.status]),
        [[cashierProfile.id, subscription.reason, 'paused']]);
      await change({ ...subscription, version: 2, status: 'active', plan: 'standard' }, 200);
      const offline = await request<{ error: { code: string } }>(`${scope}/offline-sync/prepare`, 403, {
        token: owner, method: 'POST', body: { deviceId: randomUUID(), warehouseId: warehouse.id },
      });
      assert.equal(offline.error.code, 'OFFLINE_PLAN_REQUIRED');
      await change({ ...subscription, version: 3, status: 'active' }, 200);
    } finally {
      if (granted) await manager.query('DELETE FROM pos.platform_administrators WHERE user_id = $1', [cashierProfile.id]);
      await manager.end();
    }
    await request(path, 403, { token: cashier });
    await request(supportDesk, 403, { token: cashier });
  });
});
