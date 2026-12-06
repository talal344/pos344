import { expect, test, type Page } from '@playwright/test';
import { createClient } from '@supabase/supabase-js';

const owner = process.env.DEMO_OWNER_EMAIL || 'owner@pos-pro.test';
const password = process.env.DEMO_PASSWORD || 'PosPro-local-2026!';

async function signIn(page: Page, email = owner, secret = password) {
  await page.goto('/');
  await page.getByLabel('Email address').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(secret);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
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

test('a verified new account onboards its own business', async ({ page }) => {
  test.skip(process.env.POS_API_AUTH_FIXTURE === '1', 'Requires the real local Supabase Auth admin endpoint.');
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_DEMO_ADMIN_KEY;
  if (!url || !key || !['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname)) {
    throw new Error('Use the local Supabase URL and admin key for this test.');
  }
  const email = `e2e-${Date.now()}@pos-pro.test`;
  const admin = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  const created = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  if (created.error) throw created.error;
  await signIn(page, email);
  await expect(page.getByRole('heading', { name: 'Set up your business' })).toBeVisible();
  await page.getByLabel('Business name').fill('Browser Test Business');
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await page.getByRole('button', { name: 'Create business', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Business overview' })).toBeVisible();
  await expect(page.getByRole('button', { name: /Business: Browser Test Business/ })).toBeVisible();
});

test('mobile uses the top overflow menu', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page);
  await expect(page.getByRole('heading', { name: 'Business overview' })).toBeVisible();
  const nav = page.getByRole('navigation', { name: 'Main navigation' });
  await nav.getByRole('button', { name: 'More' }).click();
  const menu = page.getByRole('dialog', { name: 'More' });
  await menu.getByText('Inventory', { exact: true }).click();
  await menu.getByRole('button', { name: 'Current Stock' }).click();
  await expect(page.getByRole('heading', { name: 'Current stock' })).toBeVisible();
});

test('accepts cash online and recovers an offline command after a page restart', async ({ page, context }) => {
  await signIn(page);
  await expect(page.getByRole('heading', { name: 'Business overview' })).toBeVisible();
  await page.getByRole('button', { name: 'New sale', exact: true }).click();
  const product = page.locator('button.sale-product:enabled').first();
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
  expect((await replay).ok()).toBe(true);
  await expect(page.getByRole('button', { name: 'Sales history', exact: true })).toBeVisible();
  await expect(page.getByText(/Last sale sync/)).toBeVisible();
  await expect(page.getByText('No pending sales')).toBeVisible();
});
