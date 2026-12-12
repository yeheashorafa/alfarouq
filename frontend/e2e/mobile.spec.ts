import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
const { workbook, readSheet } = require('../../backend/src/xlsx');

test.use({ isMobile: true, hasTouch: true, viewport: { width: 375, height: 812 }, deviceScaleFactor: 2 });
test('mobile touch: import an open meter reading, settle and verify after reload', async ({ page }) => {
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
  await btn('ملفات Excel').tap();
  await page.getByLabel('نوع الاستيراد').selectOption('readings');
  const incoming = page.waitForEvent('download');
  await page.getByRole('link', { name: 'تنزيل قالب القراءات' }).tap();
  const download = await incoming;
  const list = readSheet(await readFile(await download.path()));
  const meter = list.find((row: { values: string[] }) => row.values[2] === 'M-008');
  expect(meter.values[3]).toBe('125.5');
  const upload = workbook('القراءات', [list[0].values, [...meter.values.slice(0, 4), 127.5, 'قراءة بالهاتف']]);
  await page
    .getByLabel(/ملف Excel/)
    .setInputFiles({
      name: 'mobile.xlsx',
      mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      buffer: upload,
    });
  await btn('معاينة البيانات').tap();
  await expect(page.locator('.preview-list')).toContainText('M-008');
  await btn('تأكيد الاستيراد').tap();
  await expect(page.getByRole('status')).toHaveText('تم استيراد البيانات');
  await btn('الكشف والتحصيل').tap();
  const card = page.locator('.charge-card').filter({ hasText: 'M-008' });
  await expect(card).toContainText('2.000');
  await expect(card.getByLabel('دفعة', { exact: true })).toHaveAttribute(
    'max',
    String(2 * Number(open.rate) + 1.25)
  );
  await expect(card.getByLabel('ملاحظات')).toHaveValue('قراءة بالهاتف');
  page.once('dialog', (dialog) => dialog.accept());
  await card.getByRole('button', { name: 'دفع كامل المستحق' }).tap();
  await expect(card.locator('.status')).toHaveText('مسدد');
  await page.reload();
  await expect(card.locator('.status')).toHaveText('مسدد');
  await expect(page.locator('.bottom')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBeTruthy();
  await page.locator('.bottom').getByRole('link', { name: 'الأقسام' }).tap();
  await expect(page.getByRole('heading', { name: 'التحصيل والتسليم' })).toBeVisible();
});
