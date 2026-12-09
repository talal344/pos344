import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { createClient } from '@supabase/supabase-js';
import { Client } from 'pg';

const local = (value: string | undefined) => value && ['localhost', '127.0.0.1', '[::1]'].includes(new URL(value).hostname);

async function platformSignIn(page: Page, email: string, password: string) {
  await page.goto('/admin');
  await page.getByLabel('Email address').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
}

test('opens the separate platform console and saves an audited subscription change', async ({ page, context, request }) => {
  const { SUPABASE_URL, SUPABASE_DEMO_ADMIN_KEY, DATABASE_MIGRATION_URL } = process.env;
  test.skip(!local(SUPABASE_URL) || !local(DATABASE_MIGRATION_URL) || !SUPABASE_DEMO_ADMIN_KEY, 'Requires isolated local Auth and PostgreSQL.');
  const authOptions = { auth: { autoRefreshToken: false, persistSession: false } };
  const auth = createClient(SUPABASE_URL!, SUPABASE_DEMO_ADMIN_KEY!, authOptions);
  const workspaceAuth = createClient(SUPABASE_URL!, process.env.SUPABASE_PUBLISHABLE_KEY || process.env.SUPABASE_ANON_KEY || '', authOptions);
  const owner = process.env.DEMO_OWNER_EMAIL || 'owner@pos-pro.test';
  const password = process.env.DEMO_PASSWORD || 'PosPro-local-2026!';
  const adminEmail = `platform-${randomUUID()}@pos-pro.test`;
  const adminPassword = randomUUID();
  const db = new Client({ connectionString: DATABASE_MIGRATION_URL });
  await db.connect();
  let administrator: string | undefined;
  try {
    const signed = await workspaceAuth.auth.signInWithPassword({ email: owner, password });
    expect(signed.error).toBeNull();
    const name = `Platform test ${randomUUID()}`;
    const api = `http://localhost:${process.env.POS_E2E_API_PORT || '3000'}/api`;
    const business = await request.post(`${api}/businesses`, {
      headers: { Authorization: `Bearer ${signed.data.session?.access_token}` },
      data: { name, category: 'Retail', currency: 'PKR' },
    });
    expect(business.status()).toBe(201);
    const { data: { id: businessId } } = await business.json();
    const caseTitle = `Support ${randomUUID()}`;
    const support = await request.post(`${api}/businesses/${businessId}/support/cases`, {
      headers: { Authorization: `Bearer ${signed.data.session?.access_token}` },
      data: { id: randomUUID(), subject: caseTitle, message: 'Please check plan access.' },
    });
    expect(support.status()).toBe(201);
    const newUser = await auth.auth.admin.createUser({ email: adminEmail, password: adminPassword, email_confirm: true });
    expect(newUser.error).toBeNull();
    administrator = newUser.data.user!.id;
    await db.query('INSERT INTO pos.platform_administrators (user_id) VALUES ($1)', [administrator]);

    await platformSignIn(page, adminEmail, adminPassword);
    await expect(page.getByRole('heading', { name: 'Subscriptions', exact: true })).toBeVisible();
    const nav = page.getByRole('navigation', { name: 'Platform navigation' });
    await nav.getByRole('button', { name: 'Platform', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Businesses' }).hover();
    await page.getByRole('menuitem', { name: 'Subscriptions' }).click();
    await page.getByRole('searchbox', { name: 'Search businesses' }).fill(name);
    await page.getByRole('button', { name: `Manage ${name}` }).click();
    const editor = page.getByRole('dialog', { name });
    await editor.getByLabel('Checkout status').selectOption('paused');
    await editor.getByLabel('Reason for change').fill('Verified pause for onboarding');
    await editor.getByRole('button', { name: 'Save subscription' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Subscription saved.' })).toBeVisible();
    await expect(page.getByRole('row').filter({ hasText: name })).toContainText('paused');
    await page.getByRole('button', { name: `Manage ${name}` }).click();
    await expect(editor.getByText('Verified pause for onboarding')).toBeVisible();
    await editor.getByRole('button', { name: 'Close', exact: true }).last().click();

    await nav.getByRole('button', { name: 'Platform', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Businesses' }).hover();
    await page.getByRole('menuitem', { name: 'Support Cases' }).click();
    await page.getByRole('button', { name: caseTitle, exact: true }).click();
    const conversation = page.getByRole('dialog', { name: caseTitle });
    await expect(conversation.getByText('Please check plan access.')).toBeVisible();
    await conversation.getByLabel('Message').fill('Your subscription has been reviewed.');
    await conversation.getByRole('button', { name: 'Send reply' }).click();
    await expect(conversation.getByText('Your subscription has been reviewed.')).toBeVisible();
    await conversation.getByRole('button', { name: 'Close dialog' }).click();

    await nav.getByRole('button', { name: 'Account', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Sign out' }).click();
    await expect(page.getByRole('heading', { name: 'Platform administration' })).toBeVisible();
    await context.clearCookies();
    await platformSignIn(page, owner, password);
    await expect(page.getByRole('heading', { name: 'Platform access required' })).toBeVisible();
  } finally {
    if (administrator) {
      await db.query('DELETE FROM pos.platform_administrators WHERE user_id = $1', [administrator]);
      await auth.auth.admin.deleteUser(administrator);
    }
    await db.end();
  }
});
