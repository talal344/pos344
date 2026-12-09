import { expect, test, type Page } from '@playwright/test';
import { createClient } from '@supabase/supabase-js';
import { readFile } from 'node:fs/promises';

const owner = process.env.DEMO_OWNER_EMAIL || 'owner@pos-pro.test';
const password = process.env.DEMO_PASSWORD || 'PosPro-local-2026!';

async function signIn(page: Page, email = owner, secret = password) {
  await page.goto('/');
  await page.getByLabel('Email address').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(secret);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
}

test('shows a safe browser fallback for an Android account email link', async ({ page }) => {
  await page.goto('/auth/android?code=fake-callback');
  await expect(page.getByRole('heading', { name: /Open .* on Android/ })).toBeVisible();
  await expect(page).toHaveURL(/\/auth\/android$/);
});

async function openDesktopMenu(page: Page, label: string) {
  const nav = page.getByRole('navigation', { name: 'Main navigation' });
  const root = nav.getByRole('button', { name: label, exact: true });
  if (await root.isVisible()) {
    await root.click();
  } else {
    await nav.getByRole('button', { name: 'More', exact: true }).click();
    await page.getByRole('menuitem', { name: label, exact: true }).hover();
  }
}

async function receiveStockForSku(page: Page, sku: string, amount: string) {
  await page.getByRole('button', { name: 'Check stock', exact: true }).click();
  await page.getByRole('searchbox', { name: 'Search stock' }).fill(sku);
  const row = page.getByRole('row').filter({ has: page.getByRole('cell', { name: sku, exact: true }) });
  await row.getByRole('button', { name: 'Receive stock' }).click();
  const receiving = page.getByRole('dialog', { name: 'Receive stock' });
  await receiving.getByLabel('Quantity received').fill(amount);
  await receiving.getByRole('button', { name: 'Receive stock' }).click();
  await expect(receiving).toBeHidden();
  await expect(page.getByRole('status').filter({ hasText: 'Stock received for' })).toBeVisible();
}

test('opens nested horizontal menus and preserves a product draft between tabs', async ({ page }) => {
  await signIn(page);
  await expect(page.getByRole('heading', { name: 'Business overview' })).toBeVisible();
  const navigation = page.getByRole('navigation', { name: 'Main navigation' });
  await navigation.getByRole('button', { name: 'Products', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Product Catalog' }).hover();
  await page.getByRole('menuitem', { name: 'All Products' }).click();
  await expect(page.getByRole('heading', { name: 'All products' })).toBeVisible();

  const product = `E2E product ${Date.now()}`;
  await page.getByRole('button', { name: 'Add product', exact: true }).first().click();
  await page.getByLabel('Product name').fill(product);
  await page.getByRole('tab', { name: 'Dashboard' }).click();
  await page.getByRole('tab', { name: 'Add Product' }).click();
  await expect(page.getByLabel('Product name')).toHaveValue(product);
  await page.getByRole('button', { name: 'Close Add Product tab' }).click();
  await expect(page.getByRole('dialog', { name: 'Discard unsaved work?' })).toBeVisible();
  await page.getByRole('button', { name: 'Keep editing' }).click();
  await page.getByLabel('SKU', { exact: true }).fill(`E2E-${Date.now()}`);
  await page.getByLabel(/Retail price/).fill('120');
  await page.getByLabel(/Purchase cost/).fill('90');
  await page.getByLabel('Reorder level').fill('1');
  await page.getByRole('button', { name: 'Save product' }).click();
  await expect(page.getByRole('heading', { name: product, exact: true })).toBeVisible();
  await page.getByRole('tab', { name: 'Products', exact: true }).click();
  await page.getByRole('searchbox', { name: 'Search products' }).fill(product);
  await expect(page.getByRole('button', { name: product, exact: false }).first()).toBeVisible();
});

test('creates and renames a category that can be assigned in the product editor', async ({ page }) => {
  await signIn(page);
  await expect(page.getByRole('heading', { name: 'Business overview' })).toBeVisible();
  const navigation = page.getByRole('navigation', { name: 'Main navigation' });
  await navigation.getByRole('button', { name: 'Products', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Product Catalog' }).hover();
  await page.getByRole('menuitem', { name: 'Categories', exact: true }).click();
  await page.getByRole('button', { name: 'Add category', exact: true }).click();
  const category = `Browser category ${Date.now()}`;
  const renamed = `${category} renamed`;
  await page.getByLabel('Category name').fill(category);
  await page.getByRole('button', { name: 'Save category' }).click();
  await page.getByRole('button', { name: `Edit ${category}`, exact: true }).click();
  await page.getByLabel('Category name').fill(renamed);
  await page.getByRole('button', { name: 'Save category' }).click();
  await expect(page.getByRole('cell', { name: renamed, exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Add product', exact: true }).click();
  await page.getByRole('combobox', { name: 'Category', exact: true }).selectOption({ label: renamed });
  const product = `Catalog assignment ${Date.now()}`;
  await page.getByLabel('Product name').fill(product);
  await page.getByLabel('SKU', { exact: true }).fill(`CAT-${Date.now()}`);
  await page.getByLabel(/Retail price/).fill('120');
  await page.getByLabel(/Purchase cost/).fill('90');
  await page.getByLabel('Reorder level').fill('1');
  await page.getByRole('button', { name: 'Save product' }).click();
  await expect(page.getByRole('heading', { name: product })).toBeVisible();
  await expect(page.getByRole('combobox', { name: 'Category', exact: true }).locator('option:checked')).toHaveText(renamed);
});

async function onboard(page: Page, business: string, category?: string) {
  test.skip(process.env.POS_API_AUTH_FIXTURE === '1', 'Requires the real local Supabase Auth admin endpoint.');
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_DEMO_ADMIN_KEY;
  if (!url || !key || !['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname)) {
    throw new Error('Use the local Supabase URL and admin key for this test.');
  }
  const email = `e2e-${crypto.randomUUID()}@pos-pro.test`;
  const admin = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  const created = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  if (created.error) throw created.error;
  await signIn(page, email);
  await expect(page.getByRole('heading', { name: 'Set up your business' })).toBeVisible();
  await page.getByLabel('Business name').fill(business);
  if (category) await page.getByLabel('Business category').selectOption(category);
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await page.getByRole('button', { name: 'Create business', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Business overview' })).toBeVisible();
  await expect(page.getByRole('button', { name: `Business: ${business}` })).toBeVisible();
}

test('a verified new account onboards its own business', async ({ page }) => {
  await onboard(page, 'Browser Test Business', 'supermarket');
  const nav = page.getByRole('navigation', { name: 'Main navigation' });
  await nav.getByRole('button', { name: 'Dashboard', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Analytics' }).hover();
  await page.getByRole('menuitem', { name: 'Sales Forecast' }).click();
  await expect(page.getByText('More sales history needed', { exact: true })).toBeVisible();
  await expect(page.getByRole('table', { name: 'Daily sales estimates' })).toHaveCount(0);
  await openDesktopMenu(page, 'Administration');
  await page.getByRole('menuitem', { name: 'Industry Modules', exact: true }).click();
  const industries = page.getByRole('tabpanel', { name: 'Industry Modules', exact: true });
  await expect(industries.getByLabel('Primary industry')).toHaveValue('supermarket');
  await industries.getByLabel('Restaurant and recipes', { exact: true }).check();
  await industries.getByRole('button', { name: 'Save industry settings' }).click();
  await expect(industries.getByRole('status')).toHaveText('Industry settings saved.');
  await openDesktopMenu(page, 'Sales');
  await page.getByRole('menuitem', { name: 'Transactions', exact: true }).hover();
  await page.getByRole('menuitem', { name: 'Recipes', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Recipes', exact: true })).toBeVisible();
});

test('opens and resolves a support case from the nested Help menu', async ({ page }) => {
  await onboard(page, 'Business support test');
  await openDesktopMenu(page, 'Help');
  await page.getByRole('menuitem', { name: 'Support', exact: true }).hover();
  await page.getByRole('menuitem', { name: 'Support Cases', exact: true }).click();
  await page.getByRole('button', { name: 'New support case' }).click();
  const editor = page.getByRole('dialog', { name: 'New support case' });
  await editor.getByLabel('Subject').fill('Receipt printing question');
  await editor.getByLabel('Message').fill('How do we print from this workstation?');
  await editor.getByRole('button', { name: 'Open support case' }).click();
  const conversation = page.getByRole('dialog', { name: 'Receipt printing question' });
  await expect(conversation.getByText('How do we print from this workstation?')).toBeVisible();
  await conversation.getByLabel('Action').selectOption('resolve');
  await conversation.getByLabel('Message').fill('We found the printer settings.');
  await conversation.getByRole('button', { name: 'Resolve case' }).click();
  await expect(conversation.getByText('We found the printer settings.')).toBeVisible();
  await expect(conversation.getByRole('button', { name: 'Reopen case' })).toBeVisible();
  await conversation.getByRole('button', { name: 'Close dialog' }).click();
  await page.getByLabel('Case status').selectOption('resolved');
  await expect(page.getByRole('button', { name: 'Receipt printing question' })).toBeVisible();
});

test('opens sales forecasting from the top menu and switches forecast periods', async ({ page }) => {
  await signIn(page);
  await expect(page.getByRole('heading', { name: 'Business overview' })).toBeVisible();
  const nav = page.getByRole('navigation', { name: 'Main navigation' });
  await nav.getByRole('button', { name: 'Dashboard', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Analytics' }).hover();
  const load = (days: number) => page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname.endsWith('/dashboard/sales-forecast') && url.searchParams.get('days') === String(days);
  });
  const initial = load(7);
  await page.getByRole('menuitem', { name: 'Sales Forecast' }).click();
  const first = await initial;
  expect(first.ok()).toBe(true);
  await expect(page.getByRole('heading', { name: 'Sales forecast', exact: true })).toBeVisible();
  const estimates = page.getByRole('table', { name: 'Daily sales estimates' });
  const { data } = await first.json() as { data: { status: string } };
  if (data.status === 'estimate') await expect(estimates.getByRole('row')).toHaveCount(8);
  else await expect(page.getByText('More sales history needed', { exact: true })).toBeVisible();
  const extended = load(14);
  await page.getByLabel('Forecast period').selectOption('14');
  expect((await extended).ok()).toBe(true);
  if (data.status === 'estimate') await expect(estimates.getByRole('row')).toHaveCount(15);
  await page.getByText('Completed sales history', { exact: true }).click();
  await expect(page.getByRole('table', { name: 'Completed sales history' }).getByRole('row')).toHaveCount(29);
});

test('groups a custom sales report by branch and downloads its CSV', async ({ page }) => {
  await signIn(page);
  await expect(page.getByRole('heading', { name: 'Business overview' })).toBeVisible();
  await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: 'Dashboard', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Analytics' }).hover();
  const daily = page.waitForResponse((response) => response.url().includes('/reports/sales?') && response.url().includes('groupBy=day'));
  await page.getByRole('menuitem', { name: 'Sales Report' }).click();
  expect((await daily).ok()).toBe(true);
  await page.getByLabel('Report branch').selectOption('');
  await page.getByLabel('Group by').selectOption('branch');
  const result = page.waitForResponse((response) => response.url().includes('/reports/sales?') && response.url().includes('groupBy=branch'));
  await page.getByRole('button', { name: 'Run report' }).click();
  expect((await result).ok()).toBe(true);
  const file = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export CSV' }).click();
  const download = await file;
  expect(download.suggestedFilename()).toMatch(/^sales-report-.*\.csv$/u);
  expect(await readFile(await download.path(), 'utf8')).toContain('"Branch","Sales","Returns","Sales before tax"');
});

test('creates apparel variants, receives stock by SKU and checks out by barcode', async ({ page }) => {
  await onboard(page, 'Clothing Browser Test', 'clothing');
  const nav = page.getByRole('navigation', { name: 'Main navigation' });
  await nav.getByRole('button', { name: 'Products', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Product Catalog' }).hover();
  await page.getByRole('menuitem', { name: 'Apparel Styles', exact: true }).click();
  await page.getByRole('button', { name: 'Add style' }).click();
  const createStyle = page.getByRole('dialog', { name: 'Add apparel style' });
  await createStyle.getByLabel('Style name').fill('Weekend Tee');
  await createStyle.getByLabel('Style code').fill('TEE-01');
  await createStyle.getByRole('button', { name: 'Save style' }).click();
  await expect(page.getByRole('heading', { name: 'Weekend Tee' })).toBeVisible();

  async function addVariant(size: string, barcode: string) {
    await page.getByRole('button', { name: 'Add variant', exact: true }).click();
    const editor = page.getByRole('dialog', { name: 'Add apparel variant' });
    await editor.getByLabel('Size').fill(size);
    await editor.getByLabel('Color').fill('Blue');
    await editor.getByLabel('SKU').fill(`TEE-BLUE-${size}`);
    await editor.getByLabel('Barcode').fill(barcode);
    await editor.getByLabel('Retail price').fill('120.25');
    await editor.getByLabel('Purchase cost').fill('50.00');
    await editor.getByRole('button', { name: 'Save variant' }).click();
    await expect(page.getByRole('button', { name: `TEE-BLUE-${size}`, exact: true })).toBeVisible();
  }
  await addVariant('S', 'APP001');
  await addVariant('M', 'APP002');
  await receiveStockForSku(page, 'TEE-BLUE-M', '3');
  await page.getByRole('tab', { name: 'Apparel Styles', exact: true }).click();
  const medium = page.getByRole('row').filter({ hasText: 'TEE-BLUE-M' });
  await expect(medium.getByRole('cell', { name: '3', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'New sale', exact: true }).click();
  await page.getByRole('searchbox', { name: 'Find sale products' }).fill('APP002');
  await page.getByRole('button', { name: /Weekend Tee · M · Blue/ }).click();
  await page.getByRole('button', { name: 'Record cash payment' }).click();
  const receipt = page.getByRole('dialog', { name: 'Sale receipt' });
  await expect(receipt.getByRole('cell', { name: 'Weekend Tee · M · Blue TEE-BLUE-M', exact: true })).toBeVisible();
  await receipt.getByRole('button', { name: 'Close dialog' }).click();
  await page.getByRole('tab', { name: 'Apparel Styles', exact: true }).click();
  await expect(medium.getByRole('cell', { name: '2', exact: true })).toBeVisible();
  await expect(page.getByRole('row').filter({ hasText: 'TEE-BLUE-S' }).getByRole('cell', { name: '0', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Edit apparel style', exact: true }).click();
  const style = page.getByRole('dialog', { name: 'Edit apparel style' });
  await style.getByLabel('Style name').fill('Weekend Cotton Tee');
  await style.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByRole('heading', { name: 'Weekend Cotton Tee' })).toBeVisible();
  await page.getByRole('button', { name: 'Add variants in bulk' }).click();
  const bulk = page.getByRole('dialog', { name: 'Add variants in bulk' });
  for (const [index, size] of ['XL', '2XL'].entries()) {
    const entry = bulk.getByRole('group', { name: `Variant ${index + 1}` });
    await entry.getByLabel('Size').fill(size);
    await entry.getByLabel('Color').fill('Black');
    await entry.getByLabel('SKU').fill(`TEE-BLACK-${size}`);
    await entry.getByLabel('Retail price').fill('135');
  }
  await bulk.getByRole('button', { name: 'Create variants' }).click();
  await expect(page.getByRole('button', { name: 'TEE-BLACK-2XL', exact: true })).toBeVisible();
});

test('holds a restaurant table order across reload and opens its posted receipt', async ({ page }) => {
  test.setTimeout(90_000);
  page.setDefaultTimeout(10_000);
  await page.route('**/receipt-email', (route) => route.fulfill({ json: { data: { enabled: true } } }));
  const confirmedEmails: unknown[] = [];
  await page.route('**/receipt-email/*', (route) => {
    confirmedEmails.push(route.request().postDataJSON());
    return route.fulfill({ json: { data: { accepted: true } } });
  });
  await onboard(page, 'Restaurant Browser Test', 'restaurant');
  await page.getByRole('button', { name: 'Add product', exact: true }).first().click();
  await page.getByLabel('Product name').fill('Pasta bowl');
  await page.getByLabel('SKU', { exact: true }).fill('PASTA-BOWL');
  await page.getByLabel(/Retail price/).fill('125.50');
  await page.getByLabel(/Purchase cost/).fill('45');
  await page.getByRole('button', { name: 'Save product' }).click();
  await expect(page.getByRole('heading', { name: 'Pasta bowl' })).toBeVisible();
  await receiveStockForSku(page, 'PASTA-BOWL', '2');

  const nav = page.getByRole('navigation', { name: 'Main navigation' });
  await nav.getByRole('button', { name: 'Sales', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Transactions' }).hover();
  await page.getByRole('menuitem', { name: 'Kitchen Board' }).click();
  await page.getByRole('button', { name: 'Add station' }).click();
  const station = page.getByRole('dialog', { name: 'Add kitchen station' });
  await station.getByLabel('Station name').fill('Hot line');
  await station.getByRole('button', { name: 'Save station' }).click();
  await expect(station).toBeHidden();
  await nav.getByRole('button', { name: 'Sales', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Transactions' }).hover();
  await page.getByRole('menuitem', { name: 'Table Orders' }).click();
  await page.getByRole('button', { name: 'Add table' }).click();
  const add = page.getByRole('dialog', { name: 'Add table' });
  await add.getByLabel('Table name').fill('Window 1');
  await add.getByLabel('Dining area').fill('Patio');
  await add.getByLabel('Floor column').fill('2');
  await add.getByLabel('Floor row').fill('1');
  await add.getByRole('button', { name: 'Save table' }).click();
  await page.getByRole('button', { name: 'Floor plan' }).click();
  const floor = page.getByRole('region', { name: 'Restaurant floor plan' });
  await expect(floor.getByRole('heading', { name: 'Patio' })).toBeVisible();
  const floorTable = floor.getByRole('button', { name: /Window 1/ });
  await expect(floorTable).toBeEnabled();
  await expect(floorTable).toContainText('Available');
  await page.getByRole('button', { name: 'Table list' }).click();
  const table = page.getByRole('row').filter({ hasText: 'Window 1' });
  await table.getByRole('button', { name: 'Start order' }).click();
  const order = page.getByRole('dialog', { name: 'Window 1' });
  await order.getByRole('button', { name: /Pasta bowl/ }).click();
  await order.getByLabel('Quantity for Pasta bowl').fill('1.5');
  await order.getByRole('button', { name: 'Hold order' }).click();
  await expect(order).toBeHidden();
  await expect(table.getByRole('button', { name: 'Open order' })).toBeVisible();

  await page.reload();
  await table.getByRole('button', { name: 'Open order' }).click();
  await expect(order.getByLabel('Quantity for Pasta bowl')).toHaveValue('1.500');
  await order.getByLabel('Kitchen station').selectOption({ label: 'Hot line' });
  await order.getByRole('button', { name: 'Send to kitchen' }).click();
  await expect(order.getByText(/Kitchen · Hot line/)).toBeVisible();
  await order.getByRole('button', { name: 'Checkout', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Checkout · Window 1' })).toBeVisible();
  await expect(page.getByLabel('Quantity for Pasta bowl')).toHaveValue('1.500');
  await page.getByRole('tab', { name: 'Table Orders' }).click();
  await table.getByRole('button', { name: 'Open order' }).click();
  await order.getByLabel('Quantity for Pasta bowl').fill('2');
  await order.getByRole('button', { name: 'Hold order' }).click();
  await expect(order).toBeHidden();
  await table.getByRole('button', { name: 'Open order' }).click();
  await order.getByLabel('Kitchen station').selectOption({ label: 'Hot line' });
  await order.getByRole('button', { name: 'Send to kitchen' }).click();
  await expect(order.getByText('queued', { exact: true })).toBeVisible();
  await order.getByRole('button', { name: 'Checkout', exact: true }).click();
  await expect(page.getByLabel('Quantity for Pasta bowl')).toHaveValue('2.000');
  await page.getByRole('button', { name: 'Record cash payment' }).click();
  const receipt = page.getByRole('dialog', { name: 'Sale receipt' });
  await expect(receipt.getByText(/251\.00/).first()).toBeVisible();
  await receipt.getByRole('button', { name: 'Email receipt', exact: true }).click();
  await receipt.getByLabel('Recipient email').fill('guest@pos-pro.test');
  await receipt.getByRole('button', { name: 'Review address' }).click();
  await expect(receipt.getByText('guest@pos-pro.test', { exact: true })).toBeVisible();
  expect(confirmedEmails).toHaveLength(0);
  await receipt.getByRole('button', { name: 'Send receipt email' }).click();
  await expect(receipt.getByRole('status').filter({ hasText: 'email provider accepted' })).toBeVisible();
  expect(confirmedEmails).toEqual([{ recipient: 'guest@pos-pro.test', confirmed: true }]);
  await receipt.getByRole('button', { name: 'Close dialog' }).click();
  await page.getByRole('tab', { name: 'Table Orders' }).click();
  await expect(table.getByRole('button', { name: 'Start order' })).toBeVisible();
  await table.getByRole('button', { name: 'Last receipt' }).click();
  await expect(receipt.getByRole('cell', { name: /Pasta bowl PASTA-BOWL/ })).toBeVisible();
  await receipt.getByRole('button', { name: 'Close dialog' }).click();
  await page.getByRole('tab', { name: 'Kitchen Board' }).click();
  const active = page.getByRole('row').filter({ hasText: 'Order revision 2' });
  await active.getByRole('button', { name: 'Start preparing' }).click();
  await active.getByRole('button', { name: 'Mark ready' }).click();
  await expect(active.getByText('ready', { exact: true })).toBeVisible();
  await active.getByText('Changes from previous ticket', { exact: true }).click();
  await expect(active.getByText('Pasta bowl 1.5 → 2', { exact: true })).toBeVisible();
  await openDesktopMenu(page, 'Products');
  await page.getByRole('menuitem', { name: 'Product Catalog', exact: true }).hover();
  await page.getByRole('menuitem', { name: /^Add Product\b/ }).click();
  const productEditor = page.getByRole('tabpanel', { name: /^Add Product\b/ });
  await productEditor.getByLabel('Product name').fill('Dry pasta');
  await productEditor.getByPlaceholder('e.g. MLK-001').fill('DRY-PASTA');
  await productEditor.getByLabel(/Retail price/).fill('15.00');
  await productEditor.getByLabel(/Purchase cost/).fill('5.00');
  await productEditor.getByRole('button', { name: 'Save product' }).click();
  await expect(page.getByRole('heading', { name: 'Dry pasta' })).toBeVisible();
  await receiveStockForSku(page, 'DRY-PASTA', '5');

  await openDesktopMenu(page, 'Sales');
  await page.getByRole('menuitem', { name: 'Transactions', exact: true }).hover();
  await page.getByRole('menuitem', { name: 'Recipes', exact: true }).click();
  await page.getByRole('button', { name: 'Choose menu item' }).click();
  const chooser = page.getByRole('dialog', { name: 'Choose menu item' });
  await chooser.getByRole('button', { name: /Pasta bowl/ }).click();
  const recipe = page.getByRole('dialog', { name: 'Pasta bowl' });
  await recipe.getByRole('button', { name: /Dry pasta/ }).click();
  await recipe.getByLabel('Quantity of Dry pasta').fill('0.250');
  await recipe.getByRole('button', { name: 'Save recipe' }).click();
  const recipes = page.getByRole('tabpanel', { name: 'Recipes', exact: true });
  await expect(recipes.getByRole('row').filter({ hasText: 'Pasta bowl' })).toContainText('Dry pasta · 0.25');

  await openDesktopMenu(page, 'Sales');
  await page.getByRole('menuitem', { name: /^New POS Sale\b/ }).click();
  await page.getByRole('button', { name: /Pasta bowl.*available to sell/ }).click();
  await page.getByRole('button', { name: 'Record cash payment' }).click();
  await expect(receipt.getByText(/125\.50/).first()).toBeVisible();
  await receipt.getByRole('button', { name: 'Close dialog' }).click();
  await openDesktopMenu(page, 'Inventory');
  await page.getByRole('menuitem', { name: 'Stock Reports', exact: true }).hover();
  await page.getByRole('menuitem', { name: 'Stock Movement History', exact: true }).click();
  const consumption = page.getByRole('row').filter({ hasText: 'Dry pasta' }).filter({ hasText: 'recipe consume' });
  await expect(consumption).toContainText('-0.25');
  await expect(consumption).toContainText('INV-000002');

  await openDesktopMenu(page, 'Inventory');
  await page.getByRole('menuitem', { name: 'Stock Operations', exact: true }).hover();
  await page.getByRole('menuitem', { name: 'Production Orders', exact: true }).click();
  await page.getByRole('button', { name: 'Plan production' }).click();
  const plan = page.getByRole('dialog', { name: 'Plan production' });
  await plan.getByRole('button', { name: /Pasta bowl/ }).click();
  await plan.getByLabel('Planned quantity').fill('2');
  await plan.getByRole('button', { name: 'Save plan' }).click();
  const production = page.getByRole('dialog', { name: 'Production order' });
  await production.getByRole('button', { name: 'Record yield' }).click();
  await production.getByLabel('Actual yield').fill('1');
  await production.getByRole('button', { name: 'Post to stock' }).click();
  await expect(production.getByText('posted', { exact: true })).toBeVisible();
  await expect(production.getByRole('row').filter({ hasText: 'Dry pasta' })).toContainText('0.5');
  await expect(production.getByRole('row').filter({ hasText: 'Pasta bowl' })).toContainText('Prepared');
  await production.getByRole('button', { name: 'Close', exact: true }).click();

  await openDesktopMenu(page, 'Sales');
  await page.getByRole('menuitem', { name: /^New POS Sale\b/ }).click();
  await page.getByRole('button', { name: /Pasta bowl.*available to sell/ }).click();
  await page.getByRole('button', { name: 'Record cash payment' }).click();
  await expect(receipt.getByText(/125\.50/).first()).toBeVisible();
  await receipt.getByRole('button', { name: 'Close dialog' }).click();
  await page.getByRole('tab', { name: 'Stock Movements', exact: true }).click();
  await expect(consumption).toHaveCount(2);
  await expect(consumption.filter({ hasText: 'Production order' })).toContainText('-0.5');
});

test('looks up an electronics warranty and follows a serial through a return', async ({ page }) => {
  await onboard(page, 'Electronics Browser Test', 'electronics');
  await page.getByRole('button', { name: 'Add product', exact: true }).first().click();
  await page.getByLabel('Product name').fill('Warranty browser device');
  await page.getByLabel('SKU', { exact: true }).fill('WARRANTY-DEVICE');
  await page.getByLabel(/Retail price/).fill('125');
  await page.getByLabel(/Purchase cost/).fill('50');
  await page.getByLabel('Warranty period (days)').fill('365');
  await page.getByRole('button', { name: 'Save product' }).click();
  await expect(page.getByRole('heading', { name: 'Warranty browser device' })).toBeVisible();

  const nav = page.getByRole('navigation', { name: 'Main navigation' });
  await nav.getByRole('button', { name: 'Inventory', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Stock Operations' }).hover();
  await page.getByRole('menuitem', { name: 'Stock Adjustments' }).click();
  await page.getByRole('button', { name: 'New adjustment' }).click();
  const adjustment = page.getByRole('dialog', { name: 'New adjustment', exact: true });
  await adjustment.getByRole('button', { name: /Warranty browser device/ }).click();
  await adjustment.getByLabel('Direction for Warranty browser device').selectOption('increase');
  await adjustment.getByLabel('Reason').fill('Received serialized device');
  await adjustment.getByText('Batch, expiry or serials', { exact: true }).click();
  await adjustment.getByLabel('Serial numbers').fill('BROWSER-WAR-01');
  await adjustment.getByRole('button', { name: 'Post adjustment' }).click();
  const stock = page.getByRole('dialog', { name: 'Stock adjustment', exact: true });
  await expect(stock.getByText(/BROWSER-WAR-01/)).toBeVisible();
  await stock.getByRole('button', { name: 'Close dialog' }).click();

  await page.getByRole('button', { name: 'New sale', exact: true }).click();
  await page.getByRole('button', { name: /Warranty browser device WARRANTY-DEVICE/ }).click();
  await page.getByRole('button', { name: 'Record cash payment' }).click();
  await page.getByRole('dialog', { name: 'Sale receipt' }).getByRole('button', { name: 'Close dialog' }).click();
  await nav.getByRole('button', { name: 'Sales', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Transactions' }).hover();
  await page.getByRole('menuitem', { name: 'Serial Warranties' }).click();
  await page.getByRole('searchbox', { name: 'Serial number' }).fill('browser-war-01');
  await page.getByRole('button', { name: 'Look up serial' }).click();
  const row = page.getByRole('row').filter({ hasText: 'BROWSER-WAR-01' });
  await expect(row.getByText('Active', { exact: true })).toBeVisible();
  await row.getByRole('button', { name: 'Open claim' }).click();
  const intake = page.getByRole('dialog', { name: 'Open warranty claim' });
  await intake.getByLabel('Reported problem').fill('Power button sticks');
  await intake.getByRole('button', { name: 'Record claim' }).click();
  await page.getByRole('button', { name: 'View warranty claims' }).click();
  await page.getByRole('button', { name: 'View claim', exact: true }).click();
  const claim = page.getByRole('dialog', { name: 'Warranty claim history' });
  await expect(claim.getByText('Power button sticks', { exact: true })).toBeVisible();
  await claim.getByLabel('Next status').selectOption('in_repair');
  await claim.getByLabel('Service note').fill('Inspecting the switch');
  await claim.getByRole('button', { name: 'Save update' }).click();
  await expect(claim.getByText('Inspecting the switch', { exact: true })).toBeVisible();
  await claim.getByRole('button', { name: 'Close dialog' }).click();
  await page.getByRole('tab', { name: 'Serial Warranties' }).click();
  await row.getByRole('button', { name: 'INV-000001', exact: true }).click();
  const receipt = page.getByRole('dialog', { name: 'Sale receipt', exact: true });
  await expect(receipt.getByText(/BROWSER-WAR-01/)).toBeVisible();
  await receipt.getByRole('button', { name: 'Record full return' }).click();
  const returns = page.getByRole('dialog', { name: 'Record full return' });
  await returns.getByLabel('Return reason').fill('Electronics test return');
  await returns.getByRole('checkbox').check();
  await returns.getByRole('button', { name: 'Post full return' }).click();
  await page.getByRole('dialog', { name: 'Sale return receipt' }).getByRole('button', { name: 'Close dialog' }).click();
  await receipt.getByRole('button', { name: 'Close dialog' }).click();
  await expect(row.getByText('Returned', { exact: true })).toBeVisible();
});

test('reads posted journal lines and exports a running cash balance from the top menu', async ({ page }) => {
  test.setTimeout(60_000);
  await onboard(page, 'Ledger Browser Test');
  await page.getByRole('button', { name: 'Add product', exact: true }).first().click();
  await page.getByLabel('Product name').fill('Ledger test item');
  await page.getByLabel('SKU', { exact: true }).fill('LEDGER-ITEM');
  await page.getByLabel(/Retail price/).fill('10.25');
  await page.getByLabel(/Purchase cost/).fill('2.10');
  await page.getByRole('button', { name: 'Save product', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Ledger test item' })).toBeVisible();
  await receiveStockForSku(page, 'LEDGER-ITEM', '3');

  await page.getByRole('button', { name: 'New sale', exact: true }).click();
  await page.getByRole('button', { name: /Ledger test item LEDGER-ITEM/ }).click();
  await page.getByRole('button', { name: 'Record cash payment' }).click();
  const receipt = page.getByRole('dialog', { name: 'Sale receipt', exact: true });
  await expect(receipt.getByText('INV-000001', { exact: true })).toBeVisible();
  await receipt.getByRole('button', { name: 'Close dialog' }).click();

  await openDesktopMenu(page, 'Accounts');
  await page.getByRole('menuitem', { name: 'Journal Entries', exact: true }).click();
  await page.getByRole('button', { name: /INV-000001/ }).click();
  const journal = page.getByRole('dialog', { name: 'Journal entry', exact: true });
  await expect(journal.getByRole('row').filter({ hasText: '1000 · Cash' })).toContainText(/10\.25/);
  await expect(journal.getByRole('row').filter({ hasText: '5000 · Cost of Goods Sold' })).toContainText(/2\.10/);
  await journal.getByRole('button', { name: 'Close dialog' }).click();

  await openDesktopMenu(page, 'Accounts');
  await page.getByRole('menuitem', { name: 'General Ledger', exact: true }).click();
  await page.getByRole('combobox', { name: 'Account', exact: true }).selectOption('1200');
  await page.getByRole('button', { name: 'Run report' }).click();
  await expect(page.locator('.page-subtitle').filter({ hasText: '1200 · Inventory' })).toBeVisible();
  await expect(page.locator('dl[aria-label="Account totals"]')).toContainText(/4\.20/);

  await openDesktopMenu(page, 'Accounts');
  await page.getByRole('menuitem', { name: 'Cashbook', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Cashbook', exact: true })).toBeVisible();
  await expect(page.getByRole('row').filter({ hasText: 'INV-000001' }).getByRole('cell').last()).toHaveText(/10\.25/);
  const [download] = await Promise.all([
    page.waitForEvent('download'), page.getByRole('button', { name: 'Export this page', exact: true }).click(),
  ]);
  expect(download.suggestedFilename()).toMatch(/^cashbook-/);
  expect(await readFile(await download.path(), 'utf8')).toMatch(/"Running balance"[\s\S]*"10\.25"/);
});

test('exports financial statements and closes a completed accounting date', async ({ page }) => {
  await onboard(page, 'Accounting Browser Test');
  const nav = page.getByRole('navigation', { name: 'Main navigation' });
  const accounting = nav.getByRole('button', { name: 'Accounts', exact: true });
  await accounting.click();
  await page.getByRole('menuitem', { name: 'Reports', exact: true }).hover();
  await page.getByRole('menuitem', { name: 'Financial Statements', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Trial balance' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Profit and loss' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Balance sheet' })).toBeVisible();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export CSV' }).click();
  expect((await download).suggestedFilename()).toMatch(/^financial-statements-.*\.csv$/);

  await accounting.click();
  await page.getByRole('menuitem', { name: 'Controls', exact: true }).hover();
  await page.getByRole('menuitem', { name: 'Financial Period Closing', exact: true }).click();
  const date = page.getByLabel('Close through date');
  await expect(date).toBeVisible();
  const yesterday = await date.getAttribute('max');
  expect(yesterday).toBeTruthy();
  await date.fill(yesterday!);
  await page.getByRole('button', { name: 'Review close' }).click();
  await page.getByRole('dialog', { name: 'Close accounting period' }).getByRole('button', { name: 'Close period' }).click();
  await expect(page.getByText(/Closed through /)).toBeVisible();
  await page.reload();
  await expect(page.getByText(/Closed through /)).toBeVisible();
});

test('charges a named customer and records a partial receivable payment', async ({ page }) => {
  test.setTimeout(60_000);
  await onboard(page, 'Receivables Browser Test');
  await page.getByRole('button', { name: 'Add customer', exact: true }).click();
  await page.getByLabel('Customer name', { exact: true }).fill('Browser credit account');
  await page.getByRole('button', { name: 'Save customer', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Browser credit account', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Add product', exact: true }).first().click();
  await page.getByLabel('Product name').fill('Credit browser item');
  await page.getByLabel('SKU', { exact: true }).fill('BROWSER-CREDIT');
  await page.getByLabel(/Retail price/).fill('50');
  await page.getByRole('button', { name: 'Save product' }).click();
  await expect(page.getByRole('heading', { name: 'Credit browser item', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Check stock', exact: true }).click();
  await page.getByRole('button', { name: 'Receive stock', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Receive stock' }).click();
  await expect(page.getByText(/Stock received for Credit browser item/)).toBeVisible();
  await page.getByRole('button', { name: 'New sale', exact: true }).click();
  await page.locator('button.sale-product').filter({ hasText: 'Credit browser item' }).click();
  await page.getByLabel('Payment method').selectOption('on_account');
  await expect(page.getByRole('button', { name: 'Charge customer account' })).toBeDisabled();
  await page.getByRole('button', { name: 'Select customer', exact: true }).click();
  await page.getByRole('searchbox', { name: 'Find checkout customer' }).fill('Browser credit');
  await page.getByRole('dialog').getByRole('button', { name: 'Browser credit account' }).click();
  await page.getByRole('button', { name: 'Charge customer account' }).click();
  const receipt = page.getByRole('dialog', { name: 'Sale receipt' });
  await expect(receipt.getByText('Charged to account', { exact: true })).toBeVisible();
  await receipt.getByRole('button', { name: 'Close dialog' }).click();
  await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: 'Accounts', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Receivables', exact: true }).hover();
  await page.getByRole('menuitem', { name: 'Customer Receivables', exact: true }).click();
  await page.getByRole('button', { name: 'INV-000001', exact: true }).click();
  await page.getByRole('button', { name: 'Record customer payment' }).click();
  await page.getByLabel('Payment amount').fill('15.25');
  await page.getByRole('button', { name: 'Post customer payment' }).click();
  await expect(page.getByRole('dialog', { name: 'Customer receivable', exact: true }).getByText(/34\.75/)).toBeVisible();
});

test('mobile uses the top overflow menu', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page);
  await expect(page.getByRole('heading', { name: 'Business overview' })).toBeVisible();
  const nav = page.getByRole('navigation', { name: 'Main navigation' });
  await nav.getByRole('button', { name: 'More' }).click();
  const menu = page.getByRole('dialog', { name: 'More' });
  await menu.getByText('Inventory', { exact: true }).click();
  await menu.getByRole('link', { name: 'Current Stock' }).click();
  await expect(page.getByRole('heading', { name: 'Current stock' })).toBeVisible();
});

test('uses the desktop More flyout, route access and permission-aware shortcuts', async ({ page, browser }) => {
  await page.setViewportSize({ width: 860, height: 760 });
  await signIn(page);
  await expect(page.getByRole('heading', { name: 'Business overview' })).toBeVisible();
  const nav = page.getByRole('navigation', { name: 'Main navigation' });
  const more = nav.getByRole('button', { name: 'More', exact: true });
  await more.focus();
  await page.keyboard.press('Enter');
  const reports = page.getByRole('menuitem', { name: 'Reports', exact: true });
  if (await reports.isVisible()) {
    await reports.focus();
    await page.keyboard.press('ArrowRight');
  } else {
    await page.keyboard.press('Escape');
    await nav.getByRole('button', { name: 'Reports', exact: true }).click();
  }
  await page.getByRole('menuitem', { name: 'Sales Reports', exact: true }).hover();
  await page.getByRole('menuitem', { name: 'Monthly Sales', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Monthly sales', exact: true })).toBeVisible();
  await expect(page.getByLabel('Group by')).toHaveValue('month');
  await expect(page).toHaveURL(/view=sales-monthly/);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Monthly sales', exact: true })).toBeVisible();

  await page.keyboard.press('Alt+3');
  await expect(page.getByRole('heading', { name: 'All products' })).toBeVisible();
  await nav.getByRole('button', { name: 'Products', exact: true }).click();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toHaveCount(0);
  await expect(nav.getByRole('button', { name: 'Products', exact: true })).toBeFocused();

  const cashierContext = await browser.newContext();
  try {
    const cashierPage = await cashierContext.newPage();
    await signIn(cashierPage, process.env.DEMO_CASHIER_EMAIL || 'cashier@pos-pro.test');
    await expect(cashierPage.getByRole('navigation', { name: 'Main navigation' })).toBeVisible();
    await cashierPage.goto('/?view=profit-loss');
    await expect(cashierPage.getByRole('navigation', { name: 'Main navigation' })).toBeVisible();
    await expect(cashierPage.getByRole('heading', { name: 'Profit and loss statement' })).toHaveCount(0);
    await cashierPage.keyboard.press('Alt+4');
    await expect(cashierPage.getByRole('tab', { name: 'Add Product', exact: true })).toHaveCount(0);
  } finally { await cashierContext.close(); }
});

test('exports the catalog and applies server-side warehouse stock filters', async ({ page }) => {
  await signIn(page);
  await expect(page.getByRole('heading', { name: 'Business overview' })).toBeVisible();
  const nav = page.getByRole('navigation', { name: 'Main navigation' });
  await nav.getByRole('button', { name: 'Products', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Bulk Operations', exact: true }).hover();
  await page.getByRole('menuitem', { name: 'Export Products', exact: true }).click();
  const offered = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download CSV' }).click();
  const download = await offered;
  expect(download.suggestedFilename()).toMatch(/^products-active-/);
  const contents = await readFile(await download.path(), 'utf8');
  expect(contents).toContain('"Name","SKU","Barcode"');
  await page.goto('/?view=stock-empty');
  await expect(page.getByRole('heading', { name: 'Out of stock', exact: true })).toBeVisible();
  const quantities = page.getByRole('row').filter({ has: page.getByRole('cell') }).getByRole('cell').nth(2);
  await expect(quantities).toHaveText('0');
  await page.goto('/?view=chart-of-accounts');
  await expect(page.getByRole('heading', { name: 'Chart of accounts' })).toBeVisible();
  await expect(page.getByRole('row').filter({ has: page.getByRole('rowheader', { name: '1000', exact: true }) })).toContainText('Cash');
});

test('accepts cash online and recovers an offline command after a page restart', async ({ page, context }) => {
  await onboard(page, 'Cash Replay Browser Test');
  await page.getByRole('button', { name: 'Add product', exact: true }).first().click();
  await page.getByLabel('Product name').fill('Cash replay item');
  await page.getByLabel('SKU', { exact: true }).fill('REPLAY-TEST');
  await page.getByLabel(/Retail price/).fill('30');
  await page.getByRole('button', { name: 'Save product' }).click();
  await expect(page.getByRole('heading', { name: 'Cash replay item', exact: true })).toBeVisible();
  await receiveStockForSku(page, 'REPLAY-TEST', '3');
  await page.getByRole('button', { name: 'New sale', exact: true }).click();
  const product = page.getByRole('button', { name: /Cash replay item REPLAY-TEST/ });
  await product.click();
  await page.getByRole('button', { name: 'Record cash payment' }).click();
  await expect(page.getByRole('button', { name: 'Print receipt' })).toBeVisible();
  await page.getByRole('button', { name: 'Close dialog' }).click();
  await product.click();

  await page.evaluate(() => navigator.serviceWorker.ready);
  await context.setOffline(true);
  await page.getByRole('button', { name: 'Record cash payment' }).click();
  await expect(page.getByText(/Saved on this device/)).toBeVisible();
  await page.reload();
  await expect(page.getByText(/Reconnect to verify this session/)).toBeVisible();
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);

  const replay = page.waitForResponse((response) =>
    response.request().method() === 'POST' && /\/businesses\/[^/]+\/sales$/.test(new URL(response.url()).pathname));
  await context.setOffline(false);
  await page.reload();
  const posted = await replay;
  expect(posted.ok(), await posted.text()).toBe(true);
  const { data: accepted } = await posted.json();
  await expect(page.getByRole('button', { name: 'Sales history', exact: true })).toBeVisible();
  await expect(page.getByText(/Last sale sync/)).toBeVisible();
  const queueButton = page.getByRole('button', { name: 'No pending sales' });
  await expect(queueButton).toBeVisible();
  await page.reload();
  await queueButton.click();
  const queue = page.getByRole('dialog', { name: 'Sale synchronization' });
  const receiptButton = queue.getByRole('button', { name: `View receipt ${accepted.number}`, exact: true });
  await expect(receiptButton).toBeVisible();
  await context.setOffline(true);
  await expect(receiptButton).toBeDisabled();
  await context.setOffline(false);
  const lookup = page.waitForResponse(`${posted.url()}/${accepted.id}`);
  await receiptButton.click();
  expect((await lookup).ok()).toBe(true);
  const receipt = page.getByRole('dialog', { name: 'Sale receipt', exact: true });
  await expect(receipt.getByText(accepted.number, { exact: true })).toBeVisible();
  await expect(receipt.getByText('Cash payment', { exact: true })).toBeVisible();
  await expect(receipt.getByRole('button', { name: 'Print receipt' })).toBeVisible();
});

test('runs approved cash checkout from the saved catalog after an offline restart', async ({ page, context }) => {
  test.setTimeout(60_000);
  await onboard(page, 'Offline Device Browser Test');
  await page.getByRole('button', { name: 'Add product', exact: true }).first().click();
  await page.getByLabel('Product name').fill('Prepared warehouse item');
  await page.getByLabel('SKU', { exact: true }).fill('OFFLINE-PREPARED');
  await page.getByLabel(/Retail price/).fill('30');
  await page.getByRole('button', { name: 'Save product' }).click();
  await expect(page.getByRole('heading', { name: 'Prepared warehouse item' })).toBeVisible();
  await page.getByRole('button', { name: 'Check stock', exact: true }).click();
  await page.getByRole('button', { name: 'Receive stock', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Receive stock' }).click();
  await expect(page.getByText(/Stock received for Prepared warehouse item/)).toBeVisible();

  await openDesktopMenu(page, 'Settings');
  await page.getByRole('menuitem', { name: 'Checkout', exact: true }).hover();
  await page.getByRole('menuitem', { name: 'Offline Devices', exact: true }).click();
  await page.getByLabel('Browser name').fill('Prepared browser');
  await page.getByRole('button', { name: 'Register this browser', exact: true }).click();
  await page.getByRole('button', { name: 'Prepare Main warehouse', exact: true }).click();
  await expect(page.getByText('Offline checkout prepared for Main warehouse.')).toBeVisible();
  await page.evaluate(() => navigator.serviceWorker.ready);
  await context.setOffline(true);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'New POS sale', exact: true })).toBeVisible();
  await page.getByRole('searchbox', { name: 'Find sale products' }).fill('OFFLINE-PREPARED');
  await expect(page.getByText(/Using the saved warehouse catalog/)).toBeVisible();
  const preparedProduct = page.getByRole('button', { name: /Prepared warehouse item OFFLINE-PREPARED/ });
  await preparedProduct.click();
  await page.getByRole('button', { name: 'Record cash payment', exact: true }).click();
  await expect(page.getByText(/Saved on this device/)).toBeVisible();
  await page.reload();
  await expect(preparedProduct).toBeDisabled();

  const replay = page.waitForResponse((response) => response.request().method() === 'POST' &&
    /\/businesses\/[^/]+\/sales$/.test(new URL(response.url()).pathname));
  await context.setOffline(false);
  expect((await replay).ok()).toBe(true);
  await page.getByRole('button', { name: 'No pending sales', exact: true }).click();
  await page.getByRole('button', { name: 'View receipt INV-000001', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Sale receipt', exact: true }).getByText('Prepared warehouse item')).toBeVisible();
});

test('keeps an offline sale for review after the server rejects a changed price', async ({ page, context }) => {
  test.setTimeout(60_000);
  await onboard(page, 'Sync Conflict Browser Test');
  await page.getByRole('button', { name: 'Add product', exact: true }).first().click();
  await page.getByLabel('Product name').fill('Offline review item');
  await page.getByLabel('SKU', { exact: true }).fill('SYNC-REVIEW');
  await page.getByLabel(/Retail price/).fill('25.00');
  const created = page.waitForResponse((response) =>
    response.request().method() === 'POST' && /\/businesses\/[^/]+\/products$/.test(new URL(response.url()).pathname));
  await page.getByRole('button', { name: 'Save product' }).click();
  const productResponse = await created;
  expect(productResponse.ok()).toBe(true);
  const { data: product } = await productResponse.json();
  const authorization = await productResponse.request().headerValue('authorization');
  expect(authorization).toBeTruthy();
  await page.getByRole('button', { name: 'Check stock', exact: true }).click();
  await page.getByRole('button', { name: 'Receive stock', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Receive stock' }).click();
  await expect(page.getByText(/Stock received for Offline review item/)).toBeVisible();
  await page.getByRole('button', { name: 'New sale', exact: true }).click();
  await page.locator('button.sale-product').filter({ hasText: 'Offline review item' }).click();
  await context.setOffline(true);
  await page.getByRole('button', { name: 'Record cash payment' }).click();
  await expect(page.getByText(/Saved on this device/)).toBeVisible();

  const changed = await page.request.patch(`${productResponse.url()}/${product.id}`, {
    headers: { authorization: authorization! }, data: { price: '30.00', version: product.version },
  });
  expect(changed.ok()).toBe(true);
  await context.setOffline(false);
  const reviewButton = page.getByRole('button', { name: '0 pending · 1 for review' });
  await expect(reviewButton).toBeVisible();
  await page.reload();
  await reviewButton.click();
  const queue = page.getByRole('dialog', { name: 'Sale synchronization' });
  await expect(queue.getByText('The price of Offline review item changed.')).toBeVisible();
  await expect(queue.getByRole('button', { name: 'Retry pending sales' })).toBeDisabled();
  await expect(queue.getByRole('button', { name: /View receipt/ })).toHaveCount(0);
  await queue.getByRole('button', { name: 'Close dialog' }).click();
  await page.getByRole('button', { name: 'Sales history', exact: true }).click();
  await expect(page.getByText('No sales recorded')).toBeVisible();
  await openDesktopMenu(page, 'Settings');
  await page.getByRole('menuitem', { name: 'Checkout', exact: true }).hover();
  await page.getByRole('menuitem', { name: 'Offline Devices', exact: true }).click();
  await page.getByRole('button', { name: 'Resolve review', exact: true }).click({ timeout: 20_000 });
  await page.getByLabel('Resolution', { exact: true }).fill('Returned the customer cash and kept the item in stock.');
  await page.getByRole('button', { name: 'Record resolution', exact: true }).click();
  await expect(page.getByText('Manager resolution recorded.')).toBeVisible();
  await page.reload();
  await page.getByRole('button', { name: 'No pending sales', exact: true }).click();
  await expect(queue.getByText('Returned the customer cash and kept the item in stock.', { exact: false })).toBeVisible();
});

test('records confirmed external payments and displays the reference on receipts', async ({ page, context }) => {
  await signIn(page);
  await expect(page.getByRole('heading', { name: 'Business overview' })).toBeVisible();
  const sku = `PAY-${crypto.randomUUID()}`;
  await page.getByRole('button', { name: 'Add product', exact: true }).first().click();
  await page.getByLabel('Product name').fill('External payment test item');
  await page.getByLabel('SKU', { exact: true }).fill(sku);
  await page.getByLabel(/Retail price/).fill('25');
  await page.getByRole('button', { name: 'Save product' }).click();
  await expect(page.getByRole('heading', { name: 'External payment test item', exact: true })).toBeVisible();
  await receiveStockForSku(page, sku, '2');
  await page.getByRole('button', { name: 'New sale', exact: true }).click();
  await page.getByRole('searchbox', { name: 'Find sale products' }).fill(sku);
  const product = page.getByRole('button', { name: new RegExp(sku) });
  await product.click();
  await page.getByLabel('Payment method').selectOption('card');
  const cardPayment = page.getByRole('button', { name: 'Record card payment' });
  await expect(cardPayment).toBeDisabled();
  const reference = `terminal-${crypto.randomUUID()}`;
  await page.getByLabel('Payment reference').fill(reference);
  await context.setOffline(true);
  await expect(cardPayment).toBeDisabled();
  await context.setOffline(false);
  await cardPayment.click();
  await expect(page.getByRole('dialog').getByText('Card payment', { exact: true })).toBeVisible();
  await expect(page.getByRole('dialog').getByText(reference, { exact: false })).toBeVisible();
  await page.getByRole('button', { name: 'Close dialog' }).click();

  await product.click();
  await expect(page.getByLabel('Payment method')).toHaveValue('cash');
  await page.getByLabel('Payment method').selectOption('bank_transfer');
  await page.getByLabel('Payment reference').fill(`transfer-${crypto.randomUUID()}`);
  await page.getByRole('button', { name: 'Record bank transfer payment' }).click();
  await expect(page.getByRole('dialog').getByText('Bank transfer payment', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Close dialog' }).click();
  await page.getByRole('button', { name: 'Sales history', exact: true }).click();
  const latestReceipt = page.getByRole('row').filter({ hasText: 'Walk-in' }).first().getByRole('button');
  await latestReceipt.click();
  await expect(page.getByRole('dialog').getByText('Bank transfer payment', { exact: true })).toBeVisible();
});

test('allocates an exact split payment and shows each amount on the receipt', async ({ page, context }) => {
  await signIn(page);
  await expect(page.getByRole('heading', { name: 'Business overview' })).toBeVisible();
  await page.getByRole('button', { name: 'New sale', exact: true }).click();
  await page.locator('button.sale-product:enabled').first().click();
  const totalText = await page.locator('.checkout-summary > div')
    .filter({ has: page.getByText('Total', { exact: true }) }).locator('strong').textContent();
  const totalMinor = BigInt(totalText?.replace(/[^0-9]/g, '') ?? '0');
  expect(totalMinor).toBeGreaterThan(1n);
  const cardMinor = totalMinor - 1n;
  const cardAmount = `${cardMinor / 100n}.${String(cardMinor % 100n).padStart(2, '0')}`;
  await page.getByRole('combobox', { name: 'Payment method', exact: true }).selectOption('split');
  const record = page.getByRole('button', { name: 'Record split payment' });
  await expect(record).toBeDisabled();
  await page.getByLabel('Payment 1 amount').fill('0.01');
  await page.getByLabel('Payment 2 amount').fill(cardAmount);
  await expect(record).toBeDisabled();
  await page.getByRole('button', { name: 'Add payment', exact: true }).click();
  await page.getByRole('combobox', { name: 'Payment 3 method', exact: true }).selectOption('bank_transfer');
  await page.getByLabel('Payment 3 amount').fill('0.01');
  await expect(page.getByText('Over by', { exact: true })).toBeVisible();
  await expect(record).toBeDisabled();
  await page.getByRole('button', { name: 'Remove payment 3', exact: true }).click();
  const reference = `split-${crypto.randomUUID()}`;
  await page.getByLabel('Payment 2 reference').fill(reference);
  await context.setOffline(true);
  await expect(record).toBeDisabled();
  await context.setOffline(false);
  await record.click();

  const receipt = page.getByRole('dialog', { name: 'Sale receipt' });
  await expect(receipt.getByText('Cash payment', { exact: true })).toBeVisible();
  await expect(receipt.getByText('Card payment', { exact: true })).toBeVisible();
  await expect(receipt.getByText(`Reference ${reference}`, { exact: true })).toBeVisible();
  await expect(receipt.getByText('Total paid', { exact: true })).toBeVisible();
  await page.emulateMedia({ media: 'print' });
  await expect(receipt.getByText(`Reference ${reference}`, { exact: true })).toBeVisible();
  await page.emulateMedia({ media: 'screen' });
  await receipt.getByRole('button', { name: 'Close dialog' }).click();
  await page.getByRole('button', { name: 'Sales history', exact: true }).click();
  await page.getByRole('row').filter({ hasText: 'Walk-in' }).first().getByRole('button').click();
  await expect(receipt.getByText(`Reference ${reference}`, { exact: true })).toBeVisible();
  await receipt.getByRole('button', { name: 'Close dialog' }).click();

  await openDesktopMenu(page, 'Reports');
  await page.getByRole('menuitem', { name: 'Sales Reports', exact: true }).hover();
  await page.getByRole('menuitem', { name: 'Payment Method Reports', exact: true }).click();
  const tenderReport = page.getByRole('tabpanel', { name: 'Payment Method Reports', exact: true });
  const table = tenderReport.getByRole('table', { name: 'Payment method totals' });
  await expect(table.getByRole('rowheader', { name: 'Card', exact: true })).toBeVisible();
  await expect(table.getByRole('rowheader', { name: 'Cash', exact: true })).toBeVisible();
  await tenderReport.getByLabel('Report branch').selectOption('');
  const summary = page.waitForResponse((response) => response.url().includes('/reports/payment-methods?') &&
    !new URL(response.url()).searchParams.has('branchId'));
  await tenderReport.getByRole('button', { name: 'Run report', exact: true }).click();
  expect((await summary).ok()).toBe(true);
  const file = page.waitForEvent('download');
  await tenderReport.getByRole('button', { name: 'Export CSV', exact: true }).click();
  const downloaded = await file;
  expect(downloaded.suggestedFilename()).toMatch(/^payment-methods-.*\.csv$/u);
  const csv = await readFile(await downloaded.path(), 'utf8');
  expect(csv).toContain('"Payment method","Sales amount","Return amount","Net amount"');
  expect(csv).toContain('"Card",');
});

test('configures checkout tax from the top menu and shows adjustments in the printable receipt', async ({ page }) => {
  await onboard(page, 'Tax Checkout Test');
  await openDesktopMenu(page, 'Settings');
  await page.getByRole('menuitem', { name: 'Checkout', exact: true }).hover();
  await page.getByRole('menuitem', { name: 'Checkout Tax', exact: true }).click();
  await page.getByLabel('Sales tax rate (%)').fill('8.25');
  await page.getByRole('button', { name: 'Save tax rate' }).click();
  await expect(page.getByText('Checkout tax rate saved.')).toBeVisible();

  await page.getByRole('button', { name: 'Add product', exact: true }).first().click();
  await page.getByLabel('Product name').fill('Tax test item');
  await page.getByLabel('SKU', { exact: true }).fill('TAX-E2E');
  await page.getByLabel(/Retail price/).fill('140.25');
  await page.getByLabel(/Purchase cost/).fill('80.01');
  await page.getByRole('button', { name: 'Save product' }).click();
  await expect(page.getByRole('heading', { name: 'Tax test item' })).toBeVisible();
  await page.getByRole('button', { name: 'Check stock', exact: true }).click();
  await page.getByRole('button', { name: 'Receive stock', exact: true }).click();
  await page.getByRole('dialog').getByLabel('Quantity received').fill('2.5');
  await page.getByRole('dialog').getByRole('button', { name: 'Receive stock' }).click();
  await expect(page.getByText(/Stock received for Tax test item/)).toBeVisible();

  await page.getByRole('button', { name: 'New sale', exact: true }).click();
  await page.locator('button.sale-product').filter({ hasText: 'Tax test item' }).click();
  await page.getByLabel('Quantity for Tax test item').fill('0.5');
  await page.getByLabel('Discount (PKR)').fill('70.13');
  await expect(page.getByRole('button', { name: 'Record cash payment' })).toBeDisabled();
  await page.getByLabel('Discount (PKR)').fill('0.13');
  await page.getByRole('button', { name: 'Record cash payment' }).click();
  const receipt = page.getByRole('dialog', { name: 'Sale receipt' });
  await expect(receipt.getByText('Sales tax (8.25%)')).toBeVisible();
  for (const amount of ['70.13', '0.13', '5.78', '75.78']) await expect(receipt.getByText(new RegExp(`(?<![\\d.])${amount.replace('.', '\\.')}\\b`)).first()).toBeVisible();
  await expect(receipt.getByRole('button', { name: 'Print receipt' })).toBeVisible();
  await page.emulateMedia({ media: 'print' });
  await expect(receipt.getByText('Sales tax (8.25%)')).toBeVisible();
  await expect(receipt.getByText('Discount', { exact: true })).toBeVisible();
  await page.emulateMedia({ media: 'screen' });
  await page.getByRole('button', { name: 'Close dialog' }).click();
  await page.getByRole('button', { name: 'Sales history', exact: true }).click();
  await page.getByRole('button', { name: 'INV-000001' }).click();
  await expect(receipt.getByText('Sales tax (8.25%)')).toBeVisible();
});

test('receives a supplier order, transfers batch stock, counts it and reconciles valuation', async ({ page }) => {
  test.setTimeout(90_000);
  await onboard(page, 'Purchasing and Inventory Browser Test');
  const menu = async (root: string, entry: string, submenu?: string) => {
    await openDesktopMenu(page, root);
    if (submenu) await page.getByRole('menuitem', { name: submenu, exact: true }).hover();
    await page.getByRole('menuitem', { name: entry, exact: true }).click();
  };
  const close = async (title: string) => {
    await page.getByRole('dialog', { name: title, exact: true }).getByRole('button', { name: 'Close dialog', exact: true }).click();
  };

  await menu('Administration', 'Warehouse Management');
  await page.getByRole('button', { name: 'Add warehouse', exact: true }).click();
  await page.getByLabel('Warehouse name').fill('Second stockroom');
  await page.getByLabel('Warehouse code').fill('SECOND');
  await page.getByRole('button', { name: 'Save warehouse' }).click();
  await expect(page.getByRole('cell', { name: 'Second stockroom', exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Add product', exact: true }).first().click();
  await page.getByLabel('Product name').fill('Traceable test item');
  await page.getByLabel('SKU', { exact: true }).fill('INV-E2E-TRACKED');
  await page.getByLabel(/Retail price/).fill('20.00');
  await page.getByLabel(/Purchase cost/).fill('10.00');
  await page.getByRole('button', { name: 'Save product' }).click();
  await expect(page.getByRole('heading', { name: 'Traceable test item' })).toBeVisible();

  await menu('Purchases', 'Suppliers');
  await page.getByRole('button', { name: 'Add supplier', exact: true }).click();
  await page.getByLabel('Supplier name').fill('Test Goods Supplier');
  await page.getByRole('button', { name: 'Save supplier' }).click();
  await expect(page.getByRole('button', { name: 'Test Goods Supplier', exact: true })).toBeVisible();

  await menu('Purchases', 'Purchase Orders', 'Purchase Documents');
  await page.getByRole('button', { name: 'New purchase order', exact: true }).click();
  let dialog = page.getByRole('dialog', { name: 'New purchase order', exact: true });
  await dialog.getByRole('combobox', { name: 'Supplier', exact: true }).selectOption({ label: 'Test Goods Supplier' });
  await dialog.getByRole('button', { name: /Traceable test item/ }).click();
  await dialog.getByLabel('Order quantity for Traceable test item').fill('3');
  await dialog.getByRole('button', { name: 'Create purchase order' }).click();
  dialog = page.getByRole('dialog', { name: 'Purchase order', exact: true });
  await dialog.getByRole('button', { name: 'Receive goods' }).click();
  dialog = page.getByRole('dialog', { name: 'Receive goods', exact: true });
  await dialog.getByLabel('Receive quantity for Traceable test item').fill('2');
  await dialog.getByText('Batch, expiry or serials', { exact: true }).click();
  await dialog.getByLabel('Batch code').fill('BROWSER-LOT');
  await dialog.getByLabel('Expiry date').fill('2099-12-01');
  await dialog.getByRole('button', { name: 'Post goods received note' }).click();
  dialog = page.getByRole('dialog', { name: 'Goods received note', exact: true });
  await expect(dialog.getByText(/BROWSER-LOT/)).toBeVisible();
  await expect(dialog.getByRole('cell', { name: /20\.00/ })).toBeVisible();
  await close('Goods received note');
  await expect(page.getByRole('dialog', { name: 'Purchase order', exact: true }).getByText('partially received', { exact: false })).toBeVisible();
  await close('Purchase order');

  await menu('Accounts', 'Supplier Invoices', 'Payables');
  await page.getByRole('button', { name: 'Record supplier invoice' }).click();
  dialog = page.getByRole('dialog', { name: 'Record supplier invoice' });
  await dialog.getByRole('checkbox', { name: /Test Goods Supplier/ }).check();
  await dialog.getByLabel('Supplier invoice number').fill('BROWSER-SUP-001');
  await dialog.getByLabel('Payment due date').fill('2099-12-01');
  await dialog.getByRole('button', { name: 'Post supplier invoice' }).click();
  dialog = page.getByRole('dialog', { name: 'Supplier invoice', exact: true });
  await dialog.getByRole('button', { name: 'Record supplier payment' }).click();
  dialog = page.getByRole('dialog', { name: 'Record supplier payment' });
  await dialog.getByLabel('Payment amount').fill('7.50');
  await dialog.getByRole('button', { name: 'Post supplier payment' }).click();
  await expect(page.getByRole('dialog', { name: 'Supplier invoice', exact: true }).getByText(/12\.50/)).toBeVisible();
  await close('Supplier invoice');

  await menu('Inventory', 'Stock Transfers', 'Stock Operations');
  await page.getByRole('button', { name: 'New transfer', exact: true }).click();
  dialog = page.getByRole('dialog', { name: 'New transfer', exact: true });
  await dialog.getByRole('combobox', { name: 'Destination warehouse', exact: true }).selectOption({ label: 'Second stockroom' });
  await dialog.getByRole('button', { name: /Traceable test item/ }).click();
  await dialog.getByRole('combobox', { name: 'Batch or serial for Traceable test item', exact: true }).selectOption({ label: 'BROWSER-LOT · 2' });
  await dialog.getByLabel('Reason').fill('Move one unit to the stockroom');
  await dialog.getByRole('button', { name: 'Post transfer' }).click();
  await expect(page.getByRole('dialog', { name: 'Stock transfer', exact: true }).getByText(/Second stockroom/)).toBeVisible();
  await close('Stock transfer');

  await menu('Inventory', 'Stock Adjustments', 'Stock Operations');
  await page.getByRole('button', { name: 'New adjustment', exact: true }).click();
  dialog = page.getByRole('dialog', { name: 'New adjustment', exact: true });
  await dialog.getByRole('button', { name: /Traceable test item/ }).click();
  await dialog.getByRole('combobox', { name: 'Direction for Traceable test item', exact: true }).selectOption('increase');
  await dialog.getByLabel('Reason').fill('Found one untracked unit');
  await dialog.getByRole('button', { name: 'Post adjustment' }).click();
  await expect(page.getByRole('dialog', { name: 'Stock adjustment', exact: true }).getByRole('cell', { name: /10\.00/ }).first()).toBeVisible();
  await close('Stock adjustment');

  await menu('Inventory', 'Physical Stock Counting', 'Stock Operations');
  await page.getByRole('button', { name: 'New stock count', exact: true }).click();
  dialog = page.getByRole('dialog', { name: 'New stock count', exact: true });
  await dialog.getByRole('button', { name: /Traceable test item/ }).click();
  await dialog.getByLabel('Counted quantity for Traceable test item').fill('2');
  await dialog.getByLabel('Reason').fill('Cycle count after transfer');
  await dialog.getByRole('button', { name: 'Post stock count' }).click();
  await expect(page.getByRole('dialog', { name: 'Stock count', exact: true }).getByRole('cell', { name: '0', exact: true })).toBeVisible();
  await close('Stock count');

  await menu('Inventory', 'Batches, Expiry and Serials', 'Tracking');
  await page.getByRole('button', { name: 'BROWSER-LOT', exact: true }).click();
  dialog = page.getByRole('dialog', { name: 'Batch BROWSER-LOT', exact: true });
  await expect(dialog.getByRole('cell', { name: 'Second stockroom', exact: true })).toBeVisible();
  await close('Batch BROWSER-LOT');
  await menu('Inventory', 'Inventory Valuation', 'Stock Reports');
  await expect(page.getByText('reconciled', { exact: true })).toBeVisible();
});

test('records a cash return from the original receipt and lists it under Sales', async ({ page }) => {
  test.setTimeout(60_000);
  await onboard(page, 'Sale Return Browser Test');
  const navigation = page.getByRole('navigation', { name: 'Main navigation' });
  await navigation.getByRole('button', { name: 'Sales', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Cash Register', exact: true }).hover();
  await page.getByRole('menuitem', { name: 'Cash Registers', exact: true }).click();
  await page.getByRole('button', { name: 'Open cash register' }).click();
  await page.getByLabel('Drawer name').fill('Return drawer');
  await page.getByLabel('Opening cash').fill('50');
  await page.getByRole('button', { name: 'Start shift' }).click();
  await expect(page.getByRole('button', { name: 'Close register', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Add product', exact: true }).first().click();
  await page.getByLabel('Product name').fill('Return browser item');
  await page.getByLabel('SKU', { exact: true }).fill('RETURN-E2E');
  await page.getByLabel(/Retail price/).fill('25.00');
  await page.getByLabel(/Purchase cost/).fill('12.50');
  await page.getByRole('button', { name: 'Save product' }).click();
  await expect(page.getByRole('heading', { name: 'Return browser item' })).toBeVisible();
  await page.getByRole('button', { name: 'Check stock', exact: true }).click();
  await page.getByRole('button', { name: 'Receive stock', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Receive stock' }).click();
  await expect(page.getByText(/Stock received for Return browser item/)).toBeVisible();

  await page.getByRole('button', { name: 'New sale', exact: true }).click();
  await page.locator('button.sale-product').filter({ hasText: 'Return browser item' }).click();
  await page.getByRole('button', { name: 'Record cash payment' }).click();
  await expect(page.getByRole('dialog', { name: 'Sale receipt', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Close dialog' }).click();
  await page.getByRole('button', { name: 'Sales history', exact: true }).click();
  await page.getByRole('button', { name: 'INV-000001', exact: true }).click();
  await page.getByRole('button', { name: 'Record full return' }).click();
  const form = page.getByRole('dialog', { name: 'Record full return' });
  await form.getByLabel('Return reason').fill('Customer returned the item');
  await expect(form.getByRole('button', { name: 'Post full return' })).toBeDisabled();
  await form.getByRole('checkbox').check();
  await form.getByRole('button', { name: 'Post full return' }).click();

  const returned = page.getByRole('dialog', { name: 'Sale return receipt' });
  await expect(returned.getByText('Customer returned the item')).toBeVisible();
  await expect(returned.getByText('Total refunded')).toBeVisible();
  await expect(returned.getByText('Cash refund', { exact: true })).toBeVisible();
  await returned.getByRole('button', { name: 'Close dialog' }).click();
  const original = page.getByRole('dialog', { name: 'Sale receipt', exact: true });
  await expect(original.getByText('returned', { exact: true })).toBeVisible();
  await original.getByRole('button', { name: 'Close dialog' }).click();

  await navigation.getByRole('button', { name: 'Sales', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Transactions', exact: true }).hover();
  await page.getByRole('menuitem', { name: 'Sales Returns', exact: true }).click();
  await expect(page.getByRole('cell', { name: 'Customer returned the item', exact: true })).toBeVisible();
  await page.getByRole('tab', { name: 'Cash Registers', exact: true }).click();
  await page.getByRole('button', { name: 'Close register', exact: true }).click();
  await page.getByLabel('Counted cash').fill('49.50');
  await page.getByRole('dialog', { name: 'Close cash register', exact: true })
    .getByRole('button', { name: 'Close cash register', exact: true }).click();
  const drawer = page.getByRole('row', { name: /Return drawer/ });
  await expect(drawer.getByText('Closed')).toBeVisible();
  await expect(drawer.getByRole('cell', { name: /25\.00/ })).toHaveCount(2);
  await expect(drawer.getByRole('cell', { name: /-PKR\s?0\.50/ })).toBeVisible();

  await page.getByRole('button', { name: 'New sale', exact: true }).click();
  await page.locator('button.sale-product').filter({ hasText: 'Return browser item' }).click();
  await page.getByRole('button', { name: 'Record cash payment' }).click();
  await page.getByRole('dialog', { name: 'Sale receipt' }).getByRole('button', { name: 'Close dialog' }).click();
  await page.getByRole('button', { name: 'Sales history', exact: true }).click();
  await page.getByRole('button', { name: 'INV-000002', exact: true }).click();
  await page.getByRole('button', { name: 'Record partial return' }).click();
  const partial = page.getByRole('dialog', { name: 'Record partial return' });
  await partial.getByLabel('Return quantity for Return browser item').fill('0.5');
  await partial.getByRole('button', { name: 'Review refund' }).click();
  await expect(partial.getByText(/Total refund .*12\.50/)).toBeVisible();
  await partial.getByLabel('Return reason').fill('Returned half');
  await partial.getByRole('checkbox').check();
  await partial.getByRole('button', { name: 'Post partial return' }).click();
  const partialReceipt = page.getByRole('dialog', { name: 'Sale return receipt' });
  await expect(partialReceipt.getByText('Returned half')).toBeVisible();
  await expect(partialReceipt.getByRole('cell', { name: '0.5', exact: true })).toBeVisible();
  await partialReceipt.getByRole('button', { name: 'Close dialog' }).click();
  await expect(page.getByRole('dialog', { name: 'Sale receipt' }).getByText('partially returned', { exact: true })).toBeVisible();
});

test('records drawer cash in and out, reverses a movement and reconciles the closing report', async ({ page }) => {
  test.setTimeout(60_000);
  await onboard(page, 'Drawer Transfer Browser Test');
  async function registerMenu(entry: string) {
    await openDesktopMenu(page, 'Sales');
    await page.getByRole('menuitem', { name: 'Cash Register', exact: true }).hover();
    await page.getByRole('menuitem', { name: entry, exact: true }).click();
  }

  await registerMenu('Open Register');
  const drawer = page.getByRole('dialog', { name: 'Open cash register', exact: true });
  await drawer.getByLabel('Drawer name').fill('Transfer drawer');
  await drawer.getByLabel('Opening cash').fill('50');
  await drawer.getByRole('button', { name: 'Start shift' }).click();
  await expect(drawer).toBeHidden();

  await registerMenu('Cash In');
  const cashIn = page.getByRole('tabpanel', { name: 'Cash In', exact: true });
  for (const expected of ['70.25', '90.50']) {
    await cashIn.getByLabel(/Amount/).fill('20.25');
    await cashIn.getByLabel('Reason', { exact: true }).fill('Reserve float');
    await cashIn.getByRole('button', { name: 'Record cash in' }).click();
    await expect(cashIn.getByText(new RegExp(`Expected drawer cash.*${expected.replace('.', '\\.')}\\b`))).toBeVisible();
  }
  await registerMenu('Cash Out');
  const cashOut = page.getByRole('tabpanel', { name: 'Cash Out', exact: true });
  await cashOut.getByLabel(/Amount/).fill('9.25');
  await cashOut.getByLabel('Reason', { exact: true }).fill('Drop to reserve');
  await cashOut.getByRole('button', { name: 'Record cash out' }).click();
  await expect(cashOut.getByText(/Expected drawer cash.*81\.25/)).toBeVisible();
  const original = cashOut.getByRole('row').filter({ hasText: 'Drop to reserve' });
  await original.getByRole('button', { name: 'Reverse transfer' }).click();
  await cashOut.getByLabel('Reversal reason').fill('Drop was cancelled');
  await cashOut.getByRole('button', { name: 'Post reversal' }).click();
  await expect(original.getByText('Reversed', { exact: true })).toBeVisible();
  await expect(cashOut.getByText(/Expected drawer cash.*90\.50/)).toBeVisible();

  await registerMenu('Close Register');
  await page.getByRole('button', { name: 'Close register', exact: true }).click();
  const count = page.getByRole('dialog', { name: 'Close cash register', exact: true });
  await count.getByLabel('Counted cash').fill('90.50');
  await count.getByRole('button', { name: 'Close cash register', exact: true }).click();
  await expect(count).toBeHidden();
  await registerMenu('Daily Closing Report');
  const report = page.getByRole('row').filter({ hasText: 'Transfer drawer' });
  await expect(report).toContainText(/49\.75/);
  await expect(report).toContainText(/90\.50/);
  await expect(report.getByRole('cell').nth(9)).toHaveText(/0\.00/);
  await report.getByRole('button', { name: 'Cash movements for Transfer drawer' }).click();
  const history = page.getByRole('dialog', { name: 'Drawer cash movements' });
  await expect(history.getByText('Drop was cancelled', { exact: true })).toBeVisible();
  await expect(history.getByRole('button', { name: 'Reverse transfer' })).toHaveCount(0);
});

test('reconciles physical branch reserve cash against drawer movements', async ({ page }) => {
  test.setTimeout(60_000);
  await onboard(page, 'Cash Reserve Browser Test');
  await openDesktopMenu(page, 'Accounts');
  await page.getByRole('menuitem', { name: 'Controls', exact: true }).hover();
  await page.getByRole('menuitem', { name: 'Cash Reserve Reconciliation', exact: true }).click();
  const reserve = page.getByRole('tabpanel', { name: 'Cash Reserve Reconciliation', exact: true });
  await reserve.getByRole('button', { name: 'Record opening cash', exact: true }).click();
  const opening = page.getByRole('dialog', { name: 'Record opening cash', exact: true });
  await opening.getByLabel(/Counted reserve cash/).fill('100.00');
  await opening.getByRole('button', { name: 'Save count', exact: true }).click();
  await expect(reserve.getByRole('status').filter({ hasText: 'Opening cash recorded.' })).toBeVisible();

  async function registerMenu(entry: string) {
    await openDesktopMenu(page, 'Sales');
    await page.getByRole('menuitem', { name: 'Cash Register', exact: true }).hover();
    await page.getByRole('menuitem', { name: entry, exact: true }).click();
  }
  await registerMenu('Open Register');
  const drawer = page.getByRole('dialog', { name: 'Open cash register', exact: true });
  await drawer.getByLabel('Drawer name').fill('Reserve test drawer');
  await drawer.getByLabel('Opening cash').fill('50.00');
  await drawer.getByRole('button', { name: 'Start shift' }).click();
  await expect(drawer).toBeHidden();
  for (const movement of [
    { label: 'Cash In', amount: '20.00', reason: 'Drawer float' },
    { label: 'Cash Out', amount: '5.00', reason: 'Reserve deposit' },
  ]) {
    await registerMenu(movement.label);
    const form = page.getByRole('tabpanel', { name: movement.label, exact: true });
    await form.getByLabel(/Amount/).fill(movement.amount);
    await form.getByLabel('Reason', { exact: true }).fill(movement.reason);
    await form.getByRole('button', { name: `Record ${movement.label.toLowerCase()}`, exact: true }).click();
    await expect(form.getByRole('status').filter({ hasText: /recorded\./ })).toBeVisible();
  }

  await page.getByRole('tab', { name: 'Cash Reserve Reconciliation', exact: true }).click();
  await reserve.getByRole('button', { name: 'Record reserve count', exact: true }).click();
  const count = page.getByRole('dialog', { name: 'Record reserve count', exact: true });
  await expect(count.getByText(/Expected reserve cash.*85\.00/)).toBeVisible();
  await count.getByLabel(/Counted reserve cash/).fill('84.75');
  await expect(count.getByRole('button', { name: 'Save count', exact: true })).toBeDisabled();
  await count.getByLabel('Reason for difference').fill('Short by twenty-five cents');
  await count.getByRole('button', { name: 'Save count', exact: true }).click();
  await expect(count).toBeHidden();
  const saved = reserve.getByRole('row').filter({ hasText: 'Short by twenty-five cents' });
  await expect(saved.getByRole('cell').nth(6)).toHaveText(/-.*0\.25/);
  await saved.getByRole('button', { name: 'View movements', exact: true }).click();
  const movements = page.getByRole('dialog', { name: 'Reserve drawer movements', exact: true });
  await expect(movements.getByRole('row').filter({ hasText: 'Drawer float' })).toContainText('Issued to drawer');
  await expect(movements.getByRole('row').filter({ hasText: 'Reserve deposit' })).toContainText('Received from drawer');
});

test('posts a balanced manual journal and opens its linked reversal', async ({ page }) => {
  test.setTimeout(60_000);
  await onboard(page, 'Manual journal browser test');
  await openDesktopMenu(page, 'Accounts');
  await page.getByRole('menuitem', { name: 'Journal Entries', exact: true }).click();
  await page.getByRole('button', { name: 'New manual journal', exact: true }).click();
  const form = page.getByRole('dialog', { name: 'New manual journal', exact: true });
  const debitAccount = form.getByRole('combobox', { name: 'Account 1', exact: true });
  await expect(debitAccount.getByRole('option', { name: '1200 · Inventory', exact: true })).toHaveCount(0);
  await form.getByLabel('Description', { exact: true }).fill('Manual accounting test');
  await debitAccount.selectOption('5200');
  await form.getByLabel(/^Amount 1/).fill('12.30');
  await form.getByRole('combobox', { name: 'Account 2', exact: true }).selectOption('1000');
  await form.getByLabel(/^Amount 2/).fill('12.35');
  await expect(form.getByRole('button', { name: 'Post journal' })).toBeDisabled();
  await form.getByRole('button', { name: 'Add line', exact: true }).click();
  await form.getByRole('combobox', { name: 'Account 3', exact: true }).selectOption('1020');
  await form.getByLabel(/^Amount 3/).fill('0.05');
  await form.getByRole('button', { name: 'Post journal' }).click();

  const detail = page.getByRole('dialog', { name: 'Journal entry', exact: true });
  await expect(detail.getByText('Manual accounting test', { exact: true })).toBeVisible();
  const expense = detail.getByRole('row').filter({ hasText: 'Operating Expenses' });
  await expect(expense.getByRole('cell').nth(0)).toHaveText(/12\.30/);
  await detail.getByRole('button', { name: 'Reverse manual journal', exact: true }).click();
  const reversal = page.getByRole('dialog', { name: 'Reverse manual journal', exact: true });
  await reversal.getByLabel('Reason for reversal', { exact: true }).fill('Correct account allocation');
  await reversal.getByRole('button', { name: 'Post reversal' }).click();
  await expect(detail.getByText('Correct account allocation', { exact: true })).toBeVisible();
  await expect(expense.getByRole('cell').nth(1)).toHaveText(/12\.30/);
  await detail.getByRole('button', { name: 'View original journal', exact: true }).click();
  await expect(detail.getByText('Manual accounting test', { exact: true })).toBeVisible();
  await expect(detail.getByRole('button', { name: 'View reversal', exact: true })).toBeVisible();
  await expect(detail.getByRole('button', { name: 'Reverse manual journal', exact: true })).toHaveCount(0);
});

test('matches a bank statement and keeps its evidence after reopening', async ({ page }) => {
  test.setTimeout(60_000);
  await onboard(page, 'Bank reconciliation browser test');
  await openDesktopMenu(page, 'Accounts');
  await page.getByRole('menuitem', { name: 'Journal Entries', exact: true }).click();
  await page.getByRole('button', { name: 'New manual journal', exact: true }).click();
  const journal = page.getByRole('dialog', { name: 'New manual journal', exact: true });
  await journal.getByLabel('Description', { exact: true }).fill('Deposit on the bank statement');
  await journal.getByRole('combobox', { name: 'Account 1', exact: true }).selectOption('1020');
  await journal.getByLabel(/^Amount 1/).fill('10.30');
  await journal.getByRole('combobox', { name: 'Account 2', exact: true }).selectOption('3000');
  await journal.getByLabel(/^Amount 2/).fill('10.30');
  await journal.getByRole('button', { name: 'Post journal', exact: true }).click();
  const entry = page.getByRole('dialog', { name: 'Journal entry', exact: true });
  await expect(entry.getByText('Deposit on the bank statement', { exact: true })).toBeVisible();
  await entry.getByRole('button', { name: 'Close dialog', exact: true }).click();

  await openDesktopMenu(page, 'Accounts');
  await page.getByRole('menuitem', { name: 'Bank Reconciliation', exact: true }).click();
  const reconciliation = page.getByRole('tabpanel', { name: 'Bank Reconciliation', exact: true });
  await reconciliation.getByRole('button', { name: 'Reconcile statement', exact: true }).click();
  const statement = page.getByRole('dialog', { name: 'Reconcile bank statement', exact: true });
  await statement.getByLabel(/^Opening balance/).fill('-0.05');
  await statement.getByLabel(/^Ending balance/).fill('10.26');
  await statement.getByRole('button', { name: 'Load bank movements', exact: true }).click();
  const deposit = statement.getByRole('checkbox', { name: /^Match Deposit on the bank statement/ });
  await deposit.check();
  const save = statement.getByRole('button', { name: 'Save reconciliation', exact: true });
  await expect(save).toBeDisabled();
  await statement.getByLabel(/^Ending balance/).fill('10.25');
  await save.click();
  await expect(reconciliation.getByRole('status')).toHaveText('Bank statement reconciled.');
  await reconciliation.getByRole('button', { name: 'Reopen', exact: true }).click();
  const reopen = page.getByRole('dialog', { name: 'Reopen bank statement', exact: true });
  await reopen.getByLabel('Reason for reopening', { exact: true }).fill('Correction from the bank');
  await reopen.getByRole('button', { name: 'Reopen statement', exact: true }).click();
  await expect(reconciliation.getByRole('cell', { name: 'Reopened', exact: true })).toBeVisible();
  await reconciliation.getByRole('button', { name: 'View statement', exact: true }).click();
  const history = page.getByRole('dialog', { name: 'Bank statement', exact: true });
  await expect(history.getByText(/Correction from the bank/)).toBeVisible();
  await expect(history.getByRole('row').filter({ hasText: 'Deposit on the bank statement' })).toContainText(/10\.30/);
  await history.getByRole('button', { name: 'Close', exact: true }).click();
  await reconciliation.getByRole('button', { name: 'Reconcile statement', exact: true }).click();
  await statement.getByRole('button', { name: 'Load bank movements', exact: true }).click();
  await expect(deposit).toBeVisible();
  await expect(deposit).not.toBeChecked();
});
