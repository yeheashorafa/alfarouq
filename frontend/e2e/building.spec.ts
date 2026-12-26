import { test, expect, type Page } from '@playwright/test';
import { randomBytes, randomUUID } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { readFile } from 'node:fs/promises';
const { readSheet } = require('../../backend/src/xlsx');
test.use({ actionTimeout: 20000 });
const usersPrefix = 'v2_' + randomBytes(4).toString('hex') + '_';
const password = randomBytes(20).toString('hex');
const admin = process.env.QA_ADMIN_PASSWORD!;
const Zip = require('../../backend/node_modules/adm-zip');
async function exportFile(page: Page, format: 'PDF' | 'Excel') {
  const received = page.waitForEvent('download');
  await button(page, 'تصدير ' + format).click();
  const file = await received;
  expect(file.suggestedFilename().endsWith(format === 'PDF' ? '.pdf' : '.xlsx')).toBe(true);
  const bytes = await readFile(await file.path());
  if (format === 'PDF') {
    expect(bytes.subarray(0, 8).toString()).toBe('%PDF-1.4');
    expect(bytes.subarray(-6).toString()).toBe('%%EOF\n');
    expect(bytes.length).toBeGreaterThan(5000);
  }
  return bytes;
}
async function partialPayment(page: Page, ref: string, amount: string, preview?: string) {
  const row = page.locator('.family-entry').filter({ hasText: ref });
  if (await row.getByText(/دين سابق/).count()) await row.locator('.pay-button').click();
  else {
    const name = row.locator('.family-toggle');
    if ((await name.getAttribute('aria-expanded')) !== 'true') await name.click();
    await row.getByRole('button', { name: 'تسجيل مبلغ آخر' }).click();
  }
  await button(page, 'دفع مبلغ آخر').click();
  await page.getByLabel('المبلغ المستلم').fill(amount);
  if (preview) await expect(page.getByRole('dialog')).toContainText(preview);
  await button(page, 'تسجيل دفعة').click();
}
const ops = '/admin/building/';
const departments = ['services', 'water_internal', 'water_external'] as const;
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const saved = async (page: Page, text = 'تم الحفظ بنجاح') => {
  await expect(page.getByRole('status')).toContainText(text);
};
async function login(page: Page, role: string) {
  await page.goto('/admin/login');
  await page.getByLabel('اسم المستخدم').fill(role === 'admin' ? 'qa_admin' : usersPrefix + role);
  await page.getByLabel('كلمة المرور').fill(role === 'admin' ? admin : password);
  await button(page, 'دخول').click();
  await expect(page).toHaveURL(
    new RegExp((role === 'admin' || role === 'finance' ? '/admin' : ops + role) + '$'), {timeout:20000}
  );
  await expect(page.getByRole('heading', { level: 2 }).first()).toBeVisible();
}
async function checkWidths(page: Page, route: string) {
  for (const width of [320, 375, 430, 768, 1024, 1366, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth), {
        message: route + ' at ' + width + 'px',
      })
      .toBeLessThanOrEqual(1);
  }
  console.log(route, 'responsive at 320, 375, 430, 768, 1024, 1366, 1920');
}
async function accessibility(page: Page) {
  const report = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  expect(
    report.violations.map((v) => ({ id: v.id, impact: v.impact, nodes: v.nodes.map((n) => n.target) })),
    page.url()
  ).toEqual([]);
}
async function downloadSheet(page: Page, name: string) {
  const received = page.waitForEvent('download');
  await page.getByRole('link', { name, exact: true }).click();
  const file = await received;
  expect(file.suggestedFilename()).toMatch(/\.xlsx$/);
  return readSheet(await readFile(await file.path()));
}
test.beforeAll(async ({ request }) => {
  const session = await request.post('/api/auth/login', { data: { username: 'qa_admin', password: admin } });
  expect(session.status()).toBe(200);
  for (const role of [...departments, 'finance']) {
    const result = await request.post('/api/admin/users', {
      data: { name: 'V2 ' + role, username: usersPrefix + role, role, password },
    });
    expect(result.status()).toBe(201);
  }
});
// Keep small, reproducible previews of the isolated test data in the Playwright report.
async function preview(page: Page, name: string, selector: string) {
  const target = page.locator(selector);
  await test
    .info()
    .attach(name, { body: await target.screenshot({ animations: 'disabled' }), contentType: 'image/png' });
}

const browserErrors = new WeakMap<Page, string[]>();
test.afterEach(async ({ page }) => {
  expect(browserErrors.get(page) || []).toEqual([]);
});
test.beforeEach(async ({ page }) => {
  const errors: string[] = [];
  browserErrors.set(page, errors);
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error' && /same key|hydration failed|uncontrolled input/i.test(msg.text()))
      errors.push(msg.text());
  });
  page.on('dialog', async (dialog) => dialog.accept(dialog.type() === 'prompt' ? 'تصحيح الدفعة' : undefined));
});

test('services to finance: pay carried debt in full, enter cash manually, verify public privacy and statement', async ({
  page,
}) => {
  test.setTimeout(160000);
  await login(page, 'services');
  await expect(button(page,'إضافة تعبئة')).toHaveCount(0);
  await expect(page.getByRole('button',{name:'إضافة أسبوع قديم'})).toHaveCount(0);
  await page.getByLabel('الشهر',{exact:true}).fill('2026-01');
  await button(page,'ابدأ الشهر').click();
  await saved(page,'تم فتح الشهر');
  const januaryId = await page.getByLabel('الفترة',{exact:true}).inputValue();
  await button(page,'إنهاء الشهر').click();
  await saved(page);
  await expect(page.locator('.empty-periods summary')).toBeVisible();
  await expect(page.getByRole('table', { name: 'كشف الشهر' })).toBeVisible();
  await expect(page.locator('input[type=file]')).toHaveCount(0);
  await button(page, 'إضافة عائلة').click();
  await page.getByLabel('اسم العائلة').fill('سجل التحصيل الخاص');
  await page.getByText('دين سابق أو استثناء').click();
  await expect(page.getByLabel('رقم الشقة أو المرجع')).toHaveCount(0);
  await page.getByLabel('الدين السابق').fill('15');
  await button(page, 'حفظ العائلة').click();
  await saved(page, 'تمت إضافة العائلة');
  await checkWidths(page, 'services subscriptions');
  await button(page,'إضافة شهر قديم').click();
  await expect(page.locator('input[type=month]')).toHaveCount(1);
  await page.getByLabel('الشهر', { exact: true }).fill('2024-02');
  await expect(page.locator('.period-range')).toContainText('29/02/2024');
  await page.getByLabel('الشهر', { exact: true }).fill('2026-01');
  await expect(page.locator('.period-range')).toContainText('31/01/2026');
  await expect(page.getByLabel('سعر الخدمات')).toHaveValue('50.00');
  const prompt = page.waitForEvent('dialog');
  await button(page, 'ابدأ الشهر').click();
  expect((await prompt).message()).toContain('يوجد كشف فارغ');
  await saved(page, 'تم فتح الشهر');
  await expect(page.getByLabel('الفترة',{exact:true})).toHaveValue(januaryId);
  const card = page.locator('.family-entry').filter({ hasText: 'سجل التحصيل الخاص' });
  await expect(page.locator('.collection-table thead th')).toHaveText(['اسم العائلة', 'سعر الخدمات', 'الدفع']);
  await expect(card).toContainText('15 ₪');
  await expect(card).toContainText('50 ₪');
  await partialPayment(page, 'سجل التحصيل الخاص', '20');
  await saved(page, 'تم تسجيل الدفعة');
  await expect(card).toContainText('دفع جزئي');
  await button(page, 'إنهاء الشهر').click();
  await saved(page);
  await expect(button(page, 'إعادة فتح الشهر')).toHaveCount(0);
  await expect(page.getByLabel('الشهر', { exact: true })).toHaveValue('2026-02');
  await page.getByLabel('سعر الخدمات').fill('55');
  await button(page, 'ابدأ الشهر').click();
  await saved(page, 'تم فتح الشهر');
  await expect(card).toContainText('45 ₪');
  await card.locator('.pay-button').click();
  await expect(page.getByRole('dialog')).toContainText('100 ₪');
  await page.getByRole('button', { name: /دفع الحالي فقط/ }).click();
  await saved(page, 'تم تسجيل الدفعة');
  await page.reload();
  await expect(card).toContainText('دين سابق 45 ₪');
  await expect(card.locator('.pay-button')).toHaveText('دفع');
  await card.getByRole('button', { name: 'سداد الدين' }).click();
  await page.getByRole('button', { name: /سداد الكل/ }).click();
  await saved(page, 'تم تسجيل الدفعة');
  await page.reload();
  await expect(card.locator('.pay-button')).toHaveText('دفع');
  await expect(card.locator('.pay-button')).toHaveAttribute('aria-pressed', 'true');
  await expect(card.locator('.payment-choice button')).toHaveCount(1);
  await exportFile(page, 'PDF');
  const firstSheet = readSheet(await exportFile(page, 'Excel'));
  expect(
    firstSheet.some((r: { values: string[] }) => r.values.includes('سجل التحصيل الخاص') && r.values.includes('100'))
  ).toBeTruthy();
  await preview(page, 'services', '.sheet-page');
  await checkWidths(page, 'services settled invoice');
  await accessibility(page);
  await page.getByText('المزيد', { exact: true }).click();
  await button(page, 'إدارة العائلات').click();
  await button(page, 'كشف الحساب').click();
  await expect(page.locator('.statement')).toContainText('120 ₪');
  await expect(button(page, 'إلغاء الدفعة')).toHaveCount(0);
  const data = await downloadSheet(page, 'تنزيل كشف Excel');
  expect(data[2].values[12]).toBe('0');
  await checkWidths(page, 'family statement');
  await button(page, 'العودة للجدول').click();
  await page.getByText('المزيد', { exact: true }).click();
  await expect(button(page,'تسليم الأموال')).toHaveCount(0);
  await expect(button(page,'تأكيد الاستلام')).toHaveCount(0);
  await page.goto(ops + 'water_internal');
  await expect(page).toHaveURL(/building\/services$/);
  await button(page, 'تسجيل الخروج').click();
  await expect(page).toHaveURL(/login$/);
  await login(page, 'finance');
  await page.goto('/admin/building');
  await expect(page.getByRole('heading', { name: 'كشوف التحصيل', level: 2, exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'تصدير كشوف التحصيل', level: 3, exact: true })).toBeVisible();
  await expect(page.locator('.section-card').filter({hasText:'أبو مصعب صبح'})).toContainText('120 ₪');
  await expect(page.locator('.handover')).toHaveCount(0);
  await checkWidths(page, 'finance collections');
  await accessibility(page);
  const initial = await (await page.request.get('/api/admin/summary')).json();
  expect(initial.buckets.services.income).toBe(0);
  await page.goto('/admin/transactions');
  await page.getByRole('combobox',{name:'مسؤول الدفع',exact:true}).selectOption({label:'أبو مصعب صبح'});
  await expect(page.locator('#transaction-category option')).toHaveText(['خدمات','مياه']);
  await page.getByLabel('المبلغ (₪)').fill('120');
  await page.getByLabel('التاريخ',{exact:true}).fill('2026-02-28');
  await page.getByLabel('ملاحظة داخلية').fill('استلام خاص من المسؤول');
  await button(page,'حفظ الحركة').click();
  await expect(page.getByRole('row').filter({hasText:'استلام خاص من المسؤول'})).toBeVisible();
  const after = await (await page.request.get('/api/admin/summary')).json();
  expect(after.balance - initial.balance).toBe(120);
  expect(after.buckets.services.income).toBe(120);
  const exported = await downloadSheet(page, 'تصدير كل الحركات Excel');
  expect(exported.some((r: { values: string[] }) => r.values[3] === '120' && !r.values[10])).toBeTruthy();
  await page.goto('/r/' + after.token);
  await expect(page.getByText('الرصيد الحالي للصندوق')).toBeVisible();
  await expect(page.locator('body')).not.toContainText(
    /سجل التحصيل الخاص|V2 services|سجل التعديلات|المستحقات|عملية تجريبية قديمة/
  );
  await expect(page.getByRole('heading', { name: 'آخر الحركات' })).toBeVisible();
  const movements = page.getByRole('table', { name: 'الحركات المالية' });
  await page
    .getByRole('combobox', { name: 'مسؤول الدفع', exact: true })
    .selectOption({ label: 'أبو مصعب صبح' });
  await expect(movements).toContainText('أبو مصعب صبح');
  await expect(movements).not.toContainText('غير مصنّف');
  await expect(movements).toContainText('حركة يدوية');
  await page.getByLabel('نوع الحركة').selectOption('expense');
  await expect(movements).toHaveCount(0);
  await button(page, 'مسح الفلاتر').click();
  await page.getByText('التاريخ والمبلغ والترتيب').click();
  await page.getByRole('spinbutton', { name: 'أقل مبلغ', exact: true }).fill('121');
  await expect(page.getByText('لا توجد حركات مطابقة.')).toBeVisible();
  await page.getByRole('spinbutton', { name: 'أقل مبلغ', exact: true }).fill('120');
  await expect(movements).toContainText('120 ₪');
  await checkWidths(page, 'public aggregates');
});

for (const d of ['water_internal', 'water_external']) {
  test(d + ' weekly workflow: authentication, usage, part payment and next meter', async ({ page }) => {
    test.setTimeout(100000);
    await login(page, d);
    await page.goto('/admin/login');
    await expect(page).toHaveURL(new RegExp(ops + d + '$'));
    // Reproduce the closed, zero-family 21–28 December sheet before entering November.
    await page.getByLabel('بداية الأسبوع').fill('2026-12-21');
    await page.getByLabel('سعر الكوب').fill('23');
    await button(page,'ابدأ الأسبوع').click();
    await saved(page,'تم فتح الأسبوع');
    await button(page,'إنهاء الأسبوع').click();
    await saved(page);
    await page.reload();
    await page.locator('.empty-periods summary').click();
    await expect(page.locator('.empty-periods')).toContainText('21/12/2026');
    await expect(page.locator('.empty-periods')).toContainText('28/12/2026');
    await page.locator('.empty-periods summary').click();
    await expect(page.getByRole('table', { name: 'كشف الأسبوع' })).toBeVisible();
    await expect(page.locator('input[type=file]')).toHaveCount(0);
    await button(page, 'إضافة عائلة').click();
    const ref = d === 'water_internal' ? 'اشتراك عداد داخلي' : 'اشتراك عداد خارجي';
    await page.getByLabel('اسم العائلة').fill(ref);
    await page.getByText('دين سابق أو استثناء').click();
  await expect(page.getByLabel('رقم الشقة أو المرجع')).toHaveCount(0);
    if (d === 'water_internal') await page.getByLabel('قراءة العداد السابقة').fill('10.125');
    else await expect(page.getByLabel('قراءة العداد السابقة')).toHaveCount(0);
    await button(page, 'حفظ العائلة').click();
    await saved(page, 'تمت إضافة العائلة');
    await expect(button(page,'إضافة أسبوع قديم')).toBeVisible();
    if (d === 'water_internal') {
      await button(page,'إضافة أسبوع قديم').click();
      await expect(button(page,'ابدأ الأسبوع')).toBeDisabled();
    }
    await expect(page.locator('input[type=date]')).toHaveCount(1);
    await page.getByLabel('بداية الأسبوع').fill('2024-02-22');
    await expect(page.locator('.period-range')).toContainText('29/02/2024');
    await page.getByLabel('بداية الأسبوع').fill('2026-11-26');
    await expect(page.locator('.period-range')).toContainText('03/12/2026');
    await expect(button(page,'ابدأ الأسبوع')).toBeEnabled();
    await expect(page.getByLabel('سعر الكوب')).toHaveValue('23.00');
    await preview(page, d + '-november-start', '.sheet-page');
    await button(page, 'ابدأ الأسبوع').click();
    await saved(page, 'تم فتح الأسبوع');
    await page.reload();
    await expect(page.getByLabel('الفترة',{exact:true}).locator('option:checked')).toContainText('26/11/2026');
    const card = page.locator('.family-entry').filter({ hasText: ref });
    await expect(page.locator('.collection-table thead th')).toHaveText([
      'اسم العائلة',
      'السابقة',
      'القراءة',
      'الاستهلاك',
      'سعر الكوب',
      'المبلغ',
      'الدفع',
    ]);
    await page.setViewportSize({ width: 375, height: 812 });
    const scroller = page.locator('.sheet-scroll');
    await expect(scroller).toBeVisible();
    expect(await scroller.evaluate(el => el.scrollWidth > el.clientWidth)).toBe(true);
    await expect(page.locator('.collection-table thead th:visible')).toHaveCount(7);
    await scroller.evaluate(el => { el.scrollLeft = -el.scrollWidth; });
    await expect(card.locator('.family-name')).toBeInViewport();
    await expect(card.locator('.pay-button')).toBeInViewport();
    await scroller.evaluate(el => { el.scrollLeft = 0; });
    await expect(card.getByRole('button',{name:'حفظ',exact:true})).toHaveCount(0);
    await page.getByLabel('سعر الكوب').fill('3');
    await expect(button(page, 'تصدير Excel')).toBeDisabled();
    await button(page, 'تطبيق على الجميع').click();
    await saved(page, 'تم تطبيق السعر على الكشف');
    if (d === 'water_internal') await expect(button(page,'إضافة تعبئة')).toHaveCount(0);
    if (d === 'water_external') {
      const previous = card.getByLabel('القراءة السابقة');
      await expect(previous).toHaveValue('');
      await expect(previous).toBeInViewport();
      await previous.fill('10.125');
    } else await expect(card.getByLabel('القراءة السابقة')).toHaveCount(0);
    await card.getByLabel('القراءة الحالية').fill('12.250');
    await expect(card.locator('.row-amount')).toHaveText('7 ₪');
    await expect(button(page, 'تصدير PDF')).toBeDisabled();
    await card.locator('.family-toggle').click();
    await expect(page.locator('.reading-notice')).toContainText('تم حفظ القراءة');
    await expect(card.getByLabel('القراءة الحالية')).toHaveValue('12.250');
    await card.getByLabel('ملاحظات').fill('تجربة القراءة');
    await card.getByRole('button', { name: 'حفظ التغييرات' }).click();
    await saved(page);
    await expect(card).toContainText('7 ₪');
    await expect(card).toContainText('2.125');
    if ((await card.locator('.family-toggle').getAttribute('aria-expanded')) === 'true') {
      await card.locator('.family-toggle').click();
    }
    await preview(page, d + '-mobile', '.sheet-page');
    await partialPayment(page, ref, '1.01', 'سيظهر في الكشف 2 ₪، والمتبقي 5 ₪');
    await saved(page, 'تم تسجيل الدفعة');
    await checkWidths(page, d + ' partial payment');
    await accessibility(page);
    await button(page, 'إنهاء الأسبوع').click();
    await saved(page);
    await expect(page.getByLabel('بداية الأسبوع')).toHaveValue('2026-12-03');
    await expect(page.getByLabel('بداية الأسبوع')).toHaveAttribute('min','2026-12-03');
    await page.getByLabel('بداية الأسبوع').fill('2026-12-02');
    await expect(button(page,'ابدأ الأسبوع')).toBeDisabled();
    await page.getByLabel('بداية الأسبوع').fill('2026-12-03');
    await button(page, 'ابدأ الأسبوع').click();
    await saved(page, 'تم فتح الأسبوع');
    await expect(card).toContainText('5 ₪');
    if (d === 'water_external') {
      await expect(card.getByLabel('القراءة السابقة')).toHaveValue('');
      await card.getByLabel('القراءة السابقة').fill('1.5');
      await card.getByLabel('القراءة الحالية').fill('2');
      await card.getByLabel('القراءة الحالية').press('Tab');
      await expect(page.locator('.reading-notice')).toContainText('تم حفظ القراءة');
      await page.reload();
      await expect(card.getByLabel('القراءة السابقة')).toHaveValue('1.500');
      await expect(card.locator('.row-amount')).toHaveText('2 ₪');
    } else await expect(card).toContainText('12.250');
    await expect(page.locator('input[type=file]')).toHaveCount(0);
    const rows = readSheet(await exportFile(page, 'Excel'));
    expect(rows[4].values).toEqual(['اسم العائلة','السابقة','الحالية','الاستهلاك','السعر','المبلغ']);
    expect(rows[5].values[0]).toBe(ref);
    expect(rows[5].values[5]).toBe(d === 'water_external' ? '2' : '');
    expect(rows[5].values).toHaveLength(6);
    await page.getByLabel('الفترة', { exact: true }).selectOption({ index: 1 });
    await expect(card).toContainText('7 ₪');
    await exportFile(page, 'PDF');
    await page.goto('/admin/account');
    await expect(page.getByLabel('الحالية')).toBeVisible();
    await checkWidths(page, d + ' account');
    expect((await page.request.get('/api/admin/transactions')).status()).toBe(403);
  });
}

test('admin adds a family manually, exports the selected departments, applies support and reverses a payment', async ({
  page,
}) => {
  test.setTimeout(150000);
  await login(page, 'admin');
  await page.goto(ops + 'services');
  await expect(page.locator('input[type=file]')).toHaveCount(0);
  await expect(page.getByRole('table', { name: 'كشف الشهر' })).toBeVisible();
  await expect(page.locator('input[type=file]')).toHaveCount(0);
  await button(page, 'إضافة عائلة').click();
  await page.getByLabel('اسم العائلة').fill('تجربة يدوية');
  await page.getByText('دين سابق أو استثناء').click();
  await expect(page.getByLabel('رقم الشقة أو المرجع')).toHaveCount(0);
  await page.getByLabel('الدين السابق').fill('25');
  await button(page, 'حفظ العائلة').click();
  await saved(page, 'تمت إضافة العائلة');
  if (await button(page, 'ابدأ الشهر').count()) {
    await button(page, 'ابدأ الشهر').click();
    await saved(page, 'تم فتح الشهر');
  }
  const card = page.locator('.family-entry').filter({ hasText: 'تجربة يدوية' });
  await card.locator('.family-toggle').click();
  await card.getByText('تعديل المبلغ').click();
  await card.getByLabel('مبلغ التعديل').fill('5');
  await card.getByLabel('سبب التعديل').fill('مساهمة اختبار');
  await card.getByRole('button', { name: 'حفظ التعديل' }).click();
  await saved(page, 'تم تعديل المبلغ');
  await expect(card).toContainText('-5 ₪');
  await partialPayment(page, 'تجربة يدوية', '2');
  await saved(page, 'تم تسجيل الدفعة');
  await page.getByText('المزيد', { exact: true }).click();
  await button(page, 'إدارة العائلات').click();
  const f = page.locator('.family').filter({ hasText: 'تجربة يدوية' });
  await f.getByRole('button', { name: 'كشف الحساب' }).click();
  await f.getByRole('button', { name: 'إلغاء الدفعة' }).click();
  await saved(page, 'تم إلغاء الدفعة');
  await expect(f).toContainText('تصحيح الدفعة');
  await expect(f).toContainText('مساهمة اختبار');
  await page.goto('/admin/building');
  await expect(page.getByLabel('كشف الخدمات')).toBeEnabled();
  const zip = new Zip(await exportFile(page, 'Excel'));
  const number = await page.locator('select[aria-label^="كشف "]:enabled').count();
  expect(
    zip.getEntries().filter((e: { entryName: string }) => e.entryName.startsWith('xl/worksheets/')).length
  ).toBe(number);
  const pdf = await exportFile(page, 'PDF');
  expect((pdf.toString('latin1').match(/\/Type \/Page /g) || []).length).toBeGreaterThanOrEqual(number);
  await page.getByLabel('مسؤول التحصيل').selectOption('services');
  expect(
    readSheet(await exportFile(page, 'Excel')).some((r: { values: string[] }) => r.values.includes('تجربة يدوية'))
  ).toBeTruthy();
  await page.goto('/admin/users');
  await expect(page.getByText('V2 finance').first()).toBeVisible();
  await checkWidths(page, 'admin accounts');
});

test('finance moves an entry between accounts without duplicating cash and exports the chosen dates', async ({
  page,
}) => {
  test.setTimeout(100000);
  await login(page, 'finance');
  const summary = async () => (await page.request.get('/api/admin/summary')).json();
  const initial = await summary();
  await page.goto('/admin/transactions');
  await page
    .getByRole('combobox', { name: 'مسؤول الدفع', exact: true })
    .selectOption({ label: 'أبو كريم الشرفا خدمات' });
  await page.getByLabel('البند', { exact: true }).selectOption({ label: 'خدمات' });
  await page.getByLabel('المبلغ (₪)').fill('40');
  await page.getByLabel('التاريخ', { exact: true }).fill('2026-08-14');
  await page.getByLabel('ملاحظة داخلية').fill('تجربة تصنيف البند المالي');
  await button(page, 'حفظ الحركة').click();
  const entry = page.getByRole('row').filter({ hasText: 'تجربة تصنيف البند المالي' });
  await expect(entry).toContainText('أبو كريم الشرفا خدمات');
  await entry.getByRole('button', { name: 'نقل إلى مياه' }).click();
  await expect(entry).toContainText('أبو كريم الشرفا مياه');
  await page.reload();
  await expect(entry).toContainText('أبو كريم الشرفا مياه');
  const corrected = await summary();
  expect(corrected.count).toBe(initial.count + 1);
  expect(corrected.balance).toBeCloseTo(initial.balance + 40);
  const received = (s: typeof initial, key: string) =>
    s.payers.find((p: { account_code: string }) => p.account_code === key).received;
  expect(received(corrected, 'karim_water')).toBe(received(initial, 'karim_water') + 40);
  expect(received(corrected, 'karim_services')).toBe(received(initial, 'karim_services'));
  await page.getByText('تصدير الحركات حسب مسؤول الدفع والفترة').click();
  await page.getByLabel('حساب التصدير').selectOption({ label: 'أبو كريم الشرفا مياه' });
  await page.getByLabel('من تاريخ').fill('2026-08-14');
  await page.getByLabel('إلى تاريخ').fill('2026-08-14');
  const sheet = readSheet(await exportFile(page, 'Excel'));
  expect(sheet[5].values[0]).toBe('أبو كريم الشرفا مياه');
  expect(sheet[5].values[4]).toBe('40');
  await exportFile(page, 'PDF');
  await page.getByLabel('حساب التصدير').selectOption({ label: 'أبو كريم الشرفا خدمات' });
  const other = readSheet(await exportFile(page, 'Excel'));
  expect(other.some((row: { values: string[] }) => row.values.includes('تجربة تصنيف البند المالي'))).toBe(
    false
  );
  await page.goto('/admin');
  await expect(page.getByText('المصروف لصيانة الخدمات', { exact: true })).toBeVisible();
  await page.goto('/r/' + corrected.token);
  await page.getByLabel('بحث في الحركات').fill('2026-08-14');
  await expect(page.getByRole('table', { name: 'الحركات المالية' })).toContainText('40 ₪');
  await expect(page.locator('body')).not.toContainText(/تجربة تصنيف البند المالي|V2 finance/);
  const payer = page.getByRole('combobox', { name: 'مسؤول الدفع', exact: true });
  await payer.selectOption({ label: 'أبو كريم الشرفا مياه' });
  await expect(page.getByRole('table', { name: 'الحركات المالية' })).toContainText('أبو كريم الشرفا مياه');
  await expect(page.locator('.movement-totals')).toContainText('الصافي 40 ₪');
  await preview(page, 'member-movements', '.movements');
  await button(page, 'مسح الفلاتر').click();
  await payer.selectOption({ label: 'أبو مصعب صبح' });
  await expect(page.getByRole('table', { name: 'الحركات المالية' })).not.toContainText('أبو كريم الشرفا مياه');
  await expect(page.locator('.movement-totals')).toContainText('الصافي 120 ₪');
});

test('review link, card and button disappear after the last classification', async ({ page }) => {
  await login(page, 'finance');
  const before = await (await page.request.get('/api/admin/summary')).json();
  await page.getByRole('link',{name:'تصنيف البنود'}).click();
  await expect(page.getByRole('heading',{name:'حركات غير مصنّفة'})).toBeVisible();
  const legacy = page.getByRole('row').filter({hasText:'عملية تجريبية قديمة'});
  await expect(legacy).toContainText('أخرى');
  await expect(legacy.getByRole('button',{name:'مياه',exact:true})).toBeVisible();
  await expect(legacy.getByRole('button',{name:'خدمات',exact:true})).toBeVisible();
  await page.goto('/admin');
  await page.getByRole('link', { name: 'مراجعة الحركات (1)' }).click();
  await expect(page.getByRole('heading', { name: 'حركات أبو كريم بحاجة لمراجعة' })).toBeVisible();
  await page
    .getByRole('row')
    .filter({ hasText: 'عملية تجريبية قديمة' })
    .getByRole('button', { name: 'خدمات', exact: true })
    .click();
  await expect(page.getByRole('heading', { name: 'كل الحركات' })).toBeVisible();
  await expect(button(page, 'بحاجة لمراجعة')).toHaveCount(0);
  await expect(page).toHaveURL(/\/admin\/transactions$/);
  await page.goto('/admin');
  await expect(page.locator('.payer').filter({ hasText: 'أبو كريم الشرفا خدمات' })).toBeVisible();
  await expect(page.locator('.payer').filter({ hasText: 'أبو كريم الشرفا مياه' })).toBeVisible();
  await expect(page.locator('.payer').filter({ hasText: 'بحاجة لمراجعة' })).toHaveCount(0);
  await expect(page.locator('.legacy-total')).toHaveCount(0);
  await page
    .getByRole('combobox', { name: 'مسؤول الدفع', exact: true })
    .selectOption({ label: 'أبو كريم الشرفا خدمات' });
  await expect(page.locator('.movements table')).toContainText('عملية تجريبية قديمة');
  await expect(page.locator('.movements table')).not.toContainText('أبو كريم الشرفا مياه');
  const after = await (await page.request.get('/api/admin/summary')).json();
  expect(after.balance).toBe(before.balance);
  expect(after.count).toBe(before.count);
});

test('a single tap pays a family without prior debt and survives reload', async ({ page }) => {
  await login(page, 'services');
  await button(page, 'إضافة عائلة').click();
  await page.getByLabel('اسم العائلة').fill('دفع مباشر');
  await button(page, 'حفظ العائلة').click();
  await saved(page, 'تمت إضافة العائلة');
  const row = page.locator('.family-entry').filter({ hasText: 'دفع مباشر' });
  await expect(row.locator('.pay-button')).toHaveText('دفع');
  await expect(row.locator('.payment-choice button')).toHaveCount(1);
  await expect(row.locator('.pay-button')).toHaveAttribute('aria-pressed','false');
  await expect(row.getByRole('button',{name:'لم يدفع'})).toHaveCount(0);
  await row.locator('.pay-button').click();
  await saved(page, 'تم تسجيل الدفعة');
  await expect(row.locator('.pay-button')).toHaveClass(/done/);
  await page.reload();
  await expect(row.locator('.pay-button')).toHaveText('دفع');
  await expect(row.locator('.pay-button')).toBeEnabled();
  await row.locator('.pay-button').click();
  await expect(page.getByRole('dialog')).toContainText('55 ₪');
  await button(page,'تراجع').click();
  await expect(row.locator('.pay-button')).toHaveAttribute('aria-pressed','true');
  await row.locator('.pay-button').click();
  await button(page,'تأكيد الإلغاء').click();
  await saved(page,'تم إلغاء دفعات هذا الكشف');
  await page.reload();
  await expect(row.locator('.pay-button')).toHaveAttribute('aria-pressed','false');
  await row.locator('.pay-button').click();
  await saved(page,'تم تسجيل الدفعة');
  await expect(row.locator('.pay-button')).toHaveAttribute('aria-pressed','true');
});

test('collector edits a test family and confirms removal only after checking the totals', async ({page})=>{
  test.setTimeout(95000);
  await login(page,'water_external');
  await page.setViewportSize({width:375,height:812});
  await button(page,'إضافة عائلة').click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('اسم العائلة').fill('عائلة للتعديل');
  await expect(dialog.getByLabel('قراءة العداد السابقة')).toHaveCount(0);
  await button(page,'حفظ العائلة').click();
  await saved(page,'تمت إضافة العائلة');
  const original = page.locator('.family-entry').filter({hasText:'عائلة للتعديل'});
  await original.locator('.family-toggle').click();
  await original.getByRole('button',{name:'تعديل البيانات'}).click();
  await dialog.getByLabel('اسم العائلة').fill('اسم تجريبي جديد');
  await expect(page.getByLabel('رقم الشقة أو المرجع')).toHaveCount(0);
  await dialog.getByLabel('القراءة السابقة').fill('23.5');
  await dialog.getByLabel('الدين عند إضافة العائلة').fill('4.75');
  await dialog.getByLabel('القراءة الحالية').fill('26.5');
  await dialog.getByLabel('ملاحظات').fill('بعد تصحيح العداد');
  await button(page,'حفظ التعديل').click();
  await saved(page,'تم حفظ التعديلات');
  await page.reload();
  const edited = page.locator('.family-entry').filter({hasText:'اسم تجريبي جديد'});
  await expect(edited).toContainText('اسم تجريبي جديد');
  await expect(edited).toContainText('دين سابق 5 ₪');
  await expect(edited.getByLabel('القراءة السابقة')).toHaveValue('23.500');
  await expect(edited.locator('.used-units')).toHaveText('3');
  await expect(edited.locator('.row-amount')).toHaveText('9 ₪');
  await edited.locator('.family-toggle').click();
  await expect(edited.getByLabel('ملاحظات')).toHaveValue('بعد تصحيح العداد');
  await edited.getByRole('button',{name:'حذف العائلة'}).click();
  await expect(dialog).toContainText('هل أنت متأكد');
  await expect(dialog).toContainText('14 ₪');
  await preview(page,'confirm-removal','.family-dialog');
  await dialog.getByRole('button',{name:'إلغاء',exact:true}).click();
  await expect(edited).toBeVisible();
  await page.getByText('المزيد',{exact:true}).click();
  await button(page,'إدارة العائلات').click();
  const family = page.locator('.family').filter({hasText:'اسم تجريبي جديد'});
  await family.getByRole('button',{name:'حذف العائلة'}).click();
  await dialog.getByRole('button',{name:'نعم، احذف العائلة'}).click();
  await saved(page,'تم حذف العائلة');
  await expect(family).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole('table',{name:'كشف الأسبوع'})).toBeVisible();
  await expect(edited).toHaveCount(0);
  await expect(page.locator('.family-entry').filter({hasText:'اشتراك عداد خارجي'})).toBeVisible();
});

test('council reads each week and month, hides private text and keeps its chosen theme',async ({page})=>{
  test.setTimeout(100000);
  await login(page,'admin');
  await expect(page.locator('.audit-cards .activity')).toHaveCount(5);
  await expect(page.locator('.fund-split .kpi')).toHaveCount(6);
  await expect(page.locator('.fund-split .kpi').filter({hasText:'صافي المياه'})).toContainText('40 ₪');
  await expect(page.locator('.fund-split .kpi').filter({hasText:'صافي الخدمات'})).toContainText('128 ₪');
  const summary=await (await page.request.get('/api/admin/summary')).json();
  await page.request.post('/api/auth/logout',{data:{}});
  await page.goto('/r/'+summary.token);
  await expect(page.locator('.fund-split .kpi')).toHaveCount(6);
  await expect(page.locator('.fund-split .kpi').filter({hasText:'صافي المياه'})).toContainText('40 ₪');
  await expect(page.locator('.fund-split .kpi').filter({hasText:'صافي الخدمات'})).toContainText('128 ₪');
  await expect(page.locator('.audit-cards')).toHaveCount(0);
  await button(page,'الوضع الداكن').click();
  const nav=page.getByRole('navigation',{name:'صفحات المجلس'});
  for (const [link,title,name] of [['أبو آدم','المياه الخارجية','اشتراك عداد خارجي'],['أبو العز','المياه الداخلية','اشتراك عداد داخلي'],['أبو مصعب','الخدمات','سجل التحصيل الخاص']]){
    await nav.getByRole('link',{name:link}).click();
    await expect(page.locator('.council-title')).toContainText(title);
    await expect(page.locator('.council-table')).toContainText(name);
    const selector=page.locator('.council-tools select');
    await expect(selector.locator('option')).toHaveCount(2);
    await selector.selectOption({index:1});
    await expect(page.locator('.council-table')).toContainText(name);
    await expect(page.locator('.council-table button,.council-table input')).toHaveCount(0);
    await checkWidths(page,'council '+title);
    await button(page,'العائلات').click();
    await expect(page.locator('.council-table')).toContainText('الاشتراك');
    await page.getByLabel('بحث عن عائلة').fill(name);
    await expect(page.locator('.council-table tbody tr')).toHaveCount(1);
  }
  await nav.getByRole('link',{name:'أبو كريم'}).click();
  await expect(page.locator('.council-title')).toContainText('أبو كريم الشرفا');
  await expect(page.locator('.movements')).toBeVisible();
  await page.getByRole('combobox',{name:'مسؤول الدفع',exact:true}).selectOption({label:'أبو مصعب صبح'});
  await expect(page.locator('.movement-totals')).toContainText('120 ₪');
  await expect(page.locator('body')).not.toContainText(/استلام خاص|ملاحظة داخلية|سجل التحصيل الخاص/);
  await page.reload();
  await expect(button(page,'الوضع الفاتح')).toBeVisible();
  await page.goto('/news');
  await expect(button(page,'الوضع الفاتح')).toBeVisible();
});

test('news photos publish, filter, edit and disappear after removal without a council token',async ({page})=>{
  test.setTimeout(100000);
  await login(page,'finance');
  await page.locator('.side').getByRole('link',{name:'أخبارنا'}).click();
  await page.getByLabel('نوع المنشور').selectOption('notice');
  await page.getByLabel('العنوان').fill('إعلان اختبار المنطقة');
  await page.getByLabel('نص الخبر').fill('نص توضيحي للاختبار');
  await page.locator('input[type=file]').setInputFiles('public/logo.jpg');
  await expect(page.locator('.photo-editor img')).toHaveCount(1);
  await button(page,'نشر الآن').click();
  await expect(page.locator('.story')).toContainText('إعلان اختبار المنطقة');
  await page.reload();
  await button(page,'تعديل المنشور').click();
  await page.getByLabel('العنوان').fill('تحديث تجريبي');
  await button(page,'حفظ التعديلات').click();
  await expect(page.locator('.story')).toContainText('تحديث تجريبي');
  await page.request.post('/api/auth/logout',{data:{}});
  await page.goto('/news');
  const photo=page.locator('.news-cover img');
  await expect(photo).toBeVisible();
  await expect.poll(()=>photo.evaluate(el=>(el as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
  const url=(await photo.getAttribute('src'))!;
  await expect(page.locator('body')).not.toContainText(/تعديل المنشور|الصندوق|إدارة العائلات/);
  await checkWidths(page,'news');
  await preview(page,'community-news','.public-news');
  await button(page,'الأخبار').click();
  await expect(page.getByText('لا توجد نتائج مطابقة.')).toBeVisible();
  await button(page,'الإعلانات').click();
  await page.getByLabel('ابحث في الأخبار').fill('توضيحي');
  await expect(page.locator('.story')).toContainText('تحديث تجريبي');
  await button(page,'تكبير الصورة').click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await button(page,'إغلاق').click();
  await login(page,'admin');
  await page.goto('/admin/news');
  // Check an actual image uploaded by a browser survives a MySQL backup round trip.
  const backup = await (await page.request.get('/api/admin/backup')).json();
  const {createTestDatabase}=require('../../backend/test/mysql-test-env.cjs');
  const {restore}=require('../../backend/src/restore');
  const mysql=require('../../backend/node_modules/mysql2/promise');
  const copy=await createTestDatabase();
  let connection;
  try {
    const env=copy.env;
    connection=await mysql.createConnection({host:env.DB_HOST,port:Number(env.DB_PORT),user:env.DB_USER,
      password:env.DB_PASSWORD,database:env.DB_NAME,allowPublicKeyRetrieval:true,timezone:'Z'});
    await restore(connection,backup);
    const [[row]]=await connection.query('SELECT jpeg FROM news_images WHERE id=?',[Number(url.split('/').pop())]);
    const apiBytes=await (await page.request.get(url)).body();
    expect(Buffer.from(row.jpeg,'base64').equals(apiBytes)).toBeTruthy();
  } finally {
    if(connection) await connection.end();
    await copy.cleanup();
  }
  await button(page,'حذف المنشور').click();
  await expect(page.getByText('تم حذف الخبر')).toBeVisible();
  await page.goto('/news');
  await expect(page.getByText('لا توجد أخبار منشورة حتى الآن.')).toBeVisible();
  expect((await page.request.get(url)).status()).toBe(404);
});

test('admin disables an account, can dismiss the prompt and then remove it', async ({page}) => {
  await login(page, 'admin');
  const username = usersPrefix + 'remove';
  const response = await page.request.post('/api/admin/users', {
    data: { name: 'حساب مؤقت', username, password, role: 'editor' }
  });
  expect(response.status()).toBe(201);
  const namedUser = usersPrefix + 'karim';
  const named = await page.request.post('/api/admin/users', {
    data: {name:'أبو كريم الشرفا',username:namedUser,password,role:'finance'}
  });
  expect(named.status()).toBe(201);
  await page.goto('/admin/users');
  const protectedRow = page.locator('tbody tr').filter({hasText:namedUser});
  await protectedRow.getByRole('button',{name:'تعطيل'}).click();
  await expect(protectedRow).toContainText('له بيانات مسجّلة');
  await expect(protectedRow.getByRole('button',{name:'حذف الحساب'})).toHaveCount(0);
  const row = page.locator('tbody tr').filter({hasText:username});
  const remove = row.getByRole('button',{name:'حذف الحساب'});
  await expect(row).toBeVisible();
  await expect(remove).toHaveCount(0);
  await row.getByRole('button',{name:'تعطيل'}).click();
  await expect(remove).toBeVisible();
  await checkWidths(page,'disabled user');
  page.removeAllListeners('dialog');
  page.once('dialog', dialog => dialog.dismiss());
  await remove.click();
  await expect(row).toBeVisible();
  page.once('dialog', dialog => dialog.accept());
  await remove.click();
  await expect(row).toHaveCount(0);
  await page.reload();
  await expect(page.locator('tbody tr').filter({hasText:'qa_admin'})).toBeVisible();
  await expect(row).toHaveCount(0);
});

test('period management exports the selection and limits confirmed cleanup and activation to one department',async ({page})=>{
  test.setTimeout(120000);
  const manage = async (d: string) => {
    await page.goto(ops + d);
    await page.getByText('المزيد',{exact:true}).click();
    await button(page,d === 'services' ? 'إدارة الأشهر' : 'إدارة الأسابيع').click();
    await expect(page.locator('.period-admin')).toBeVisible();
    await expect(button(page,'العودة للجدول')).toBeEnabled();
  };
  await login(page,'finance');
  await manage('water_internal');
  await expect(page.locator('.admin-actions')).toHaveCount(0);
  await exportFile(page,'Excel');
  await page.request.post('/api/auth/logout',{data:{}});
  await login(page,'admin');
  await manage('water_external');
  const picker = page.getByRole('combobox',{name:'اختر الأسبوع'});
  const entries = picker.locator('option');
  await expect(entries).toHaveCount(3);
  await checkWidths(page,'period management');
  await accessibility(page);
  await picker.selectOption({index:1});
  expect(readSheet(await exportFile(page,'Excel'))[1].values[0]).toContain('2026-11-26');
  await exportFile(page,'PDF');
  const dialog = page.getByRole('dialog');
  await button(page,'حذف الأسبوع').click();
  await expect(dialog).toContainText('يوجد كشف أحدث');
  await expect(dialog.locator('.confirm-remove')).toHaveCount(0);
  await button(page,'إلغاء').click();

  await picker.selectOption({index:2});
  expect(readSheet(await exportFile(page,'Excel'))[1].values[0]).toContain('2026-12-21');
  await button(page,'حذف الأسبوع').click();
  await expect(dialog).toContainText('21/12/2026');
  await expect(button(page,'نعم، احذف الأسبوع')).toBeDisabled();
  await button(page,'إلغاء').click();
  await expect(entries).toHaveCount(3);
  await button(page,'حذف الأسبوع').click();
  await dialog.getByRole('checkbox').check();
  await button(page,'نعم، احذف الأسبوع').click();
  await saved(page,'تم حذف الأسبوع');
  await expect(entries).toHaveCount(2);
  await button(page,'حذف كل الأسابيع').click();
  await expect(dialog).toContainText('عائلات ستُحذف من القسم');
  await page.setViewportSize({width:320,height:640});
  await expect.poll(() => dialog.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await dialog.getByRole('checkbox').check();
  await button(page,'نعم، احذف كل الأسابيع').click();
  await saved(page,'تم حذف كل الأسابيع');
  await expect(page.locator('.period-admin')).toContainText('لا توجد كشوف');
  await button(page,'بدء العمل الفعلي').click();
  await saved(page,'بدأ العمل الفعلي');
  await manage('water_external');
  await expect(button(page,'بدء العمل الفعلي')).toHaveCount(0);
  await expect(page.locator('.period-admin')).toContainText('الفارغة فقط');
  await expect(picker).toHaveCount(0);
  const cleared = await (await page.request.get('/api/building/water_external/families')).json();
  expect(cleared.families).toEqual([]);
  await manage('water_internal');
  await expect(entries).toHaveCount(3);
  await expect(button(page,'بدء العمل الفعلي')).toBeVisible();
  await manage('services');
  await expect(page.getByText('حماية دفعات الخدمات')).toBeVisible();
  await expect(button(page,'حذف الشهر')).toHaveCount(0);
  await expect(button(page,'حذف كل الأشهر')).toHaveCount(0);
  await expect(button(page,'بدء العمل الفعلي')).toBeVisible();
  await expect(page.getByRole('combobox',{name:'اختر الشهر'}).locator('option')).toHaveCount(2);
  await exportFile(page,'Excel');
});

test('admin uses the standalone debt ledger on mobile and desktop without moving any cash',async ({page})=>{
  test.setTimeout(90000);
  await login(page,'finance');
  await expect(page.getByRole('link',{name:'مديونات العمارة'})).toHaveCount(0);
  await page.goto('/admin/debts');
  await expect(page.getByText('مديونات العمارة متاحة للمدير فقط.')).toBeVisible();
  await page.request.post('/api/auth/logout',{data:{}});
  await login(page,'admin');
  const summary = async () => (await page.request.get('/api/admin/summary')).json();
  const before = await summary();
  await page.getByRole('link',{name:'مديونات العمارة'}).click();
  await expect(page).toHaveURL(/\/admin\/debts$/);
  await button(page,'إضافة مديونية').click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('اسم الشخص').fill('محمد');
  await dialog.getByLabel('المبلغ المدفوع').fill('500');
  await dialog.getByLabel('تاريخ الدفع').fill('2026-01-01');
  await dialog.getByLabel('سبب الدفع').fill('صيانة المصعد');
  await button(page,'حفظ المديونية').click();
  const record = page.locator('.debt-record').filter({hasText:'محمد'});
  await expect(record).toContainText('500 ₪');
  await checkWidths(page,'building debts');
  await page.setViewportSize({width:320,height:740});
  await button(page,'تسجيل خصم').click();
  await dialog.getByLabel('نوع الخصم').selectOption('services');
  await dialog.getByLabel('مبلغ الخصم').fill('501');
  await expect(button(page,'تأكيد الخصم')).toBeDisabled();
  await dialog.getByLabel('مبلغ الخصم').fill('50');
  await dialog.getByLabel('تاريخ الخصم').fill('2026-02-01');
  await dialog.getByLabel('تفاصيل الخصم').fill('شهر شباط');
  await expect(dialog).toContainText('450 ₪');
  await button(page,'تأكيد الخصم').click();
  await expect(record).toContainText('450 ₪');
  await page.reload();
  await record.locator('summary').click();
  await expect(record).toContainText('شهر شباط');
  await expect(record).toContainText('01/02/2026');
  await expect(record).toContainText('خدمات');
  await accessibility(page);
  await button(page,'تسجيل خصم').click();
  await dialog.getByLabel('نوع الخصم').selectOption('services');
  await dialog.getByLabel('مبلغ الخصم').fill('50');
  await dialog.getByLabel('تاريخ الخصم').fill('2026-02-01');
  await expect(dialog.getByRole('alert')).toContainText('يوجد خصم مماثل');
  page.removeAllListeners('dialog');
  page.once('dialog',d=>d.dismiss());
  await button(page,'تأكيد الخصم').click();
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('نوع الخصم').selectOption('water');
  await expect(dialog.getByRole('alert')).toHaveCount(0);
  await dialog.getByLabel('مبلغ الخصم').fill('450');
  await button(page,'تأكيد الخصم').click();
  await expect(record).toContainText('مسدّدة');
  await expect(button(page,'تسجيل خصم')).toHaveCount(0);
  await page.getByLabel('حالة الرصيد').selectOption('open');
  await expect(record).toHaveCount(0);
  await page.getByLabel('حالة الرصيد').selectOption('settled');
  await expect(record).toContainText('صيانة المصعد');
  const after = await summary();
  for (const key of ['balance','income','expense','buckets','count']) expect(after[key]).toEqual(before[key]);
});

test('admin previews, cancels and confirms a deduction undo and a whole debt removal',async ({page})=>{
  test.setTimeout(90000);
  await login(page,'admin');
  const path = '/api/admin/debts';
  const create = async (url:string, data:object) => {
    const response = await page.request.post(url,{data:{...data,request_id:randomUUID()}});
    expect(response.status()).toBe(201);
    return (await response.json()).id;
  };
  const id = await create(path,{name:'تجربة التراجع',reason:'صيانة تجريبية',date:'2026-01-01',amount:300});
  const history = path+'/'+id+'/deductions';
  const fee = {category:'services',date:'2026-01-02',amount:50,expected_remaining:'300.00'};
  await create(history,fee);
  await page.goto('/admin/debts');
  await page.setViewportSize({width:320,height:740});
  const card = page.locator('.debt-record').filter({hasText:'تجربة التراجع'});
  const balance = card.locator('.debt-amounts dd.inc');
  const dialog = page.getByRole('dialog');
  const remove = card.getByRole('button',{name:'حذف المديونية',exact:true});
  const services = card.locator('li').filter({hasText:'خدمات'}).getByRole('button',{name:'حذف الخصم'});
  await expect(balance).toHaveText('250 ₪');
  await card.locator('summary').click();
  await services.click();
  await expect(dialog).toContainText('250 ₪');
  await expect(dialog).toContainText('300 ₪');
  await expect(dialog).toContainText('50 ₪');
  await expect(dialog.getByRole('button',{name:'إلغاء'})).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(balance).toHaveText('250 ₪');
  await services.click();
  await button(page,'تأكيد حذف الخصم').click();
  await expect(balance).toHaveText('300 ₪');
  await expect(card.locator('summary')).toHaveCount(0);
  await page.reload();
  await expect(balance).toHaveText('300 ₪');
  await create(history,fee);
  await page.reload();
  await expect(balance).toHaveText('250 ₪');
  await remove.click();
  await expect(dialog).toContainText('وكل خصوماته (1)');
  await button(page,'إلغاء').click();
  await expect(balance).toHaveText('250 ₪');
  await remove.click();
  await create(history,{...fee,category:'water',amount:250,expected_remaining:'250.00'});
  await button(page,'تأكيد حذف المديونية').click();
  await expect(page.locator('.debt-page').getByRole('alert')).toContainText('تغيّر سجل الخصومات');
  await expect(card).toContainText('مسدّدة');
  await page.getByLabel('حالة الرصيد').selectOption('settled');
  await card.locator('summary').click();
  await checkWidths(page,'debt deletion actions');
  await services.click();
  await button(page,'تأكيد حذف الخصم').click();
  await expect(balance).toHaveText('50 ₪');
  await expect(card.getByRole('button',{name:'تسجيل خصم'})).toBeVisible();
  await expect(card.locator('li')).toHaveCount(1);
  await expect(card.locator('li')).toContainText('مياه');
  await remove.click();
  await expect(dialog).toContainText('تجربة التراجع');
  await expect(dialog).toContainText('وكل خصوماته (1)');
  await button(page,'تأكيد حذف المديونية').click();
  await expect(page.locator('.debt-page').getByRole('status')).toContainText('تم حذف مديونية');
  await expect(card).toHaveCount(0);
  await page.reload();
  await expect(button(page,'إضافة مديونية')).toBeEnabled();
  await expect(card).toHaveCount(0);
});

test('admin increases an open and settled debt, checks history, undoes an increase and deletes on mobile and desktop', async ({page}) => {
  test.setTimeout(120000);
  await login(page,'admin');
  const summary = async () => (await page.request.get('/api/admin/summary')).json();
  const before = await summary();
  const path = '/api/admin/debts';
  const created = await page.request.post(path,{
    data:{name:'أبو رائد',reason:'شراء كابل كهرباء',date:'2026-04-01',amount:400,request_id:randomUUID()}
  });
  expect(created.status()).toBe(201);
  const {id} = await created.json();
  await page.goto('/admin/debts');
  await page.setViewportSize({width:320,height:740});
  const card = page.locator('.debt-record').filter({hasText:'أبو رائد'});
  const dialog = page.getByRole('dialog');
  const increaseBtn = card.getByRole('button',{name:'زيادة الدين',exact:true});
  const deductBtn = card.getByRole('button',{name:'تسجيل خصم',exact:true});
  await expect(increaseBtn).toBeVisible();
  await expect(deductBtn).toBeVisible();

  // Increase debt via DebtDialog (no category field, required reason, remaining preview)
  await increaseBtn.click();
  await expect(dialog.getByLabel('نوع الخصم')).toHaveCount(0);
  await dialog.getByLabel('مبلغ الزيادة (₪)').fill('100');
  await dialog.getByLabel('تاريخ الزيادة').fill('2026-04-05');
  await dialog.getByLabel('سبب الزيادة').fill('تمديد خط إضافي');
  await expect(dialog).toContainText('المتبقي بعد الزيادة 500 ₪');
  await button(page,'تأكيد الزيادة').click();
  await expect(page.locator('.debt-page .alert.ok')).toContainText('تمت زيادة الدين');

  // Verify 4 card figures: original 400, increases 100, deductions 0, remaining 500
  const values = card.locator('.debt-amounts dd');
  await expect(values).toHaveText(['400 ₪','100 ₪','0 ₪','500 ₪']);

  // Reload and inspect increases history list (date, reason, amount, author)
  await page.reload();
  await card.locator('summary',{hasText:'سجل الزيادات (1)'}).click();
  await expect(card).toContainText('05/04/2026');
  await expect(card).toContainText('QA Admin');
  await expect(card).toContainText('تمديد خط إضافي');
  await expect(card).toContainText('100 ₪');
  await checkWidths(page,'debt increases history');
  await page.setViewportSize({width:375,height:812});
  await accessibility(page);

  // Similar increase confirmation (dismiss first, then accept)
  await increaseBtn.click();
  await dialog.getByLabel('مبلغ الزيادة (₪)').fill('100');
  await dialog.getByLabel('تاريخ الزيادة').fill('2026-04-05');
  await dialog.getByLabel('سبب الزيادة').fill('تمديد إضافي ثانٍ');
  await expect(dialog.getByRole('alert')).toContainText('توجد زيادة مماثلة');
  page.removeAllListeners('dialog');
  page.once('dialog',d=>d.dismiss());
  await button(page,'تأكيد الزيادة').click();
  await expect(dialog).toBeVisible();
  page.once('dialog',d=>d.accept());
  await button(page,'تأكيد الزيادة').click();
  await expect(values).toHaveText(['400 ₪','200 ₪','0 ₪','600 ₪']);

  // Settle completely via deduction -> "زيادة الدين" remains visible on settled debt
  await deductBtn.click();
  await dialog.getByLabel('نوع الخصم').selectOption('services');
  await dialog.getByLabel('مبلغ الخصم (₪)').fill('600');
  await dialog.getByLabel('تاريخ الخصم').fill('2026-04-06');
  await button(page,'تأكيد الخصم').click();
  await expect(card).toContainText('مسدّدة');
  await expect(deductBtn).toHaveCount(0);
  await expect(increaseBtn).toBeVisible();
  await expect(values).toHaveText(['400 ₪','200 ₪','600 ₪','0 ₪']);

  // Undo an increase when remaining would become negative is refused in UI
  await card.locator('summary',{hasText:'سجل الزيادات (2)'}).click();
  await card.locator('li',{hasText:'تمديد إضافي ثانٍ'}).getByRole('button',{name:'حذف الزيادة'}).click();
  await expect(dialog).toContainText('لا يمكن حذف الزيادة');
  await expect(button(page,'تأكيد حذف الزيادة')).toBeDisabled();
  await button(page,'إلغاء').click();

  // Increase the settled debt (from settled filter too) -> reopens it
  await page.getByLabel('حالة الرصيد').selectOption('settled');
  await expect(card).toBeVisible();
  await increaseBtn.click();
  await dialog.getByLabel('مبلغ الزيادة (₪)').fill('150');
  await dialog.getByLabel('تاريخ الزيادة').fill('2026-04-07');
  await dialog.getByLabel('سبب الزيادة').fill('مضخة احتياطية');
  await expect(dialog).toContainText('المتبقي بعد الزيادة 150 ₪');
  await button(page,'تأكيد الزيادة').click();
  await expect(values).toHaveText(['400 ₪','350 ₪','600 ₪','150 ₪']);
  await expect(deductBtn).toBeVisible();

  // Undo the 150 increase (cancel once with Escape, then confirm)
  await card.locator('summary',{hasText:'سجل الزيادات (3)'}).click();
  const undoReopen = card.locator('li',{hasText:'مضخة احتياطية'}).getByRole('button',{name:'حذف الزيادة'});
  await undoReopen.click();
  await expect(dialog).toContainText('المتبقي بعد الحذف 0 ₪');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await undoReopen.click();
  await button(page,'تأكيد حذف الزيادة').click();
  await expect(page.locator('.debt-page .alert.ok')).toContainText('تم حذف الزيادة');
  await expect(values).toHaveText(['400 ₪','200 ₪','600 ₪','0 ₪']);

  // Dark mode + accessibility check on debts page
  await page.locator('.admin-theme button').click();
  await expect(page.locator('html')).toHaveAttribute('data-theme','dark');
  await accessibility(page);
  await page.locator('.admin-theme button').click();

  // Delete-debt dialog shows original, increases, total, deductions, remaining, and goes stale on concurrent increase
  await card.getByRole('button',{name:'حذف المديونية',exact:true}).click();
  await expect(dialog).toContainText('المبلغ الأصلي 400 ₪');
  await expect(dialog).toContainText('الزيادات 200 ₪');
  await expect(dialog).toContainText('إجمالي المديونية 600 ₪');
  await expect(dialog).toContainText('الخصومات 600 ₪');
  await expect(dialog).toContainText('المتبقي له 0 ₪');
  const bgIncrease = await page.request.post(path+'/'+id+'/increases',{
    data:{amount:25,date:'2026-04-08',reason:'زيادة متزامنة',expected_remaining:'0.00',request_id:randomUUID()}
  });
  expect(bgIncrease.status()).toBe(201);
  await button(page,'تأكيد حذف المديونية').click();
  await expect(page.locator('.debt-page').getByRole('alert')).toContainText('تغيّر سجل الخصومات');
  await expect(values).toHaveText(['400 ₪','225 ₪','600 ₪','25 ₪']);

  // Now confirm fresh delete-debt dialog
  await card.getByRole('button',{name:'حذف المديونية',exact:true}).click();
  await expect(dialog).toContainText('المبلغ الأصلي 400 ₪');
  await expect(dialog).toContainText('الزيادات 225 ₪');
  await expect(dialog).toContainText('إجمالي المديونية 625 ₪');
  await button(page,'تأكيد حذف المديونية').click();
  await expect(card).toHaveCount(0);

  // Verify cash totals and audit feed untouched
  const after = await summary();
  for (const key of ['balance','income','expense','buckets','count']) expect(after[key]).toEqual(before[key]);
  expect(JSON.stringify(after)).not.toContain('debt_increased');
  expect(JSON.stringify(after)).not.toContain('تمديد خط إضافي');
});

test('external water: add independent fills on mobile and pay a single rounded bill',async ({page})=>{
  test.setTimeout(110000);
  await login(page,'water_external');
  const endpoint = '/api/building/water_external';
  const name = 'اختبار تعبئات متكررة';
  const family = await page.request.post(endpoint+'/families',{data:{name}});
  expect(family.status()).toBe(201);
  const period = await page.request.post(endpoint+'/periods',{data:{starts:'2027-03-01',rate:10}});
  expect(period.status()).toBe(201);
  await page.setViewportSize({width:375,height:812});
  await page.reload();
  const card = page.locator('.family-entry').filter({hasText:name});
  const add = card.getByRole('button',{name:'إضافة تعبئة'});
  await expect(card.getByRole('button',{name:'حفظ التعبئات'})).toHaveCount(0);
  const payment = card.locator('.pay-button');
  const total = card.locator('.fill-total .row-amount > bdi');
  const pair = async (n:number,previous:string,current:string) => {
    const suffix = n===1?'':' للتعبئة '+n;
    await card.getByLabel('القراءة السابقة'+suffix,{exact:true}).fill(previous);
    await card.getByLabel('القراءة الحالية'+suffix,{exact:true}).fill(current);
  };
  await pair(1,'20','20.62');
  await add.click();
  await expect(payment).toBeDisabled();
  await pair(2,'1','0.1');
  await expect(payment).toBeDisabled();
  await pair(2,'1','1.31');
  await expect(card.locator('tr:not(.fill-total) .row-amount > bdi')).toHaveText(['6.20 ₪','3.10 ₪']);
  await expect(total).toHaveText('10 ₪');
  await expect(card.locator('.fill-total')).toContainText('9.30 ₪');
  await expect(button(page,'تصدير Excel')).toBeDisabled();
  await card.getByLabel('القراءة الحالية للتعبئة 2').blur();
  await expect(page.locator('.reading-notice')).toContainText('تم حفظ القراءة');
  await page.reload();
  await expect(total).toHaveText('10 ₪');
  await expect(card.locator('.payment-choice')).toHaveCount(1);
  await partialPayment(page,name,'4');
  await saved(page,'تم تسجيل الدفعة');
  await add.click();
  await pair(3,'80','80.07');
  await add.click();
  await pair(4,'3','3.01');
  await expect(total).toHaveText('11 ₪');
  await card.getByRole('button',{name:'إزالة التعبئة 4'}).click();
  await expect(total).toHaveText('10 ₪');
  await add.click();
  await pair(4,'3','3.01');
  await card.getByLabel('القراءة الحالية للتعبئة 4').press('Enter');
  await expect(page.locator('.reading-notice')).toContainText('تم حفظ القراءة');
  await page.reload();
  await expect(card.locator('.fill-number')).toHaveCount(4);
  await expect(card.locator('.family-name').first()).toContainText('متبقٍ 7 ₪');
  await expect(card.locator('.fill-total .used-units')).toHaveText('1.01');
  await add.click();
  await card.getByRole('button',{name:'تراجع',exact:true}).click();
  await expect(card.locator('.fill-number')).toHaveCount(4);
  await checkWidths(page,'external water multiple fills');
  await page.setViewportSize({width:375,height:812});
  await accessibility(page);
  await preview(page,'external-four-fills','.family-entry.multi-fill');
  const entries = readSheet(await exportFile(page,'Excel'));
  expect(entries.slice(5,10).map((r:{values:string[]})=>r.values[5])).toEqual(['6.2','3.1','0.7','0.1','11']);
  await exportFile(page,'PDF');
  await card.locator('.pay-button').click();
  await saved(page,'تم تسجيل الدفعة');
  await page.reload();
  await expect(card.locator('.pay-button')).toHaveAttribute('aria-pressed','true');
  await expect(card.locator('.fill-number')).toHaveCount(4);
});

test('admin can inspect database health without uploading or restoring a file', async ({page}) => {
  await login(page,'admin');
  await page.goto('/admin/settings');
  await button(page,'فحص قاعدة البيانات').click();
  await expect(page.getByRole('status')).toContainText('قيود حماية القيم الستة مفعّلة');
  await expect(page.getByRole('status')).toContainText('تطابقت العلاقات الـ34');
  await expect(page.locator('input[type=file]')).toHaveCount(0);
  await checkWidths(page,'database check');
});
