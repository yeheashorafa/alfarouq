import { test, expect, type Page } from '@playwright/test';
import { randomBytes } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { readFile } from 'node:fs/promises';
const { readSheet } = require('../../backend/src/xlsx');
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
async function partialPayment(page: Page, ref: string, amount: string) {
  await page.locator('.family-entry').filter({ hasText: ref }).locator('.pay-button').click();
  await button(page, 'دفع مبلغ آخر').click();
  await page.getByLabel('المبلغ المستلم').fill(amount);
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
    new RegExp((role === 'admin' || role === 'finance' ? '/admin' : ops + role) + '$')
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

test('services to finance: pay carried debt in full, hand over, verify public privacy and statement', async ({
  page,
}) => {
  test.setTimeout(160000);
  await login(page, 'services');
  await button(page, 'العائلات').click();
  await page.getByLabel('اسم العائلة').fill('سجل التحصيل الخاص');
  await page.getByLabel('رقم الشقة أو المرجع').fill('S-007');
  await page.getByLabel('الرصيد السابق').fill('15');
  await button(page, 'إضافة اشتراك').click();
  await saved(page, 'تمت إضافة الاشتراك');
  await checkWidths(page, 'services subscriptions');
  await button(page, 'الكشف والتحصيل').click();
  await page.getByLabel('بداية الفترة').fill('2026-01');
  await expect(page.getByLabel('الاشتراك الشهري')).toHaveValue('50');
  await button(page, 'إنشاء الفترة').click();
  await saved(page, 'تم إنشاء الفترة');
  const card = page.locator('.family-entry').filter({ hasText: 'S-007' });
  await expect(card).toContainText('15 ₪');
  await expect(card).toContainText('50 ₪');
  await partialPayment(page, 'S-007', '20');
  await saved(page, 'تم تسجيل الدفعة');
  await expect(card).toContainText('دفع جزئي');
  await button(page, 'حفظ وإغلاق الفترة').click();
  await saved(page);
  await expect(button(page, 'إعادة فتح الفترة')).toHaveCount(0);
  await expect(page.getByLabel('بداية الفترة')).toHaveValue('2026-02');
  await page.getByLabel('الاشتراك الشهري').fill('55');
  await button(page, 'إنشاء الفترة').click();
  await saved(page, 'تم إنشاء الفترة');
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
  await expect(card.locator('.pay-button')).toBeDisabled();
  await exportFile(page, 'PDF');
  const firstSheet = readSheet(await exportFile(page, 'Excel'));
  expect(
    firstSheet.some((r: { values: string[] }) => r.values.includes('S-007') && r.values.includes('100'))
  ).toBeTruthy();
  await checkWidths(page, 'services settled invoice');
  await accessibility(page);
  await button(page, 'العائلات').click();
  await button(page, 'كشف الحساب').click();
  await expect(page.locator('.statement')).toContainText('120 ₪');
  await expect(button(page, 'عكس الدفعة')).toHaveCount(0);
  const data = await downloadSheet(page, 'تنزيل كشف Excel');
  expect(data[2].values[13]).toBe('0');
  await checkWidths(page, 'family statement');
  await button(page, 'التسليمات').click();
  await page.getByLabel('مبلغ التسليم').fill('120');
  await button(page, 'إرسال طلب تسليم').click();
  await saved(page, 'تم إرسال طلب التسليم');
  await expect(page.locator('.handover')).toContainText('بانتظار الاستلام');
  await expect(button(page, 'تأكيد الاستلام')).toHaveCount(0);
  await page.goto(ops + 'water_internal');
  await expect(page).toHaveURL(/building\/services$/);
  await button(page, 'تسجيل الخروج').click();
  await expect(page).toHaveURL(/login$/);
  await login(page, 'finance');
  await page.goto('/admin/building');
  const target = page.locator('.handover').filter({ hasText: 'V2 services' });
  await expect(target).toContainText('120 ₪');
  await checkWidths(page, 'finance handover inbox');
  await accessibility(page);
  const initial = await (await page.request.get('/api/admin/summary')).json();
  await target.getByRole('button', { name: 'تأكيد الاستلام' }).click();
  await saved(page, 'تم الاستلام وتسجيل المدخول');
  await expect(target).toHaveCount(0);
  const after = await (await page.request.get('/api/admin/summary')).json();
  expect(after.balance - initial.balance).toBe(120);
  await page.goto('/admin/transactions');
  await expect(page.getByText(/تسليم معتمد/).first()).toBeVisible();
  const exported = await downloadSheet(page, 'تصدير كل الحركات Excel');
  expect(exported.some((r: { values: string[] }) => r.values[3] === '120' && r.values[10])).toBeTruthy();
  await page.goto('/r/' + after.token);
  await expect(page.getByText('الرصيد الحالي للصندوق')).toBeVisible();
  await expect(page.locator('body')).not.toContainText(
    /سجل التحصيل الخاص|V2 services|سجل التعديلات|آخر الحركات|المستحقات/
  );
  const movements = page.getByRole('table', { name: 'الحركات المالية' });
  await expect(movements).toContainText('تسليم الخدمات');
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
    await button(page, 'العائلات').click();
    const ref = d === 'water_internal' ? 'I-22' : 'E-22';
    await page.getByLabel('اسم العائلة').fill('اشتراك عداد');
    await page.getByLabel('رقم الشقة أو المرجع').fill(ref);
    await page.getByLabel('القراءة الأولية').fill('10.125');
    await button(page, 'إضافة اشتراك').click();
    await saved(page, 'تمت إضافة الاشتراك');
    await button(page, 'الكشف والتحصيل').click();
    await page.getByLabel('بداية الفترة').fill('2026-04-01');
    await page.getByLabel('سعر الكوب').fill('2');
    await button(page, 'إنشاء الفترة').click();
    await saved(page, 'تم إنشاء الفترة');
    const card = page.locator('.family-entry').filter({ hasText: ref });
    await page.getByLabel('سعر الكوب').fill('3');
    await expect(button(page,'تصدير Excel')).toBeDisabled();
    await button(page,'تطبيق على الجميع').click();
    await saved(page,'تم تطبيق السعر على الكشف');
    await card.getByLabel('القراءة الحالية').fill('12.250');
    await expect(button(page,'تصدير PDF')).toBeDisabled();
    await card.locator('.family-toggle').click();
    await card.getByLabel('ملاحظات').fill('تجربة القراءة');
    await card.getByRole('button', { name: 'حفظ السجل' }).click();
    await saved(page);
    await expect(card).toContainText('6.38 ₪');
    await expect(card).toContainText('2.125');
    await partialPayment(page, ref, '2');
    await saved(page, 'تم تسجيل الدفعة');
    await checkWidths(page, d + ' partial payment');
    await accessibility(page);
    await button(page, 'حفظ وإغلاق الفترة').click();
    await saved(page);
    await expect(page.getByLabel('بداية الفترة')).toHaveValue('2026-04-08');
    await button(page, 'إنشاء الفترة').click();
    await saved(page, 'تم إنشاء الفترة');
    await expect(card).toContainText('4.38 ₪');
    await expect(card).toContainText('12.250');
    await expect(page.locator('input[type=file]')).toHaveCount(0);
    const rows = readSheet(await exportFile(page, 'Excel'));
    expect(rows[3].values[1]).toBe(ref);
    expect(rows[3].values[7]).toBe('4.38');
    await page.getByLabel('الفترة', { exact: true }).selectOption({ index: 1 });
    await expect(card).toContainText('6.38 ₪');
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
  await button(page, 'العائلات').click();
  await page.getByLabel('اسم العائلة').fill('تجربة يدوية');
  await page.getByLabel('رقم الشقة أو المرجع').fill('X-99');
  await page.getByLabel('الرصيد السابق').fill('25');
  await button(page, 'إضافة اشتراك').click();
  await saved(page, 'تمت إضافة الاشتراك');
  await button(page, 'الكشف والتحصيل').click();
  if (await button(page, 'إنشاء الفترة').count()) {
    await button(page, 'إنشاء الفترة').click();
    await saved(page, 'تم إنشاء الفترة');
  }
  const card = page.locator('.family-entry').filter({ hasText: 'X-99' });
  await card.locator('.family-toggle').click();
  await card.getByText('تسوية أو دعم').click();
  await card.getByLabel('مبلغ التسوية').fill('5');
  await card.getByLabel('سبب التسوية').fill('مساهمة اختبار');
  await card.getByRole('button', { name: 'تسجيل تسوية' }).click();
  await saved(page, 'تم تسجيل تسوية غير نقدية');
  await expect(card).toContainText('-5 ₪');
  await partialPayment(page, 'X-99', '2');
  await saved(page, 'تم تسجيل الدفعة');
  await button(page, 'العائلات').click();
  const f = page.locator('.family').filter({ hasText: 'X-99' });
  await f.getByRole('button', { name: 'كشف الحساب' }).click();
  await f.getByRole('button', { name: 'عكس الدفعة' }).click();
  await saved(page, 'تم عكس الدفعة');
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
    readSheet(await exportFile(page, 'Excel')).some((r: { values: string[] }) => r.values.includes('X-99'))
  ).toBeTruthy();
  await page.goto('/admin/users');
  await expect(page.getByText('V2 finance').first()).toBeVisible();
  await checkWidths(page, 'admin accounts');
});

test('finance moves an entry between accounts without duplicating cash and exports the chosen dates', async ({page}) => {
  test.setTimeout(100000);
  await login(page, 'finance');
  const summary = async () => (await page.request.get('/api/admin/summary')).json();
  const initial = await summary();
  await page.goto('/admin/transactions');
  await page.getByLabel('مسؤول الدفع', {exact:true}).selectOption({label:'أبو كريم الشرفا خدمات'});
  await page.getByLabel('البند', {exact:true}).selectOption({label:'خدمات'});
  await page.getByLabel('المبلغ (₪)').fill('40');
  await page.getByLabel('التاريخ', {exact:true}).fill('2026-08-14');
  await page.getByLabel('ملاحظة داخلية').fill('تجربة تصنيف البند المالي');
  await button(page, 'حفظ الحركة').click();
  const entry = page.getByRole('row').filter({hasText:'تجربة تصنيف البند المالي'});
  await expect(entry).toContainText('أبو كريم الشرفا خدمات');
  await entry.getByRole('button',{name:'نقل إلى مياه'}).click();
  await expect(entry).toContainText('أبو كريم الشرفا مياه');
  await page.reload();
  await expect(entry).toContainText('أبو كريم الشرفا مياه');
  const corrected = await summary();
  expect(corrected.count).toBe(initial.count + 1);
  expect(corrected.balance).toBeCloseTo(initial.balance + 40);
  const received = (s: typeof initial, key:string) =>
    s.payers.find((p:{account_code:string}) => p.account_code === key).received;
  expect(received(corrected,'karim_water')).toBe(received(initial,'karim_water') + 40);
  expect(received(corrected,'karim_services')).toBe(received(initial,'karim_services'));
  await page.getByText('تصدير الحركات حسب مسؤول الدفع والفترة').click();
  await page.getByLabel('حساب التصدير').selectOption({label:'أبو كريم الشرفا مياه'});
  await page.getByLabel('من تاريخ').fill('2026-08-14');
  await page.getByLabel('إلى تاريخ').fill('2026-08-14');
  const sheet = readSheet(await exportFile(page,'Excel'));
  expect(sheet[3].values[0]).toBe('أبو كريم الشرفا مياه');
  expect(sheet[3].values[4]).toBe('40');
  await exportFile(page,'PDF');
  await page.getByLabel('حساب التصدير').selectOption({label:'أبو كريم الشرفا خدمات'});
  const other = readSheet(await exportFile(page,'Excel'));
  expect(other.some((row:{values:string[]}) => row.values.includes('تجربة تصنيف البند المالي'))).toBe(false);
  await page.goto('/admin');
  await expect(page.getByText('المصروف لصيانة الخدمات',{exact:true})).toBeVisible();
  await page.goto('/r/'+corrected.token);
  await page.getByLabel('بحث في الحركات').fill('2026-08-14');
  await expect(page.getByRole('table',{name:'الحركات المالية'})).toContainText('40 ₪');
  await expect(page.locator('body')).not.toContainText(/تجربة تصنيف البند المالي|أبو كريم/);
});
