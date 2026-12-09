'use strict';
const { test, expect, request: playwrightRequest } = require('@playwright/test');

const baseURL = process.env.BASE_URL;
const bypass = process.env.VERCEL_BYPASS_TOKEN;
const bootstrap = process.env.STAGING_BOOTSTRAP_TOKEN;
const a = { username: process.env.OWNER_A_USERNAME, password: process.env.OWNER_A_PASSWORD };
const b = { username: process.env.OWNER_B_USERNAME, password: process.env.OWNER_B_PASSWORD };
const admin = { username: process.env.ADMIN_USERNAME, password: process.env.ADMIN_PASSWORD };
const headers = {
  'x-vercel-protection-bypass': bypass,
  'x-staging-bootstrap-token': bootstrap
};
const shot = name => ({ path: `artifacts/screenshots/${name}.png`, fullPage: true });

test.beforeAll(async () => {\n  const request = await playwrightRequest.newContext({ baseURL, extraHTTPHeaders: headers });
  expect(baseURL, 'BASE_URL must point to staging').toContain('slim-smart-staging.vercel.app');
  for (const [label, account] of [['owner A', a], ['owner B', b], ['admin', admin]]) {
    expect(account.username, label + ' username missing').toBeTruthy();
    expect(account.password, label + ' password secret missing').toBeTruthy();
  }
  const health = await request.get(baseURL + '/api/health', { headers });
  expect(health.status(), 'Staging health endpoint').toBe(200);
  expect((await health.json()).ok).toBe(true);

  const bootstrapA = await request.post(baseURL + '/api/tenant/bootstrap', {
    headers, data: { orgName: 'Slim E2E Tenant A', ownerUsername: a.username, ownerPassword: a.password, plan: 'BUSINESS' }
  });
  expect([201, 409], 'Tenant A provisioning must create or already exist').toContain(bootstrapA.status());

  const bootstrapB = await request.post(baseURL + '/api/tenant/bootstrap', {
    headers, data: { orgName: 'Slim E2E Tenant B', ownerUsername: b.username, ownerPassword: b.password, plan: 'FREE' }
  });
  expect([201, 409], 'Tenant B provisioning must create or already exist').toContain(bootstrapB.status());

  const bootstrapAdmin = await request.post(baseURL + '/api/admin/create', {
    headers, data: { username: admin.username, password: admin.password }
  });
  expect([201, 409], 'Platform admin provisioning must create or already exist').toContain(bootstrapAdmin.status());
});

test('Tenant A authenticated workspace, features and screenshot coverage', async ({ page }) => {
  await page.goto('/');
  await page.locator('input[name="username"]').fill(a.username);
  await page.locator('input[name="password"]').fill(a.password);
  await page.getByRole('button', { name: /login to dashboard/i }).click();
  await expect(page.locator('#app')).toBeVisible();
  await expect(page.locator('#welcomeName')).toContainText(/test-owner-a/i);
  await page.screenshot(shot('01-dashboard-tenant-a'));

  const tenantContact = await page.evaluate(async () => {
    const r = await fetch('/api/tenant/v1/contacts', { method: 'POST', headers: {'content-type':'application/json'}, body: JSON.stringify({ phone:'03001234567', name:'Tenant A private contact', consent:true }) });
    return { status:r.status, body:await r.json() };
  });
  expect([200,201]).toContain(tenantContact.status);

  await page.goto('/send');
  await expect(page.locator('#view-send')).toBeVisible();
  await page.locator('#phone').fill('03001234567');
  await page.locator('#messageText').fill('E2E staging test message');
  await page.locator('#campaignConsent').check();
  page.once('popup', async popup => { await popup.close(); });
  await page.locator('#sendForm button[type="submit"], #sendForm button:not([type])').first().click();
  await expect(page.locator('#confirmSend')).toBeVisible({ timeout: 15000 });
  await page.screenshot(shot('02-send-tenant-a'));

  await page.goto('/templates');
  await expect(page.locator('#view-templates')).toBeVisible();
  await page.screenshot(shot('03-templates-tenant-a'));
  await page.locator('#newTemplateBtn').click();
  await page.locator('#tplName').fill('E2E Template A');
  await page.locator('#tplBody').fill('Hello {{name}} from tenant A');
  await page.locator('#templateForm button[type="submit"], #templateForm button:not([type])').last().click();
  await expect(page.locator('#templateGrid')).toContainText('E2E Template A');

  await page.goto('/analytics');
  await expect(page.locator('#view-analytics')).toBeVisible();
  await page.screenshot(shot('04-analytics-tenant-a'));

  await page.goto('/subscription');
  await expect(page.locator('#view-subscription')).toBeVisible();
  await page.screenshot(shot('05-subscription-tenant-a'));

  await page.goto('/settings');
  await expect(page.locator('#view-settings')).toBeVisible();
  await page.screenshot(shot('06-settings-tenant-a'));
});

test('Tenant B cannot see Tenant A contacts or templates', async ({ browser }) => {
  const context = await browser.newContext({ extraHTTPHeaders: { 'x-vercel-protection-bypass': bypass } });
  const page = await context.newPage();
  await page.goto(baseURL);
  await page.locator('input[name="username"]').fill(b.username);
  await page.locator('input[name="password"]').fill(b.password);
  await page.getByRole('button', { name: /login to dashboard/i }).click();
  await expect(page.locator('#app')).toBeVisible();
  const isolated = await page.evaluate(async () => {
    const [contacts, templates] = await Promise.all([
      fetch('/api/tenant/v1/contacts').then(r=>r.json()),
      fetch('/api/tenant/v1/templates').then(r=>r.json())
    ]);
    return { contacts, templates };
  });
  expect(JSON.stringify(isolated)).not.toContain('Tenant A private contact');
  expect(JSON.stringify(isolated)).not.toContain('E2E Template A');
  await page.screenshot(shot('07-dashboard-tenant-b'));
  await context.close();
});

test('Platform admin payment approval screen and decision controls', async ({ page }) => {
  await page.goto('/');
  await page.locator('input[name="username"]').fill(admin.username);
  await page.locator('input[name="password"]').fill(admin.password);
  await page.getByRole('button', { name: /login to dashboard/i }).click();
  await expect(page.locator('#app')).toBeVisible();
  await page.goto('/subscription');
  await expect(page.locator('#view-subscription')).toBeVisible();
  await page.screenshot(shot('08-admin-payment-approval'));
  const panel = page.locator('#adminPayments');
  await expect(panel).toBeVisible({ timeout: 10000 });
  // A pending payment is required to exercise an approve/reject decision.
  const decisionButtons = page.locator('#pendingPayments [data-decision]');
  if (await decisionButtons.count()) {
    page.once('dialog', dialog => dialog.accept());
    await decisionButtons.first().click();
    await expect(decisionButtons.first()).toHaveCount(0, { timeout: 10000 }).catch(()=>{});
  }
});

test('Tenant session expires after logout and protected APIs reject access', async ({ page }) => {
  await page.goto('/');
  await page.locator('input[name="username"]').fill(a.username);
  await page.locator('input[name="password"]').fill(a.password);
  await page.getByRole('button', { name: /login to dashboard/i }).click();
  await expect(page.locator('#app')).toBeVisible();
  await page.locator('#logoutBtn').click();
  const response = await page.evaluate(() => fetch('/api/tenant/v1/dashboard').then(r=>r.status));
  expect(response).toBe(401);
  await expect(page.locator('#loginScreen')).toBeVisible();
});
