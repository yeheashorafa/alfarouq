const { test } = require('node:test');
const assert = require('node:assert/strict');
const { validDate, validPassword, validId, validAmount } = require('../src/validation');
test('calendar validation', () => {
  for (const v of ['2024-02-29', '2026-12-07']) assert.ok(validDate(v));
  for (const v of ['2026-02-29', '2026-02-30', '2026-13-01', null, []]) assert.ok(!validDate(v));
});
test('password bounds include UTF-8 bytes', () => {
  assert.ok(validPassword('a'.repeat(8)));
  assert.ok(!validPassword('a'.repeat(73)));
  assert.ok(!validPassword('ع'.repeat(40)));
  assert.ok(!validPassword(12345678));
});
test('positive integer IDs', () => {
  for (const v of [1, '2']) assert.ok(validId(v));
  for (const v of [0, -1, 1.2, true, null, '1e2', []]) assert.ok(!validId(v));
});
test('financial amount bounds and precision', () => {
  for (const v of [0.01, 12.34, '10.20', 1e7]) assert.ok(validAmount(v));
  for (const v of [0, -1, Infinity, NaN, true, null, [], 1.234, '1e3', 1.000000001, 1e8]) assert.ok(!validAmount(v));
});

const { whole, serviceAmount, billAmount, waterAmount, validReading, validPeriod, periodEnd, balances, allowed, uuid } = require('../src/accounting');
const { workbook, readSheet } = require('../src/xlsx');
const Zip = require('adm-zip');
test('exact milli-unit pricing uses a ceiling even below one cent, without changing whole totals', () => {
  assert.equal(waterAmount('10.120', 10.125, '1.00'), '1.00');
  assert.equal(waterAmount(1000.001, 1000.006, 2.99), '1.00');
  assert.equal(waterAmount(2, 2, 5), '0.00');
  assert.equal(waterAmount('14.025', 16.15, '3.00'), '7.00');
  assert.equal(waterAmount(0,6.499,1), '7.00');
  assert.equal(waterAmount(0,6.500,1), '7.00');
  assert.equal(waterAmount(1,2.5,2.33), '4.00');
  assert.equal(serviceAmount('49.50'), '50.00');
  assert.equal(serviceAmount('49.49'), '50.00');
  assert.equal(serviceAmount('49.01'), '50.00');
  assert.equal(serviceAmount('49.00'), '49.00');
  assert.equal(waterAmount(0, 0.001, 0.01), '1.00');
  assert.equal(waterAmount(0.1, 0.3, 30), '6.00');
  assert.equal(waterAmount(0, 6.001, 1), '7.00');
  assert.equal(whole(-125), -100);
  assert.equal(billAmount({department:'services', rate:'12.10', chargeable:0, amount:'0.00'}),'0.00');
  assert.equal(billAmount({department:'services', rate:'0.01', chargeable:1, amount:'0.00'}),'1.00');
  assert.throws(() => waterAmount(3, 2, 1), RangeError);
  assert.throws(() => waterAmount(0, 1e10, 1e7), RangeError);
  for (const v of [-1, '1', 1.0001, 1e11, NaN, Infinity]) assert.equal(validReading(v), false);
});
test('full calendar month including leap year and seven-day intervals', () => {
  assert.ok(validPeriod('services', '2024-02-01', '2024-02-29', 50));
  assert.ok(!validPeriod('services', '2026-02-01', '2026-02-27', 50));
  assert.ok(!validPeriod('services', '2026-03-02', '2026-03-31', 50));
  assert.ok(validPeriod('water_internal', '2026-12-29', '2027-01-05', 3));
  assert.ok(!validPeriod('water_external', '2026-12-29', '2027-01-06', 4));
  assert.ok(!validPeriod('water_external', '2026-12-29', '2027-01-05', 0));
});
test('opening arrears applied once per family with prior payments and non-cash credits', () => {
  const c = { family_id: 1, opening_due: '12.25', amount: '50', paid: '30.10', current_reading: null };
  const r = balances([
    c,
    { ...c, family_id: 2, paid: 0 },
    { ...c, amount: 60, paid: 90.15, adjustment: -2 },
    { ...c, paid: 0 },
  ]);
  assert.deepEqual(
    r.map((x) => x.previous_due),
    ['12.25', '12.25', '32.15', '0.00']
  );
  assert.deepEqual(
    r.map((x) => x.payment_status),
    ['partial', 'unpaid', 'paid', 'unpaid']
  );
  assert.throws(() => balances([{ ...c, paid: 62.26 }]), RangeError);
});
test('authorization matrix and request IDs', () => {
  for (const role of ['admin', 'editor', 'finance', 'water_internal', 'water_external', 'services']) {
    for (const d of ['services', 'water_external', 'water_internal', 'unknown'])
      assert.equal(allowed({ role }, d), d !== 'unknown' && (['admin', 'finance'].includes(role) || role === d));
  }
  assert.equal(uuid('x'), false);
});
test('Excel preserves Arabic, text references, numeric cells and never executes formulas', () => {
  const out = workbook('نموذج', [
    ['رقم', 'الاسم', 'القراءة'],
    ['0001', '=1+1 & <اختبار>', 1.125],
  ]);
  assert.deepEqual(readSheet(out)[1].values, ['0001', '=1+1 & <اختبار>', '1.125']);
  const zip = new Zip(out);
  const path = 'xl/worksheets/sheet1.xml';
  const original = zip.readAsText(path);
  assert.ok(!original.includes('<f>'));
  zip.updateFile(path, Buffer.from(original.replace('<v>', '<f>1+1</f><v>')));
  assert.throws(() => readSheet(zip.toBuffer()));
  assert.throws(() => readSheet(Buffer.from('wrong file')));
});
test('Excel accepts shared strings and blanks from desktop editors', () => {
  const zip = new Zip(workbook('نموذج', [['dummy']]));
  zip.addFile('xl/sharedStrings.xml', Buffer.from('<sst><si><r><t>اسم </t></r><r><t>العائلة</t></r></si></sst>'));
  zip.updateFile(
    'xl/worksheets/sheet1.xml',
    Buffer.from(
      '<worksheet><sheetData><row r="3"><c r="A3" t="s"><v>0</v></c><c r="C3"><v>12.5</v></c></row></sheetData></worksheet>'
    )
  );
  const r = readSheet(zip.toBuffer())[0];
  assert.equal(r.line, 3);
  assert.equal(r.values[0], 'اسم العائلة');
  assert.equal(r.values[2], '12.5');
});

test('one manual start yields exactly one water week or calendar month', () => {
  for (const d of ['water_internal','water_external']) {
    assert.equal(periodEnd(d,'2024-02-22'),'2024-02-29');
    assert.equal(periodEnd(d,'2024-02-29'),'2024-03-07');
    assert.equal(periodEnd(d,'2025-12-27'),'2026-01-03');
    assert.equal(periodEnd(d,'2025-02-29'),null);
    assert.equal(periodEnd(d,'9999-12-31'),null);
  }
  assert.equal(periodEnd('services','2024-02-01'),'2024-02-29');
  assert.equal(periodEnd('services','2025-02-01'),'2025-02-28');
  assert.equal(periodEnd('services','2025-12-01'),'2025-12-31');
  assert.equal(periodEnd('services','2024-02-02'),null);
});
