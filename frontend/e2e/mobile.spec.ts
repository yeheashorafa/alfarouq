import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';

test.use({ isMobile: true, hasTouch: true, viewport: { width: 375, height: 812 }, deviceScaleFactor: 2 });
test('mobile touch: enter an open meter reading manually, settle and verify after reload', async ({ page }) => {
  test.setTimeout(120000);
  const path = '/api/building/water_internal';
  const session = await page.request.post('/api/auth/login', {
    data: { username: 'qa_admin', password: process.env.QA_ADMIN_PASSWORD },
  });
  expect(session.status()).toBe(200);
  const periods = await (await page.request.get(path + '/periods')).json();
  let open = periods.periods.find((p: { status: string }) => p.status === 'open');
  if (!open) {
    const res = await page.request.post(path + '/periods', {
      data: { starts: '2027-01-01', ends: '2027-01-08', rate: 3 },
    });
    expect(res.status()).toBe(201);
    open = { ...(await res.json()), rate: 3 };
  }
  const add = await page.request.post(path + '/families', {
    data: { name: 'اختبار الهاتف', reference_code: 'M-008', initial_reading: 125.5, opening_due: 1.25 },
  });
  expect(add.status()).toBe(201);
  await page.goto('/admin/building/water_internal');
  const btn = (name: string) => page.getByRole('button', { name, exact: true });
  const card = page.locator('.family-entry').filter({ hasText: 'اختبار الهاتف' });
  await expect(page.locator('input[type=file]')).toHaveCount(0);
  await expect(card).toContainText('125.500');
  await card.getByLabel('القراءة الحالية').fill('127.5');
  await card.getByRole('button', { name: 'حفظ', exact: true }).tap();
  await expect(page.getByRole('status')).toHaveText('تم الحفظ بنجاح');
  await expect(card.locator('.used-units')).toHaveText('2');
  await card.locator('.pay-button').tap();
  await expect(page.getByRole('dialog')).toContainText('دين سابق');
  await page.getByRole('button', { name: /دفع الحالي فقط/ }).tap();
  await expect(card.locator('.pay-button')).toHaveText('دفع');
  await page.reload();
  await expect(card).toContainText('دين سابق 1.25 ₪');
  await expect(card.getByLabel('القراءة الحالية')).toHaveValue('127.500');
  await card.getByRole('button', { name: 'سداد الدين' }).tap();
  await page.getByRole('button', { name: /سداد الكل/ }).tap();
  await expect(card.locator('.pay-button')).toHaveAttribute('aria-pressed', 'true');
  await expect(card.locator('.unpaid-button')).toBeEnabled();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.reload();
  await expect(card.locator('.pay-button')).toHaveText('دفع');
  await expect(card).not.toContainText('دين سابق');
  const incoming = page.waitForEvent('download');
  await btn('تصدير PDF').tap();
  const bytes = await readFile(await (await incoming).path());
  expect(bytes.subarray(0, 5).toString()).toBe('%PDF-');
  await expect(page.locator('.bottom')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBeTruthy();
  await page.locator('.bottom').getByRole('link', { name: 'الأقسام' }).tap();
  await expect(page).toHaveURL(/\/admin\/building$/);
  await expect(page.getByRole('heading', { name: 'كشوف التحصيل', level: 2, exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'تصدير كشوف التحصيل', level: 3, exact: true })).toBeVisible();
});
