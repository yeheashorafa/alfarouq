import { test, expect, chromium, type Page } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

async function signIn(page: Page, remember: boolean) {
  const check = page.getByRole('checkbox', { name: /تذكّرني/ });
  await expect(check).not.toBeChecked();
  if (remember) await check.check();
  await page.getByLabel('اسم المستخدم').fill('qa_admin');
  await page.getByLabel('كلمة المرور').fill(process.env.QA_ADMIN_PASSWORD!);
  await page.getByRole('button', { name: 'دخول', exact: true }).click();
  await expect(page).toHaveURL(/\/admin$/);
  await expect(page.locator('.bottom')).toBeVisible();
}

test('remember me survives a Chromium restart until logout, default login stays temporary', async () => {
  test.setTimeout(60000);
  const profile = await mkdtemp(join(tmpdir(), 'alfarouq-remember-'));
  const open = () => chromium.launchPersistentContext(profile, {
    headless: true, baseURL: 'http://localhost:3000', viewport: { width: 375, height: 812 },
  });
  let context = await open();
  const token = async () => (await context.cookies()).find(c => c.name === 'token');
  try {
    let page = context.pages()[0] || await context.newPage();
    await page.goto('/admin/login');
    await signIn(page, true);
    const saved = await token();
    expect(saved?.httpOnly).toBe(true);
    expect(saved!.expires - Date.now()/1000).toBeGreaterThan(29 * 86400);
    await context.close();
    context = await open();
    page = context.pages()[0] || await context.newPage();
    await page.goto('/admin/login');
    await expect(page).toHaveURL(/\/admin$/);
    await page.getByRole('button', { name:'خروج', exact:true }).click();
    await expect(page.getByLabel('اسم المستخدم')).toBeVisible();
    expect(Boolean(await token())).toBe(false);
    await signIn(page, false);
    expect((await token())?.expires).toBe(-1);
    await context.close();
    context = await open();
    page = context.pages()[0] || await context.newPage();
    await page.goto('/admin/login');
    await expect(page.getByLabel('اسم المستخدم')).toBeVisible();
    expect(Boolean(await token())).toBe(false);
  } finally {
    await context.close();
    await rm(profile, { recursive: true, force: true });
  }
});
