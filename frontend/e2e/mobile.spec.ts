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
  await expect(card.getByRole('button', { name: 'حفظ', exact: true })).toHaveCount(0);
  const scroll = page.locator('.sheet-scroll');
  expect(await scroll.evaluate(el => el.scrollWidth > el.clientWidth)).toBe(true);
  await expect(card.locator('.used-units')).toHaveText('2');
  await card.locator('.pay-button').tap();
  await expect(page.getByRole('dialog')).toContainText('دين سابق');
  await page.getByRole('button', { name: /دفع الحالي فقط/ }).tap();
  await expect(card.locator('.pay-button')).toHaveText('دفع');
  await page.reload();
  await expect(card).toContainText('دين سابق 2 ₪');
  await expect(card.getByLabel('القراءة الحالية')).toHaveValue('127.500');
  await card.getByRole('button', { name: 'سداد الدين' }).tap();
  await page.getByRole('button', { name: /سداد الكل/ }).tap();
  await expect(card.locator('.pay-button')).toHaveAttribute('aria-pressed', 'true');
  await expect(card.locator('.payment-choice button')).toHaveCount(1);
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

test('autosave preserves quick edits, blocks payment on failure, then settles the saved amount once', async ({page}) => {
  test.setTimeout(120000);
  const request = page.request;
  const login = await request.post('/api/auth/login', {
    data:{username:'qa_admin',password:process.env.QA_ADMIN_PASSWORD},
  });
  expect(login.ok()).toBeTruthy();
  const path = '/api/building/water_internal';
  const {periods} = await (await request.get(path + '/periods')).json();
  const open = periods.find((p: {status:string}) => p.status === 'open');
  if (!open) {
    expect((await request.post(path+'/periods',{data:{starts:'2027-02-01',rate:3}})).ok()).toBeTruthy();
  }
  const name = 'اختبار حفظ متتابع';
  expect((await request.post(path+'/families',{data:{name,initial_reading:10}})).ok()).toBeTruthy();
  await page.goto('/admin/building/water_internal');
  const card = page.locator('.family-entry').filter({hasText:name});
  const reading = card.getByLabel('القراءة الحالية');
  const pay = card.locator('.pay-button');
  const writes:number[] = [], payments:number[] = [];
  let release!: () => void;
  const hold = new Promise<void>(resolve => {release=resolve;});
  await page.route('**/api/building/period/*/charge/*',async route => {
    if (route.request().method()!=='PATCH') return route.continue();
    const value = route.request().postDataJSON().current_reading;
    writes.push(value);
    if (value===11) await hold;
    if (value===13) return route.fulfill({status:409,json:{error:'تعذّر حفظ القراءة التجريبية'}});
    await route.continue();
  });
  page.on('request',req => {
    if (req.url().endsWith('/payment') && req.method()==='POST') payments.push(req.postDataJSON().amount);
  });
  await reading.fill('9');
  await reading.blur();
  await expect(pay).toBeDisabled();
  await expect(card).toContainText('أقل من السابقة');
  await reading.fill('11');
  await reading.blur();
  await expect.poll(()=>writes).toEqual([11]);
  await reading.fill('12');
  await reading.blur();
  release();
  await expect(reading).toHaveValue('12.000');
  await expect(page.locator('.reading-notice')).toContainText('تم حفظ القراءة');
  expect(writes).toEqual([11,12]);
  await reading.fill('13');
  await pay.tap();
  await expect(card.getByRole('alert')).toContainText('تعذّر حفظ القراءة التجريبية');
  await expect(reading).toHaveValue('13');
  expect(payments).toEqual([]);
  await reading.fill('14');
  await pay.tap();
  await expect(pay).toHaveAttribute('aria-pressed','true');
  expect(writes).toEqual([11,12,13,14]);
  expect(payments).toEqual([Math.ceil(4 * Number(open?.rate ?? 3))]);
  await page.reload();
  await expect(reading).toHaveValue('14.000');
  await expect(pay).toHaveAttribute('aria-pressed','true');
  await pay.tap();
  await page.getByRole('button',{name:'تأكيد الإلغاء'}).tap();
  await expect(pay).toHaveAttribute('aria-pressed','false');
  await page.reload();
  await expect(reading).toHaveValue('14.000');
  await expect(pay).toHaveAttribute('aria-pressed','false');
});
