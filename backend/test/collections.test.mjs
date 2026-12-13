import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
const require = createRequire(import.meta.url);
const { createTestDatabase } = require('./mysql-test-env.cjs');
const { mime, readSheet } = require('../src/xlsx');
const mysql = require('mysql2/promise');
const Zip = require('adm-zip');
const { classify } = require('../src/payer-accounts');
const sessions = {},
  code = {},
  password = randomBytes(20).toString('hex');
let isolated, server, db, base;
async function request(role, path, body, status = 200, method = body ? 'POST' : 'GET') {
  const res = await fetch(base + path, {
    method,
    body: JSON.stringify(body),
    headers: {
      'content-type': 'application/json',
      ...(sessions[role] ? { cookie: sessions[role] } : {}),
    },
  });
  const data = res.headers.get('content-type')?.includes(mime)
    ? Buffer.from(await res.arrayBuffer())
    : await res.json();
  assert.equal(res.status, status, role + ' ' + path + ' ' + (data.error || ''));
  if (res.headers.has('set-cookie')) sessions[role] = res.headers.get('set-cookie').split(';')[0];
  return data;
}
const root = '/building/',
  patch = (role, url, body, status = 200) => request(role, url, body, status, 'PATCH');
const admin = 'admin',
  service = 'services',
  water = 'water_internal',
  finance = 'finance';
const period = (role, id) => request(role, root + 'period/' + id);
before(async () => {
  isolated = await createTestDatabase();
  Object.assign(process.env, isolated.env, {
    JWT_SECRET: randomBytes(30).toString('hex'),
    ADMIN_USERNAME: admin,
    ADMIN_NAME: 'مدير',
    ADMIN_PASSWORD: password,
  });
  const { DB_HOST: host, DB_NAME: database, DB_PORT: port, DB_USER: user, DB_PASSWORD: pwd } = isolated.env;
  const seed = await mysql.createConnection({
    host,
    database,
    port: Number(port),
    user,
    password: pwd,
    allowPublicKeyRetrieval: true,
  });
  try {
    await require('../src/schema').core(seed);
    await seed.query("INSERT INTO payers(id,name,duty) VALUES(27,'أبو كريم الشرفا','مسؤول دفع')");
    await seed.query(`INSERT INTO transactions(type,amount,date,payer_id,category,note,status) VALUES
      ('income',950,'2026-01-01',27,'خدمات',NULL,'active'),
      ('expense',125.50,'2026-01-02',27,'صيانة','مضخة المياه','active'),
      ('income',200,'2026-01-02',27,'تعبئة مياه','المياه الخارجية','active'),
      ('expense',20,'2026-01-02',27,'أخرى','غير محدد','active'),
      ('income',30,'2026-01-03',27,'خدمات','مياه','active'),
      ('expense',75,'2026-01-02',27,'نظافة',NULL,'cancelled')`);
  } finally {
    await seed.end();
  }
  const app = require('../src/server');
  db = require('../src/db');
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = 'http://127.0.0.1:' + server.address().port + '/api';
  for (const role of [admin, finance, 'editor', water, service]) {
    if (role !== admin)
      await request(admin, '/admin/users', { role, name: 'تجربة', username: role, password }, 201);
    await request(role, '/auth/login', { username: role, password });
  }
});
after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  try {
    if (db) await db.close();
  } finally {
    if (isolated) await isolated.cleanup();
  }
});
test('old cash is assigned once, disputed entries held for audited manager review', async () => {
  assert.equal(classify('أخرى', 'مَيّاه'), 'karim_water');
  assert.equal(classify('صيانة', 'للمياه'), 'karim_water');
  assert.equal(classify('صيانة', ''), 'karim_review');
  assert.equal(classify('صيانة', 'لمبات الدرج'), 'karim_services');
  assert.equal(classify('مياه', 'خدمات'), 'karim_review');
  assert.equal(classify('أخرى', 'مياه', 'services'), 'karim_services');
  const first = await request(admin, '/admin/summary');
  for (const p of first.payers) if (p.account_code) code[p.account_code] = p;
  assert.equal(first.balance, 1034.5);
  assert.deepEqual([code.karim_services.received, code.karim_services.spent], [950, 0]);
  assert.deepEqual([code.karim_water.received, code.karim_water.spent], [200, 125.5]);
  assert.deepEqual([code.karim_review.received, code.karim_review.spent], [30, 20]);
  const options = (await request(admin, '/admin/payers')).payers;
  assert.equal(options.length, 5);
  assert.ok(!options.some((p) => p.account_code === 'karim_review'));
  const reviews = (await request(finance, '/admin/transactions?review=1')).list;
  assert.equal(reviews.length, 2);
  const expense = reviews.find((t) => t.type === 'expense');
  const path = '/admin/transactions/' + expense.id;
  const body = { expected_payer: expense.payer_id, payer_id: code.karim_services.id };
  await patch('editor', path + '/account', body, 403);
  await patch('editor', path, { ...expense, payer_id: body.payer_id }, 409);
  await patch(finance, path + '/account', body);
  await patch(admin, path + '/account', body, 409);
  const next = await request(admin, '/admin/summary');
  assert.equal(next.balance, first.balance);
  assert.equal(next.payers.find((p) => p.id === body.payer_id).spent, 20);
  assert.ok(next.audit.some((a) => a.details.includes('تصنيف الحركة')));
  assert.equal((await db.get('SELECT COUNT(*) n FROM transactions')).n, 6);
  const token = next.token;
  const shared = await request(null, '/public/' + token);
  assert.equal(shared.movements.length, 5);
  assert.ok(shared.movements.every((m) => !Object.hasOwn(m, 'note') && !Object.hasOwn(m, 'payer_id')));
  assert.doesNotMatch(JSON.stringify(shared), /مضخة|غير محدد|بحاجة لمراجعة/);
  assert.equal(shared.movements.find((m) => m.amount === 20).payer, 'أبو كريم الشرفا خدمات');
  assert.equal(shared.movements.find((m) => m.amount === 30).payer, 'غير مصنّف');
  assert.equal(shared.movements.find((m) => m.amount === 125.5).payer, 'أبو كريم الشرفا مياه');
  const { sharedPayer } = require('../src/payer-accounts');
  assert.equal(sharedPayer(null, 'أبو ادم الحلاق'), 'أبو آدم الحلاق');
  assert.equal(sharedPayer(null, 'أبو آدم الحلاق — ملاحظة سرية'), 'مسؤول آخر');
  assert.equal(sharedPayer(null, 'عائلة خاصة'), 'مسؤول آخر');
});

test('last review disappears without altering amounts, IDs, or cancelled history', async () => {
  const pending = await request(finance, '/admin/transactions?review=1');
  assert.equal(pending.hasReview, true);
  assert.equal(pending.list.length, 1);
  const [last] = pending.list;
  const before = await request(admin, '/admin/summary');
  await patch(admin, '/admin/transactions/' + last.id + '/account', {
    expected_payer: last.payer_id,
    payer_id: code.karim_water.id,
  });
  const after = await request(admin, '/admin/summary');
  for (const k of ['count', 'income', 'expense', 'balance']) assert.equal(after[k], before[k]);
  assert.equal(
    after.payers.some((p) => p.account_code === 'karim_review'),
    false
  );
  const all = await request(finance, '/admin/transactions');
  assert.equal(all.hasReview, false);
  assert.equal(all.list.length, 6);
  assert.equal(all.list.find((t) => t.id === last.id).payer_id, code.karim_water.id);
  assert.equal((await request(admin, '/admin/transactions?review=1')).list.length, 0);
  const shared = await request(null, '/public/' + after.token);
  assert.equal(shared.movements.find((m) => m.amount === 30).payer, 'أبو كريم الشرفا مياه');
});
test('one service price, explicit current-only, reversal, conflicts and carry at a new rate', async () => {
  const url = root + service;
  const a = await request(service, url + '/families', { name: 'الأسرة الأولى', opening_due: 25 }, 201);
  await request(service, url + '/families', { name: 'متوقف', active: false, opening_due: 10 }, 201);
  const p = await request(
    service,
    url + '/periods',
    { starts: '2026-03-01', ends: '2026-03-31', rate: 45 },
    201
  );
  const rate = root + 'period/' + p.id + '/rate';
  await patch(water, rate, { rate: 50, expected_rate: 45 }, 403);
  await patch(service, rate, { rate: 50, expected_rate: 45 });
  await patch(service, rate, { rate: 60, expected_rate: 45 }, 409);
  const initial = await period(service, p.id);
  assert.equal(initial.rows.find((r) => r.family_id !== a.id).amount, '0.00');
  const row = async () => (await period(service, p.id)).rows.find((r) => r.family_id === a.id);
  const urlPay = root + 'period/' + p.id + '/charge/' + (await row()).id + '/payment';
  const current = {
    allocation: 'current',
    amount: 50,
    request_id: randomUUID(),
    expected_remaining: '75.00',
    expected_previous: '25.00',
  };
  await request(service, urlPay, { ...current, amount: 49 }, 409);
  await request(service, urlPay, current);
  await request(service, urlPay, current);
  await request(service, urlPay, { ...current, request_id: randomUUID() }, 409);
  const paid = await row();
  assert.deepEqual([paid.paid, paid.previous_remaining, paid.current_remaining], ['50.00', '25.00', '0.00']);
  await patch(service, rate, { rate: 35, expected_rate: 50 }, 409);
  assert.equal((await row()).amount, '50.00');
  const statement = await request(service, url + '/families/' + a.id + '/statement');
  assert.equal(statement.payments[0].allocation, 'current');
  await request(finance, urlPay + '/' + statement.payments[0].id + '/reverse', { reason: 'تصحيح دفعة' });
  assert.equal((await row()).remaining, '75.00');
  await request(service, urlPay, { ...current, request_id: randomUUID() });
  await request(service, root + 'period/' + p.id + '/status', { status: 'closed' });
  await patch(admin, rate, { rate: 55, expected_rate: 50 }, 409);
  const second = await request(
    service,
    url + '/periods',
    { starts: '2026-04-01', ends: '2026-04-30', rate: 55 },
    201
  );
  const x = (await period(service, second.id)).rows.find((r) => r.family_id === a.id);
  assert.equal(x.previous_due, '25.00');
  const payment = root + 'period/' + second.id + '/charge/' + x.id + '/payment';
  await request(service, payment, { amount: 80, allocation: 'full', request_id: randomUUID() });
  assert.equal((await period(service, second.id)).rows.find((r) => r.family_id === a.id).remaining, '0.00');
});
test('water meter repricing, scoped exports, exact filter dates and all-department workbook', async () => {
  const ids = {};
  for (const d of ['water_internal', 'water_external']) {
    const url = root + d;
    await request(admin, url + '/families', { name: 'عداد ' + d, initial_reading: 125.625 }, 201);
    const p = await request(
      admin,
      url + '/periods',
      { starts: '2026-01-01', ends: '2026-01-08', unit: 'kg', rate: 3 },
      201
    );
    ids[d] = p.id;
    const [c] = (await period(admin, p.id)).rows;
    const charge = root + 'period/' + p.id + '/charge/' + c.id;
    await patch(admin, charge, { current_reading: 127.75, note: 'يدوي', expected_reading: null });
    await patch(admin, charge, { current_reading: 127.8, note: 'قديم', expected_reading: null }, 409);
    await patch(admin, root + 'period/' + p.id + '/rate', { rate: 4, expected_rate: 3, unit: 'm3' });
    const [updated] = (await period(admin, p.id)).rows;
    assert.equal(updated.amount, '8.50');
    assert.equal(updated.unit, 'm3');
  }
  ids.services = (await request(service, root + service + '/periods')).periods.at(-1).id;
  const query = root + 'reports/collection?';
  const all = new URLSearchParams(ids).toString();
  await request(service, query + all + '&format=json', undefined, 403);
  await request(water, query + 'water_internal=' + ids.water_external + '&format=xlsx', undefined, 403);
  await request('editor', query + all + '&format=xlsx', undefined, 403);
  const one = await request(water, query + 'water_internal=' + ids.water_internal + '&format=xlsx');
  assert.ok(readSheet(one).some((r) => r.values.includes('8.5') && r.values.includes('2.125')));
  const json = await request(finance, query + all + '&format=json');
  assert.equal(json.reports.length, 3);
  assert.match(json.reports[2].subtitle, /2026-03-01/);
  assert.ok(json.reports[2].rows.some((r) => r.includes('باقي دين سابق')));
  const zip = new Zip(await request(admin, query + all + '&format=xlsx'));
  assert.equal(zip.getEntries().filter((x) => x.entryName.startsWith('xl/worksheets/')).length, 3);
  const scope = '/admin/reports/transactions?from=2026-01-02&to=2026-01-02';
  await request(water, scope + '&format=json', undefined, 403);
  await request(admin, scope + '&payer=no&format=json', undefined, 400);
  const filtered = await request(finance, scope + '&payer=' + code.karim_water.id + '&format=json');
  assert.equal(filtered.reports[0].rows.length, 2);
  assert.equal(filtered.reports[0].totals.at(-1)[1], 74.5);
  const financial = readSheet(await request(admin, scope + '&format=xlsx'));
  assert.ok(financial.some((r) => r.values.includes('الصافي') && r.values.includes('54.5')));
});
