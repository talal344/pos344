import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { createClient } from '@supabase/supabase-js';
import { Database } from '@pos-pro/database';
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
  type Scope = { id: string; permissions: string[]; branches: Array<{ id: string; warehouses: Array<{ id: string }> }> };
  await request('/health', 200);
  if (process.env.NODE_ENV !== 'production') {
    const document = await request<{ paths: Record<string, unknown> }>('/docs-json', 200);
    assert.ok(document.paths['/api/businesses/{businessId}/products']);
  }
  await request('/me', 401);
  await request('/me', 401, { token: 'invalid' });
  const { data: ownerProfile } = await request<Data<{ id: string }>>('/me', 200, { token: owner });
  const { data: cashierProfile } = await request<Data<{ businesses: Scope[] }>>('/me', 200, { token: cashier });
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
});
