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
  await patch('editor', path, { ...expense, category:'خدمات', payer_id: body.payer_id }, 409);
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
const periodRemoval = (d, target = 'all') => root + d + '/period-removal/' + target;
const erasePeriods = (path, preview, status = 200) =>
  request(admin, path, {confirm:true, version:preview.version}, status, 'DELETE');

test('only admins may preview or clear a section, with explicit fresh confirmation even on empty weeks', async () => {
  const d = root + water;
  const week = await request(water, d + '/periods', {starts:'2026-12-21', rate:23}, 201);
  const path = periodRemoval(water, week.id);
  const first = await request(admin, path);
  assert.equal(first.trial, true);
  assert.equal(first.rows, 0);
  assert.equal((await request(water, d + '/periods')).trial, undefined);
  for (const [role,status] of [['guest',401], ['editor',403], [water,403], [finance,403]]) {
    await request(role, path, undefined, status);
    await request(role, periodRemoval(water), {confirm:true, version:first.version}, status, 'DELETE');
    await request(role, d + '/finish-trial', {confirm:true, department:water}, status);
  }
  await request(admin, periodRemoval(service, week.id), undefined, 404);
  await request(admin, periodRemoval('invalid'), undefined, 400);
  await request(admin, periodRemoval(water,'0'), undefined, 400);
  await request(admin, path, {version:first.version}, 400, 'DELETE');
  await request(admin, d + '/finish-trial', {confirm:true,department:service}, 400);
  await request(admin, d + '/finish-trial', {department:water}, 400);
  await request(water, root + 'period/' + week.id + '/status', {status:'closed'});
  await erasePeriods(path, first, 409);
  assert.equal((await request(admin, d + '/periods')).emptyPeriods[0].id, week.id);
  const fresh = await request(admin, path);
  await erasePeriods(periodRemoval(water), fresh, 409);
  await erasePeriods(path, fresh);
  assert.deepEqual((await request(admin,d + '/periods')).emptyPeriods, []);
  await erasePeriods(path, fresh, 404);
});

test('single and bulk trial cleanup protect history, shared names and cash, and bind payment changes', async () => {
  const w = root + water, s = root + service;
  const balance = (await request(admin, '/admin/summary')).balance;
  const f = await request(service, s + '/families', {name:'عائلة مشتركة للتنظيف'}, 201);
  const month = await request(service, s + '/periods', {starts:'2026-11-01', rate:40}, 201);
  await request(water, w + '/families', {family_id:f.id, initial_reading:1}, 201);
  const first = await request(water, w + '/periods', {starts:'2026-11-26', rate:10}, 201);
  const row = await lookup(water, f.id);
  const saved = await patch(water, chargePath(row), {current_reading:3, note:'تجربة'});
  assert.deepEqual(saved.row,await lookup(water,f.id));
  assert.equal(saved.row.remaining,'20.00');
  await request(water, chargePath(row) + '/payment', {amount:5, request_id:randomUUID()});
  await request(water, root + 'period/' + first.id + '/status', {status:'closed'});
  const extra = await request(water, w + '/families', {name:'لآخر أسبوع فقط'}, 201);
  const last = await request(water, w + '/periods', {starts:'2026-12-03', rate:10}, 201);
  const older = periodRemoval(water, first.id);
  const blocked = await request(admin, older);
  assert.match(blocked.blocked, /كشف أحدث/);
  await erasePeriods(older, blocked, 409);

  const newer = periodRemoval(water, last.id);
  const current = await lookup(water, extra.id);
  await patch(water, chargePath(current), {current_reading:4, note:''});
  await request(admin, chargePath(current) + '/adjustment', {amount:-2, reason:'تخفيض', request_id:randomUUID()});
  const pay = () => request(water, chargePath(current) + '/payment', {amount:7, request_id:randomUUID()});
  await pay();
  await request(water, chargePath(current) + '/unpaid', paymentState(await lookup(water,extra.id)));
  const stale = await request(admin, newer);
  await pay();
  await erasePeriods(newer, stale, 409);
  const next = await request(admin, newer);
  assert.deepEqual([next.rows,next.readings,next.paid,next.payments,next.reversals,next.adjustments],
    [2,1,'7.00',1,1,1]);
  assert.deepEqual([next.families,next.kept], [1,1]);
  await erasePeriods(newer, next);
  assert.equal(await db.get('SELECT id FROM building_families WHERE id=?',[extra.id]), undefined);
  assert.equal((await period(admin, first.id)).rows[0].paid, '5.00');
  assert.equal((await request(water,w + '/transfers')).collected, 5);

  const idle = await request(water,w + '/families',{name:'بلا كشف'},201);
  const all = periodRemoval(water);
  const preview = await request(admin, all);
  assert.deepEqual([preview.families,preview.shared,preview.count,preview.readings], [2,1,1,1]);
  await erasePeriods(all, preview);
  assert.equal(await db.get('SELECT id FROM building_families WHERE id=?',[idle.id]), undefined);
  assert.deepEqual((await request(admin,w + '/families')).families, []);
  assert.deepEqual((await request(admin,w + '/periods')).periods, []);
  assert.equal((await request(water,w + '/transfers')).collected, 0);
  assert.equal((await period(service,month.id)).rows[0].family_id, f.id);
  const m = periodRemoval(service,month.id);
  await erasePeriods(m, await request(admin,m));
  assert.equal(await db.get('SELECT id FROM building_families WHERE id=?',[f.id]), undefined);
  assert.equal((await request(admin,'/admin/summary')).balance, balance);
  assert.ok(await db.get("SELECT id FROM audit_log WHERE action='building_period' AND details LIKE 'حذف %'"));
});

test('one service price, explicit current-only, reversal, conflicts and carry at a new rate', async () => {
  const url = root + service;
  const a = await request(service, url + '/families', { name: 'الأسرة الأولى', opening_due: 25 }, 201);
  await request(service, url + '/families', { name: 'متوقف', active: false, opening_due: 10 }, 201);
  await request(service,url+'/periods',{starts:'2024-02-01',ends:'2024-02-28',past:true},400);
  await request(service,url+'/periods',{starts:'2024-02-02',past:true},400);
  await request(service,url+'/periods',{starts:'2099-01-01',past:true},400);
  const p = await request(service,url+'/periods',{starts:'2026-03-01',past:true,rate:45},201);
  assert.equal((await period(service,p.id)).period.ends,'2026-03-31');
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
    const week = {starts:'2026-01-01',past:true,unit:'kg',rate:3};
    await request(admin,url+'/periods',{...week,ends:'2026-01-07'},400);
    await request(admin,url+'/periods',{...week,ends:'2026-01-09'},400);
    await request(admin,url+'/periods',{...week,starts:'2099-01-01'},400);
    const p = await request(admin,url+'/periods',week,201);
    assert.equal((await period(admin,p.id)).period.ends,'2026-01-08');
    await request(admin,url+'/periods',week,409);
    ids[d] = p.id;
    const [c] = (await period(admin, p.id)).rows;
    const charge = root + 'period/' + p.id + '/charge/' + c.id;
    await patch(admin, charge, { ...(d === 'water_external' ? { previous_reading:125.625 } : {}), current_reading: 127.75, note: 'يدوي', expected_reading: null });
    await patch(admin, charge, { current_reading: 127.8, note: 'قديم', expected_reading: null }, 409);
    await patch(admin, root + 'period/' + p.id + '/rate', { rate: 4, expected_rate: 3, unit: 'm3' });
    const [updated] = (await period(admin, p.id)).rows;
    assert.equal(updated.amount, '9.00');
    assert.equal(updated.unit, 'm3');
  }
  ids.services = (await request(service, root + service + '/periods')).periods.at(-1).id;
  const query = root + 'reports/collection?';
  const all = new URLSearchParams(ids).toString();
  await request(service, query + all + '&format=json', undefined, 403);
  await request(water, query + 'water_internal=' + ids.water_external + '&format=xlsx', undefined, 403);
  await request('editor', query + all + '&format=xlsx', undefined, 403);
  const one = await request(water, query + 'water_internal=' + ids.water_internal + '&format=xlsx');
  assert.ok(readSheet(one).some((r) => r.values.includes('9') && r.values.includes('2.125')));
  const json = await request(finance, query + all + '&format=json');
  assert.equal(json.reports.length, 3);
  for (const report of json.reports.slice(0,2)) {
    assert.deepEqual(report.headers,['اسم العائلة','السابقة','الحالية','الاستهلاك','السعر','المبلغ']);
    assert.deepEqual(report.rows[0].slice(1),[125.625,127.75,2.125,4,9]);
    assert.ok(!JSON.stringify(report).includes('يدوي'));
    assert.equal(report.totals.length,2);
  }
  const book = readSheet(one);
  assert.deepEqual(book[4].values,json.reports[0].headers);
  assert.deepEqual(book[5].values,json.reports[0].rows[0].map(String));
  assert.ok(json.reports[2].headers.includes('ملاحظات'));
  assert.match(json.reports[2].subtitle, /2026-03-01/);
  assert.ok(json.reports[2].rows.some((r) => r.includes('باقي دين سابق')));
  const zip = new Zip(await request(admin, query + all + '&format=xlsx'));
  assert.equal(zip.getEntries().filter((x) => x.entryName.startsWith('xl/worksheets/')).length, 3);
  const xml = zip.readAsText('xl/worksheets/sheet1.xml');
  assert.match(xml,/rightToLeft="1"/);
  assert.match(xml,/ySplit="5"/);
  assert.match(xml,/orientation="landscape"/);
  assert.match(xml,/mergeCell ref="A1:F1"/);
  assert.match(zip.readAsText('xl/styles.xml'),/FFB59351/);
  const scope = '/admin/reports/transactions?from=2026-01-02&to=2026-01-02';
  await request(water, scope + '&format=json', undefined, 403);
  await request(admin, scope + '&payer=no&format=json', undefined, 400);
  const filtered = await request(finance, scope + '&payer=' + code.karim_water.id + '&format=json');
  assert.equal(filtered.reports[0].rows.length, 2);
  assert.equal(filtered.reports[0].totals.at(-1)[1], 74.5);
  const financial = readSheet(await request(admin, scope + '&format=xlsx'));
  assert.ok(financial.some((r) => r.values.includes('الصافي')));
  assert.ok(financial[3].values.includes('54.5'));
});

async function lookup(role, family) {
  const [{ id }] = (await request(role, root + role + '/periods')).periods;
  return (await period(role, id)).rows.find(row => row.family_id === family);
}
const chargePath = c => root + 'period/' + c.period_id + '/charge/' + c.id;
const paymentState = c => ({confirm:true, expected_paid:c.paid, last_payment_id:c.last_payment_id});

test('collector can unpay and repay without duplicate cash, losing prior debt or undoing a newer payment', async () => {
  const url = root + service + '/families';
  const { id } = await request(service, url, {name:'تجربة اختيار الدفع', opening_due:10}, 201);
  const row = () => lookup(service,id);
  const path = chargePath(await row());
  const before = (await request(service, root + service + '/transfers')).collected;
  const pay = (amount,allocation='oldest') => request(service,path+'/payment',{amount,allocation,request_id:randomUUID()});
  await pay(5);
  const partial = paymentState(await row());
  await pay(55,'current');
  const full = paymentState(await row());
  await request(service, path+'/unpaid', partial, 409);
  await request(service, path+'/unpaid', {...full,confirm:false}, 400);
  await request(water, path+'/unpaid', full, 403);
  await request(service, path+'/unpaid', full);
  const reset = await row();
  assert.deepEqual([reset.paid,reset.previous_remaining,reset.remaining,reset.last_payment_id],
    ['0.00','10.00','65.00',null]);
  assert.equal((await request(service, root + service + '/transfers')).collected, before);
  const history = await request(service,url+'/'+id+'/statement');
  assert.equal(history.payments.length,2);
  assert.ok(history.payments.every(x=>x.reversal));
  await pay(60);
  await request(service, path+'/unpaid', full, 409);
  assert.equal((await row()).paid,'60.00');
  const state = paymentState(await row());
  const concurrent = await Promise.all([1, 2].map(async () => {
    const response = await fetch(base + path + '/unpaid', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: sessions[service] },
      body: JSON.stringify(state),
    });
    await response.json();
    return response.status;
  }));
  assert.deepEqual(concurrent.sort(), [200, 409]);
  const next=await request(service,url+'/'+id+'/statement');
  assert.equal(next.paid,'0.00');
  assert.equal(next.payments.filter(x=>x.reversal).length,3);
  await pay(65,'full');
  assert.equal((await row()).remaining,'0.00');
  assert.equal((await request(service, root + service + '/transfers')).collected, before+65);
});

test('family editor saves both meter readings, note, name, reference and opening amount atomically', async () => {
  const url = root + water + '/families';
  const {id} = await request(water,url,{name:'عداد الاختبار',initial_reading:15},201);
  const first = await lookup(water,id);
  await patch(water,chargePath(first),{current_reading:17,note:'قديم'});
  const row = await lookup(water,id);
  const changes = {
    name:'تعديل العائلة', reference_code:'W-09', initial_reading:90, opening_due:3,
    current:{id:row.id,expected_reading:row.current_reading, expected_previous:row.previous_reading,
      expected_note:row.note, expected_rate:row.rate, current_reading:92.5, note:'تصحيح'}
  };
  await patch(service,url+'/'+id,changes,403);
  await patch(water,url+'/'+id,{...changes,current:{...changes.current,current_reading:89}},400);
  assert.equal((await lookup(water,id)).family_name,'عداد الاختبار');
  await patch(water,url+'/'+id,changes);
  const updated=await lookup(water,id);
  assert.deepEqual([updated.family_name,updated.reference_code,updated.previous_reading,updated.current_reading,
    updated.note,updated.amount,updated.remaining],['تعديل العائلة','W-09','90.000','92.500','تصحيح','10.00','13.00']);
  await patch(water,url+'/'+id,changes,409);
  await patch(water,url+'/'+id,{opening_due:10, expected:{name:'تجربة'}},409);
  await patch(water,url+'/'+id,{current:{...changes.current,id:updated.id+10000}},404);
});

test('deletion requires a fresh preview and confirmation, respects scope and leaves unrelated accounts intact', async () => {
  const url = root + service + '/families';
  const meters = root + water + '/families';
  const name='عائلة مشتركة تجريبية', reference_code='T-99';
  const {id}=await request(service,url,{name,reference_code},201);
  const path = url+'/'+id, body = version => ({name,reference_code,version,confirm:true});
  await request(water,meters,{family_id:id,initial_reading:9},201);
  await request(water,path+'/removal',undefined,403);
  await request(service,path+'/removal?scope=all',undefined,403);
  const preview=await request(service,path+'/removal');
  assert.equal(preview.sections.length,1);
  await request(service,path,{},400,'DELETE');
  await request(finance,path+'?scope=all',body(preview.version),403,'DELETE');
  const c=await lookup(service,id);
  await request(service,chargePath(c)+'/payment',{amount:10,request_id:randomUUID()});
  await request(service,path,body(preview.version),409,'DELETE');
  await request(service,chargePath(c)+'/unpaid',paymentState(await lookup(service,id)));
  await request(admin,chargePath(c)+'/adjustment',{amount:-3,reason:'تخفيض',request_id:randomUUID()});
  await request(service,chargePath(c)+'/payment',{amount:12,request_id:randomUUID()});
  const fresh=await request(service,path+'/removal');
  const before=await request(service,root+service+'/transfers');
  assert.match(fresh.blocked,/محمية/);
  await request(service,path,body(fresh.version),409,'DELETE');
  const both=await request(admin,path+'/removal?scope=all');
  assert.equal(both.sections.length,2);
  await request(admin,path+'?scope=all',body(both.version),409,'DELETE');
  const shared=meters+'/'+id;
  const across=await request(admin,shared+'/removal?scope=all');
  await request(admin,shared+'?scope=all',body(across.version),409,'DELETE');
  for (const target of [periodRemoval(service,c.period_id),periodRemoval(service)]) {
    const locked=await request(admin,target);
    assert.match(locked.blocked,/محمية/);
    await erasePeriods(target,locked,409);
  }
  assert.equal((await request(admin,root+service+'/periods')).paymentProtection,true);
  assert.equal((await request(service,root+service+'/periods')).paymentProtection,undefined);
  assert.equal((await request(service,root+service+'/transfers')).collected,before.collected);
  assert.equal((await lookup(service,id)).paid,'12.00');
  assert.equal((await lookup(water,id)).previous_reading,'9.000');
  const single=await request(water,shared+'/removal');
  await request(water,shared,body(single.version),200,'DELETE');
  assert.equal(await lookup(water,id),undefined);
  assert.equal((await lookup(service,id)).paid,'12.00');
  assert.equal((await db.get('SELECT COUNT(*) n FROM building_payments WHERE charge_id=?',[c.id])).n,2);
  assert.equal((await db.get('SELECT COUNT(*) n FROM building_adjustments WHERE charge_id=?',[c.id])).n,1);
  assert.ok(await db.get("SELECT id FROM audit_log WHERE action='building_family' AND details LIKE ?",['%'+name+'%']));
});

test('a handover prevents removing its cash by either action, including through the all-sections route', async () => {
  const url=root+water;
  const name='حماية التسليم';
  const {id}=await request(water,url+'/families',{name},201);
  const c=await lookup(water,id);
  await patch(water,chargePath(c),{current_reading:3,note:''});
  await request(water,chargePath(c)+'/payment',{amount:12,request_id:randomUUID()});
  const funds=await request(water,url+'/transfers');
  await request(water,url+'/transfers',{amount:funds.available, request_id:randomUUID()},410);
  await db.run("INSERT INTO building_transfers(department,amount,request_id,created_by) SELECT ?,?,?,id FROM users WHERE role=? LIMIT 1",
    [water,funds.available,randomUUID(),water]);
  await request(water,chargePath(c)+'/unpaid',paymentState(await lookup(water,id)),409);
  const path=url+'/families/'+id;
  const preview=await request(admin,path+'/removal?scope=all');
  assert.match(preview.blocked,/محجوز/);
  await request(admin,path+'?scope=all',{name,reference_code:'',version:preview.version,confirm:true},409,'DELETE');
  const removal = periodRemoval(water,c.period_id);
  const pending = await request(admin,removal);
  assert.match(pending.blocked,/محجوز/);
  await erasePeriods(removal,pending,409);
  assert.equal((await lookup(water,id)).paid,'12.00');
});

test('a later receipt cannot replace a reserved or accepted receipt, even for an administrator', async () => {
  const url = root + service;
  const collect = async name => {
    const { id } = await request(service, url + '/families', { name }, 201);
    const row = await lookup(service, id);
    await request(service, chargePath(row) + '/payment', { amount: 55, request_id: randomUUID() });
    return lookup(service, id);
  };
  const funds = () => request(service, url + '/transfers');
  const reserve = async amount => {
    const old = await db.run("INSERT INTO building_transfers(department,amount,request_id,created_by) SELECT ?,?,?,id FROM users WHERE role=? LIMIT 1",
      [service,amount,randomUUID(),service]);
    return old.insertId;
  };
  const first = await collect('دفعة محجوزة');
  const second = await collect('دفعة محجوزة جزئيًا');
  const transfer = await reserve((await funds()).available - 54.99);
  const later = await collect('دفعة لاحقة');
  const protect = async row => {
    const family = url + '/families/' + row.family_id;
    const preview = await request(admin, family + '/removal');
    assert.match(preview.blocked, /محجوز/);
    await request(admin, family, {
      confirm: true, version: preview.version, name: row.family_name, reference_code: row.reference_code,
    }, 409, 'DELETE');
    await request(service, chargePath(row) + '/unpaid', paymentState(row), 409);
    await request(admin, chargePath(row) + '/payment/' + row.last_payment_id + '/reverse',
      { reason: 'تصحيح الدفعة' }, 409);
  };
  assert.equal((await funds()).available, 109.99);
  await protect(first);
  await protect(second);
  await db.run('UPDATE building_departments SET payer_id=? WHERE code=?', [code.karim_services.id, service]);
  await db.run("UPDATE building_transfers SET status='accepted' WHERE id=?",[transfer]);
  await protect(first);
  await protect(second);
  const hold = await reserve(55);
  await protect(later);
  await db.run("UPDATE building_transfers SET status='rejected' WHERE id=?",[hold]);
  const path = url + '/families/' + later.family_id;
  const preview = await request(service, path + '/removal');
  assert.match(preview.blocked, /محمية/);
  await request(service, path, {
    confirm: true, version: preview.version, name: later.family_name, reference_code: later.reference_code,
  }, 409, 'DELETE');
  await request(service,chargePath(later)+'/unpaid',paymentState(later));
  assert.equal((await funds()).available, 54.99);
  assert.equal((await lookup(service, second.family_id)).paid, '55.00');
});

test('switching a later month to unpaid keeps the earlier month and its payment unchanged', async () => {
  const url = root + service;
  const { id } = await request(service, url + '/families', { name: 'دفعات شهرين' }, 201);
  const first = await lookup(service, id);
  await request(service, chargePath(first) + '/payment', { amount: 25, request_id: randomUUID() });
  await request(service, root + 'period/' + first.period_id + '/status', { status: 'closed' });
  const prior = (await period(service, first.period_id)).rows.find(row => row.family_id === id);
  await request(service, url + '/periods', {
    starts: '2026-05-01', ends: '2026-05-31', rate: 50,
  }, 201);
  const current = await lookup(service, id);
  assert.equal(current.previous_due, '30.00');
  const path = chargePath(current);
  for (const amount of [30, 50])
    await request(service, path + '/payment', { amount, request_id: randomUUID() });
  await request(service, path + '/unpaid', paymentState(await lookup(service, id)));
  const updated = await lookup(service, id);
  assert.deepEqual([updated.paid, updated.previous_remaining, updated.remaining], ['0.00', '30.00', '80.00']);
  const after = (await period(service, first.period_id)).rows.find(row => row.family_id === id);
  assert.deepEqual(after, prior);
  assert.equal(after.paid, '25.00');
  const preview = await request(service, url + '/families/' + id + '/removal');
  assert.match(preview.blocked, /مغلق/);
});

test('two fund categories, manual classification and separate council statements',async () => {
  const summary = role => request(role,'/admin/summary');
  const s = await summary(finance);
  const pub = '/public/'+s.token;
  const view = pub+'/council/';
  assert.deepEqual((await request(null,pub)).buckets,s.buckets);
  assert.deepEqual(s.buckets.other,{income:200,expense:125.5});
  assert.equal(s.buckets.services.net,930);
  assert.equal(s.buckets.water.net,30);
  const list = await request(finance,'/admin/transactions?uncategorized=1');
  assert.equal(list.uncategorized,2);
  const old = list.list.find(r => r.amount === 200);
  const fix = '/admin/transactions/'+old.id+'/category';
  const args = {category:'مياه',expected_payer:old.payer_id,expected_category:old.category};
  await patch('editor',fix,args,403);
  await patch(finance,fix,args);
  await patch(finance,fix,args,409);
  const saved = (await request(finance,'/admin/transactions')).list.find(r => r.id===old.id);
  assert.equal(saved.original_category, 'تعبئة مياه');
  assert.equal(saved.category, 'مياه');
  const next = await summary(finance);
  assert.equal(next.balance,s.balance);
  assert.equal(next.buckets.water.income,s.buckets.water.income+200);
  assert.equal(next.buckets.water.net,230);
  assert.equal(next.buckets.services.net,s.buckets.services.net);
  const payer = s.payers.find(p=>p.name==='أبو آدم الحلاق');
  const manual = {type:'income',date:'2026-05-11',payer_id:payer.id,note:'ملاحظة خاصة بالمالي',amount:19.8,
    category:'مياه',request_id:randomUUID()};
  await request(service,'/admin/transactions',manual,403);
  await request(finance,'/admin/transactions',{...manual,category:'كهرباء'},400);
  const tx = await request(finance,'/admin/transactions',manual,201);
  assert.equal((await request(finance,'/admin/transactions',manual)).id,tx.id);
  const results = await summary(admin);
  assert.equal(results.buckets.water.income,next.buckets.water.income+19.8);
  for (const k of ['water_external','finance'])
    assert.ok(results.auditGroups[k].some(r=>r.details.includes(manual.note)));
  assert.equal((await summary('editor')).auditGroups,undefined);
  const financeView = await request(null,view+'finance');
  assert.equal(financeView.movements.length,1);
  assert.equal(financeView.movements[0].payer,payer.name);
  assert.doesNotMatch(JSON.stringify(financeView),/ملاحظة خاصة|created_by|author_role/);
  const inside = await request(null,view+water);
  assert.ok(inside.rows.some(r=>r.reading==='92.500'));
  assert.ok(inside.families.length);
  assert.doesNotMatch(JSON.stringify(inside),/note|reference_code|تصحيح|payment_id|created_by|W-09/);
  const serviceView=await request(null,view+service);
  await request(null,view+water+'?period='+serviceView.period.id,undefined,404);
  await request(null,view+'admin',undefined,404);
  await request(null,view+service,{},404);
  await request(admin,'/admin/share/regenerate',{});
  await request(null,view+water,undefined,404);
  assert.equal((await summary(admin)).balance,results.balance);
});

test('news is public, moderated, separate from money and safe on retries and concurrent edits',async () => {
  const payload={title:'تحديث تجريبي',body:'تفاصيل الإعلان',kind:'notice',request_id:randomUUID()};
  const url='/admin/news', balance=(await request(admin,'/admin/summary')).balance;
  await request(null,url,payload,401);
  for (const role of ['editor',water,service]) await request(role,url,payload,403);
  await request(finance,url,{...payload,images:['PHN2Zy8+']},400);
  await request(admin,url,{...payload,title:'  '},400);
  const {id} = await request(finance,url,payload,201);
  assert.equal((await request(finance,url,payload,201)).id,id);
  assert.equal((await request(null,'/news?kind=notice')).items.length,1);
  assert.equal((await request(null,'/news?kind=news')).items.length,0);
  const post=url+'/'+id;
  await patch(admin,post,{...payload,title:'عنوان مُعدّل',revision:1});
  await patch(finance,post,{...payload,revision:1},409);
  await patch(admin,post,{...payload,revision:2,images:[999]},409);
  const list = await request(null,'/news?q='+encodeURIComponent('عنوان'));
  assert.equal(list.items[0].revision,2);
  assert.doesNotMatch(JSON.stringify(list),/request_id|created_by|updated_by|token|payload_hash/);
  await request(admin,post,{revision:1},409,'DELETE');
  await request(finance,post,{revision:2},200,'DELETE');
  assert.equal((await request(null,'/news')).items.length,0);
  assert.equal((await request(admin,'/admin/summary')).balance,balance);
});

test('net cards use active classified cash only, including negative values and cent-level corrections', async () => {
  const summary = () => request(finance,'/admin/summary');
  const before = await summary();
  const tx = {type:'expense',date:'2026-05-15',payer_id:code.karim_water.id,
    amount:Number((before.buckets.water.net+0.01).toFixed(2)),category:'مياه',request_id:randomUUID()};
  const {id} = await request(finance,'/admin/transactions',tx,201);
  const updated = await summary();
  assert.equal(updated.buckets.water.net,-0.01);
  assert.equal(updated.buckets.services.net,before.buckets.services.net);
  assert.deepEqual((await request(null,'/public/'+updated.token)).buckets,updated.buckets);
  await patch(finance,'/admin/transactions/'+id,{...tx,amount:before.buckets.water.net});
  assert.equal((await summary()).buckets.water.net,0);
  await request(finance,'/admin/transactions/'+id+'/cancel',{reason:'انتهاء الاختبار'});
  assert.deepEqual((await summary()).buckets,before.buckets);
});

test('only an admin can remove a disabled account after confirming its identity', async () => {
  const users = '/admin/users';
  const username = 'disabled_demo';
  const create = () => request(admin,users,{username,password,name:'حساب مؤقت',role:'editor'},201);
  const list = async () => (await request(admin,users)).users;
  await create();
  const {user} = await request(username,'/auth/login',{username,password});
  const path = users+'/'+user.id;
  const data = {confirm:true,username};
  const remove = (role,status) => request(role,path,data,status,'DELETE');
  await request(admin,users+'/'+(await list()).find(u=>u.username===admin).id,
    {confirm:true,username:admin},400,'DELETE');
  await remove(admin,409);
  await patch(admin,path,{active:false});
  await request(username,'/auth/me',undefined,401);
  await remove('editor',403);
  await remove(finance,403);
  await request(admin,path,{username},400,'DELETE');
  await request(admin,path,{...data,username:'another'},409,'DELETE');
  await patch(admin,path,{active:true});
  await remove(admin,409);
  await patch(admin,path,{active:false});
  await remove(admin,200);
  await remove(admin,404);
  await patch(admin,path,{active:true},404);
  await patch(admin,path,{password},404);
  assert.ok(!(await list()).some(u=>u.id===user.id));
  await request(null,'/auth/login',{username,password},401);
  await create();
  assert.notEqual((await list()).find(u=>u.username===username).id,user.id);
  await request(username,'/auth/me',undefined,401);
  const after = await request(admin,'/admin/summary');
  assert.ok(after.audit.some(a=>a.details.includes('حُذف حساب المستخدم')));
  assert.equal(await db.get('SELECT id FROM users WHERE id=?',[user.id]),undefined);
});

test('authors and named recipients retain their identity even when someone else recorded the transaction',async()=>{
  const users = '/admin/users';
  const author = 'former_editor';
  await request(admin,users,{username:author,password,name:'كاتب سابق',role:'editor'},201);
  await request(author,'/auth/login',{username:author,password});
  const {id} = await request(author,'/admin/transactions',{
    type:'income',category:'خدمات',amount:1.25,date:'2025-10-04',
    payer_id:code.karim_services.id,request_id:randomUUID()
  },201);
  await request(admin,users,{username:'recipient',password,name:'ابو كريم الشرفا',role:'finance'},201);
  await request(admin,users,{username:'recipient2',password,name:'أبو آدم الحلاق',role:'water_external'},201);
  const before = await request(admin,'/admin/summary');
  for (const username of [author,'recipient','recipient2',water]) {
    const user = async () => (await request(admin,users)).users.find(u=>u.username===username);
    const path = users+'/'+(await user()).id;
    await patch(admin,path,{active:false});
    assert.equal((await user()).can_delete,false);
    await request(admin,path,{username,confirm:true},409,'DELETE');
    assert.equal((await user()).active,0);
    await patch(admin,path,{active:true});
  }
  const after = await request(admin,'/admin/summary');
  assert.deepEqual(after.buckets,before.buckets);
  assert.ok(after.audit.some(a=>a.action==='add' && a.author==='كاتب سابق'));
  assert.equal((await request(admin,'/admin/transactions')).list.find(t=>t.id===id).created_by_name,'كاتب سابق');
});

test('recheck a disabled user when a named movement is posted after the delete prompt opened',async()=>{
  const users = '/admin/users', username='late_recipient', name='مسؤول تجريبي مستقل';
  await request(admin,users,{username,name,password,role:'editor'},201);
  const user = async () => (await request(admin,users)).users.find(u=>u.username===username);
  const path = users+'/'+(await user()).id;
  await patch(admin,path,{active:false});
  assert.equal((await user()).can_delete,true);
  const payer = await request(admin,'/admin/payers',{name,duty:'خدمات'},201);
  const tx = await request(finance,'/admin/transactions',{
    type:'expense',category:'خدمات',amount:5,date:'2025-01-02',payer_id:payer.id,request_id:randomUUID()
  },201);
  await request(admin,path,{username,confirm:true},409,'DELETE');
  await request(finance,'/admin/transactions/'+tx.id+'/cancel',{reason:'إلغاء تجريبي'});
  assert.equal((await user()).can_delete,false);
  await request(admin,path,{username,confirm:true},409,'DELETE');
  assert.equal((await user()).active,0);
});

test('external weeks accept independent reading pairs and reject stale changes to either endpoint', async () => {
  const d = 'water_external', url = root + d;
  const [p] = (await request(admin,url + '/periods')).periods;
  const [c] = (await period(admin,p.id)).rows;
  await request(admin,root + 'period/' + p.id + '/status',{status:'closed'});
  const next = await request(admin,url + '/periods',{starts:p.ends,rate:3},201);
  const current = async () => (await period(admin,next.id)).rows[0];
  const row = await current();
  assert.deepEqual([row.previous_reading,row.current_reading,row.previous_due],[null,null,'9.00']);
  const saved = await patch(admin,chargePath(row),{previous_reading:0,current_reading:2.5,note:'من الصفر'});
  assert.deepEqual(saved.row,await current());
  assert.notEqual(saved.row.fill_version,row.fill_version);
  assert.equal(saved.row.remaining,'17.00');
  await patch(admin,chargePath(row),{previous_reading:1,current_reading:2.5,expected_previous:null,note:''},409);
  await patch(admin,chargePath(c),{previous_reading:200,current_reading:204,note:'أسبوع قديم'});
  const updated = await current();
  assert.deepEqual([updated.previous_reading,updated.current_reading,updated.amount,updated.previous_due],
    ['0.000','2.500','8.00','16.00']);
});

test('going live is independent, irreversible, invalidates previews and protects even unpaid family rows', async () => {
  const d = 'water_external', url = root + d;
  const all = periodRemoval(d);
  await erasePeriods(all, await request(admin,all));
  const blank = await request(admin, url + '/periods', {starts:'2026-12-21',rate:15}, 201);
  await request(admin, root + 'period/' + blank.id + '/status', {status:'closed'});
  const f = await request(admin, url + '/families', {name:'قراءة فعلية'}, 201);
  const sheet = await request(admin, url + '/periods', {starts:'2026-11-26',rate:15}, 201);
  const path = periodRemoval(d, sheet.id);
  const trial = await request(admin, path);
  assert.equal(trial.blocked, '');
  const live = () => request(admin, url + '/periods');
  const start = {confirm:true,department:d};
  await request(admin, url + '/finish-trial', start);
  await request(admin, url + '/finish-trial', start, 409);
  assert.equal((await live()).trial,false);
  assert.equal((await request(admin,root + service + '/periods')).trial,true);
  assert.equal((await request(admin,root + water + '/periods')).trial,true);
  await erasePeriods(path,trial,409);
  for (const target of [path,all]) {
    const info = await request(admin,target);
    assert.match(info.blocked,/الفارغة/);
    await erasePeriods(target,info,409);
  }
  const family = url + '/families/' + f.id;
  const info = await request(admin,family + '/removal?scope=all');
  assert.match(info.blocked,/محمية/);
  await request(admin,family + '?scope=all',{confirm:true,name:'قراءة فعلية',reference_code:'',version:info.version},409,'DELETE');
  const empty = periodRemoval(d,blank.id);
  await erasePeriods(empty,await request(admin,empty));
  assert.equal((await live()).emptyPeriods.length,0);
  assert.equal((await period(admin,sheet.id)).rows[0].family_id,f.id);
  assert.equal((await live()).trial,false);
});

test('building debts are private, idempotent and independent of all collections and cash totals', async () => {
  // A prior account-lifecycle test revoked the water user's cookie. Test an authenticated collector.
  await request(water,'/auth/login',{username:water,password});
  const path = '/admin/debts';
  const input = {name:'محمد',reason:'صيانة مصعد خاصة',amount:500,date:'2026-01-01',request_id:randomUUID()};
  for (const [actor, code] of [['guest',401],[finance,403],[service,403],[water,403],['editor',403]]) {
    await request(actor,path,undefined,code);
    await request(actor,path,input,code);
    await request(actor,path+'/1/deductions',{},code);
  }
  const before = await request(admin,'/admin/summary');
  const families = await request(admin,root + service + '/families');
  const sheets = await request(admin,root + water + '/periods');
  for (const invalid of [{name:' '},{reason:''},{amount:-1},{amount:0},{amount:0.001},{date:'2026-02-29'}])
    await request(admin,path,{...input,...invalid},400);
  const {id} = await request(admin,path,input,201);
  assert.equal((await request(admin,path,input,201)).id,id);
  await request(admin,path,{...input,amount:501},409);
  const use = path+'/'+id+'/deductions';
  const first = {category:'services',reason:'خدمات كانون الثاني',amount:50,date:'2026-01-15',
    request_id:randomUUID(),expected_remaining:'500.00'};
  for (const invalid of [{date:'2025-12-31'},{amount:501},{amount:0},{category:'other'}])
    await request(admin,use,{...first,...invalid},400);
  const a = await request(admin,use,first,201);
  assert.equal((await request(admin,use,first,201)).id,a.id);
  await request(admin,use,{...first,category:'water'},409);
  const list = async () => (await request(admin,path)).debts;
  const [account] = await list();
  assert.equal(account.remaining,'450.00');
  assert.equal(account.deductions.length,1);
  assert.equal(account.deductions[0].deducted_on,'2026-01-15');
  await request(admin,use,{...first,request_id:randomUUID(),expected_remaining:'450.00'},409);
  assert.equal((await list())[0].remaining,'450.00');
  const next = {...first,amount:300,category:'water',reason:'مياه الأسبوع',expected_remaining:'450.00'};
  const saved = await Promise.all([1,2].map(async () => {
    const result = await fetch(base + use,{method:'POST',headers:{cookie:sessions[admin],'content-type':'application/json'},
      body:JSON.stringify({...next,request_id:randomUUID()})});
    return result.status;
  }));
  assert.deepEqual(saved.sort(),[201,409]);
  await request(admin,use,{...next,request_id:randomUUID(),expected_remaining:'150.00',amount:150},201);
  const [done] = await list();
  assert.deepEqual([done.amount,done.remaining,done.deductions.length],['500.00','0.00',3]);
  assert.equal(done.deductions[0].category,'water');
  assert.deepEqual(await request(admin,root + service + '/families'),families);
  assert.deepEqual(await request(admin,root + water + '/periods'),sheets);
  const after = await request(admin,'/admin/summary');
  for (const key of ['balance','income','expense','count','buckets','monthly','movements','payers'])
    assert.deepEqual(after[key],before[key]);
  assert.ok(!JSON.stringify(await request(finance,'/admin/summary')).includes(input.reason));
  assert.ok(!JSON.stringify(await request('guest','/public/'+before.token)).includes(input.reason));
});

test('only admin can undo one exact deduction or remove a confirmed debt and its history', async () => {
  const path = '/admin/debts';
  const input = {name:'اسم مشترك',reason:'طلب تجريبي',amount:300,date:'2026-01-01',request_id:randomUUID()};
  const before = await request(admin,'/admin/summary');
  const families = await request(admin,root+service+'/families');
  const sheets = await request(admin,root+water+'/periods');
  const list = async () => (await request(admin,path)).debts;
  const {id} = await request(admin,path,input,201);
  const other = await request(admin,path,{...input,request_id:randomUUID()},201);
  const get = async key => (await list()).find(d=>d.id===key);
  const parent = path+'/'+id;
  const history = parent+'/deductions';
  const item = {amount:50,category:'services',reason:'شهر واحد',date:'2026-01-02',
    request_id:randomUUID(),expected_remaining:'300.00'};
  const first = await request(admin,history,item,201);
  const entry = history+'/'+first.id;
  const confirmation = record => ({confirm:true,version:record.version});
  const remove = (url,body,status=200) => request(admin,url,body,status,'DELETE');
  const one = await get(id);
  assert.equal(one.remaining,'250.00');
  const intact = await get(other.id);
  for (const [role,status] of [['guest',401],[finance,403],[service,403],[water,403],['editor',403]]) {
    await request(role,parent,confirmation(one),status,'DELETE');
    await request(role,entry,confirmation(one),status,'DELETE');
  }
  for (const body of [{},{confirm:true},{confirm:'true',version:one.version},{version:one.version}]) {
    await remove(parent,body,400);
    await remove(entry,body,400);
  }
  await remove(path+'/0',confirmation(one),400);
  await remove(history+'/invalid',confirmation(one),400);
  await remove(path+'/'+other.id+'/deductions/'+first.id,confirmation(intact),404);
  assert.deepEqual(await get(id),one);
  await remove(entry,confirmation(one));
  const undone = await get(id);
  assert.equal(undone.remaining,'300.00');
  assert.deepEqual(undone.deductions,[]);
  await remove(entry,confirmation(one),404);
  await request(admin,history,item,409); // a delayed retry cannot recreate the deleted deduction

  const repeat = await request(admin,history,{...item,request_id:randomUUID()},201);
  const replaced = await get(id);
  assert.equal(replaced.remaining,one.remaining);
  assert.notEqual(replaced.version,one.version);
  await remove(parent,confirmation(one),409);
  await request(admin,history,{...item,request_id:randomUUID(),amount:250,category:'water',
    expected_remaining:'250.00'},201);
  const paid = await get(id);
  assert.equal(paid.remaining,'0.00');
  await remove(history+'/'+repeat.id,confirmation(replaced),409);
  await remove(history+'/'+repeat.id,confirmation(paid));
  const reopened = await get(id);
  assert.equal(reopened.remaining,'50.00');
  assert.deepEqual(reopened.deductions.map(x=>x.category),['water']);
  await request(admin,history,{...item,request_id:randomUUID(),expected_remaining:'50.00'},201);
  const settled = await get(id);
  assert.equal(settled.deductions.length,2);
  await remove(parent,confirmation(settled));
  await remove(parent,confirmation(settled),404);
  await request(admin,path,input,409);
  assert.equal(await get(id),undefined);
  assert.deepEqual(await get(other.id),intact);
  const snapshot = await db.snapshot();
  assert.ok(!snapshot.data.building_debts.some(d=>d.id===id));
  assert.ok(!snapshot.data.building_debt_deductions.some(x=>x.debt_id===id));
  await remove(path+'/'+other.id,confirmation(intact));
  assert.equal(await get(other.id),undefined);
  assert.deepEqual(await request(admin,root+service+'/families'),families);
  assert.deepEqual(await request(admin,root+water+'/periods'),sheets);
  const after = await request(admin,'/admin/summary');
  for (const key of ['balance','income','expense','count','buckets','monthly','movements','payers','audit','auditGroups'])
    assert.deepEqual(after[key],before[key]);
  for (const data of [after,await request(finance,'/admin/summary'),await request('guest','/public/'+before.token)]) {
    for (const privateValue of [input.reason,input.request_id,item.request_id])
      assert.ok(!JSON.stringify(data).includes(privateValue));
  }
});

test('competing deletes and a new deduction cannot erase unconfirmed history or double credit a debt', async () => {
  const path = '/admin/debts';
  const reviewer = 'debt_reviewer';
  await request(admin,'/admin/users',{role:'admin',name:'مراجعة',username:reviewer,password},201);
  await request(reviewer,'/auth/login',{username:reviewer,password});
  const {id} = await request(admin,path,{name:'تجربة مستقلة',reason:'صيانة',amount:70.75,
    date:'2026-02-01',request_id:randomUUID()},201);
  const get = async () => (await request(admin,path)).debts.find(d=>d.id===id);
  const parent = path+'/'+id, history = parent+'/deductions';
  const item = {amount:20.25,category:'water',date:'2026-02-02',expected_remaining:'70.75',request_id:randomUUID()};
  const {id:child} = await request(admin,history,item,201);
  const send = async (role,url,method,body) => {
    const response = await fetch(base+url,{method,headers:{cookie:sessions[role],'content-type':'application/json'},
      body:JSON.stringify(body)});
    await response.json();
    return response.status;
  };
  const ack = {confirm:true,version:(await get()).version};
  const results = await Promise.all([admin,reviewer].map(role=>send(role,history+'/'+child,'DELETE',ack)));
  assert.deepEqual(results.sort(),[200,404]);
  const empty = await get();
  assert.equal(empty.remaining,'70.75');
  const [deleted,added] = await Promise.all([
    send(admin,parent,'DELETE',{confirm:true,version:empty.version}),
    send(reviewer,history,'POST',{...item,request_id:randomUUID()})
  ]);
  if (deleted===200) {
    assert.equal(added,404);
    assert.equal(await get(),undefined);
  } else {
    assert.deepEqual([deleted,added],[409,201]);
    assert.equal((await get()).remaining,'50.50');
  }
});

test('confirm a similar debt deduction explicitly, bind to latest matching ID and honor retries', async () => {
  const path='/admin/debts';
  const {id}=await request(admin,path,{name:'رصيد اختباري',reason:'صيانة',amount:300,date:'2026-02-01',request_id:randomUUID()},201);
  const url=path+'/'+id+'/deductions';
  const input={category:'services',amount:50,date:'2026-02-01',expected_remaining:'300.00',request_id:randomUUID()};
  const first=await request(admin,url,input,201);
  const similar={...input,request_id:randomUUID(),expected_remaining:'250.00',reason:'خصم إضافي'};
  await request(admin,url,similar,409);
  const approved={...similar,confirm_similar_id:first.id};
  const second=await request(admin,url,approved,201);
  assert.equal((await request(admin,url,approved,201)).id,second.id);
  await request(admin,url,{...approved,expected_remaining:'200.00',request_id:randomUUID()},409);
  assert.equal((await request(admin,path)).debts.find(x=>x.id===id).remaining,'200.00');
});

test('debt increases enforce roles, validation, idempotency, similar confirmation, concurrency, undo and privacy', async () => {
  const path = '/admin/debts';
  const ext = 'water_external_debt_check';
  await request(admin,'/admin/users',{role:'water_external',name:'خارجي',username:ext,password},201);
  await request(ext,'/auth/login',{username:ext,password});
  const before = await request(admin,'/admin/summary');
  const beforeFinance = await request(finance,'/admin/summary');
  const beforeEditor = await request('editor','/admin/summary');
  const families = await request(admin,root+service+'/families');
  const sheets = await request(admin,root+water+'/periods');

  const origin = {name:'أبو طارق',reason:'إصلاح خزان رئيسي',amount:500,date:'2026-03-01',request_id:randomUUID()};
  const {id} = await request(admin,path,origin,201);
  const other = await request(admin,path,{...origin,name:'حساب آخر',request_id:randomUUID()},201);
  const incUrl = path+'/'+id+'/increases';
  const dedUrl = path+'/'+id+'/deductions';
  const get = async (targetId=id) => (await request(admin,path)).debts.find(d=>d.id===targetId);

  const first = {amount:150.5,date:'2026-03-05',reason:'قطع غيار إضافية',request_id:randomUUID(),expected_remaining:'500.00'};
  // Permissions for every non-admin role on POST increase and DELETE increase
  for (const [role,code] of [['guest',401],[finance,403],['editor',403],[service,403],[water,403],[ext,403]]) {
    await request(role,incUrl,first,code);
    await request(role,incUrl+'/1',{confirm:true,version:(await get()).version},code,'DELETE');
  }
  // Invalid inputs
  for (const invalid of [
    {reason:''},{reason:'   '},{reason:'أ'.repeat(301)},{reason:123},
    {amount:0},{amount:-10},{amount:0.001},{amount:1e7+1},
    {date:'2026-02-28'},{date:'2026-02-29'},{request_id:'not-a-uuid'},
  ]) await request(admin,incUrl,{...first,...invalid},400);
  await request(admin,path+'/0/increases',first,400);
  await request(admin,path+'/999999/increases',first,404);
  // Stale expected_remaining
  await request(admin,incUrl,{...first,expected_remaining:'499.00'},409);
  await request(admin,incUrl,{...first,expected_remaining:undefined},409);
  // Exceeding maximum total allowed by validation.js (1e7)
  const huge = await request(admin,path,{name:'سقف',reason:'اختبار سقف',amount:9999999.5,date:'2026-03-01',request_id:randomUUID()},201);
  await request(admin,path+'/'+huge.id+'/increases',{
    amount:0.51,date:'2026-03-02',reason:'تجاوز الحد',request_id:randomUUID(),expected_remaining:'9999999.50'
  },400);
  await request(admin,path+'/'+huge.id+'/increases',{
    amount:0.5,date:'2026-03-02',reason:'عند الحد تمامًا',request_id:randomUUID(),expected_remaining:'9999999.50'
  },201);
  assert.equal((await get(huge.id)).amount,'10000000.00');
  await request(admin,path+'/'+huge.id,{confirm:true,version:(await get(huge.id)).version},200,'DELETE');

  // Create increase, verify GET /debts fields and idempotent retry + 409 on diff
  const preIncreaseVersion = (await get()).version;
  const inc1 = await request(admin,incUrl,first,201);
  assert.equal((await request(admin,incUrl,first,201)).id,inc1.id);
  await request(admin,incUrl,{...first,amount:151},409);
  await request(admin,incUrl,{...first,reason:'سبب مختلف'},409);
  await request(admin,path+'/'+other.id+'/increases',{...first,expected_remaining:'500.00'},409);

  const afterInc1 = await get();
  assert.equal(afterInc1.original_amount,'500.00');
  assert.equal(afterInc1.amount,'650.50');
  assert.equal(afterInc1.remaining,'650.50');
  assert.equal(afterInc1.increases.length,1);
  assert.equal(afterInc1.increases[0].id,inc1.id);
  assert.equal(afterInc1.increases[0].amount,'150.50');
  assert.equal(afterInc1.increases[0].date,'2026-03-05');
  assert.equal(afterInc1.increases[0].reason,'قطع غيار إضافية');
  assert.equal(afterInc1.increases[0].author,'مدير');
  assert.notEqual(afterInc1.version,preIncreaseVersion);

  // Pending delete confirmation with pre-increase version becomes stale (409)
  await request(admin,path+'/'+id,{confirm:true,version:preIncreaseVersion},409,'DELETE');

  // Delayed retry of original POST /debts after an increase returns same id; altered amount gets 409
  assert.equal((await request(admin,path,origin,201)).id,id);
  await request(admin,path,{...origin,amount:650.5},409);

  // Similar increase (same amount & date) requires confirm_similar_id bound to latest matching id
  const similar = {amount:150.5,date:'2026-03-05',reason:'دفعة ثانية نفس اليوم',request_id:randomUUID(),expected_remaining:'650.50'};
  await request(admin,incUrl,similar,409);
  const confirmedSimilar = {...similar,confirm_similar_id:inc1.id};
  const inc2 = await request(admin,incUrl,confirmedSimilar,201);
  assert.equal((await request(admin,incUrl,confirmedSimilar,201)).id,inc2.id);
  assert.equal((await get()).amount,'801.00');
  assert.equal((await get()).original_amount,'500.00');

  // Concurrent increase and deduction with same expected_remaining: exactly one 201 and one 409
  const send = async (url,body) => {
    const res = await fetch(base+url,{method:'POST',headers:{cookie:sessions[admin],'content-type':'application/json'},body:JSON.stringify(body)});
    await res.json();
    return res.status;
  };
  const [incStatus,dedStatus] = await Promise.all([
    send(incUrl,{amount:99,date:'2026-03-06',reason:'زيادة متزامنة',request_id:randomUUID(),expected_remaining:'801.00'}),
    send(dedUrl,{category:'water',amount:100,date:'2026-03-06',reason:'خصم متزامن',request_id:randomUUID(),expected_remaining:'801.00'}),
  ]);
  assert.deepEqual([incStatus,dedStatus].sort(),[201,409]);
  const postRace = await get();
  if (incStatus===201) {
    assert.deepEqual([postRace.original_amount,postRace.amount,postRace.remaining],['500.00','900.00','900.00']);
  } else {
    assert.deepEqual([postRace.original_amount,postRace.amount,postRace.remaining],['500.00','801.00','701.00']);
  }

  // Settle the debt completely, then increase the settled debt (reopens it)
  await request(admin,dedUrl,{
    category:'services',amount:Number(postRace.remaining),date:'2026-03-10',
    reason:'تسديد كامل',request_id:randomUUID(),expected_remaining:postRace.remaining
  },201);
  const settled = await get();
  assert.equal(settled.remaining,'0.00');

  // Undoing an increase when remaining would become negative must be refused (409)
  await request(admin,incUrl+'/'+inc1.id,{confirm:true,version:settled.version},409,'DELETE');
  assert.equal((await get()).remaining,'0.00');

  // Increase on a settled debt succeeds with expected_remaining='0.00'
  const reopenReq = {amount:75,date:'2026-03-11',reason:'شراء مستلزمات بعد التسديد',request_id:randomUUID(),expected_remaining:'0.00'};
  const incReopen = await request(admin,incUrl,reopenReq,201);
  const reopened = await get();
  assert.equal(reopened.remaining,'75.00');
  assert.equal(reopened.original_amount,'500.00');

  // Undo the reopen increase: check invalid body, wrong debt, stale version, success, and retired request_id
  for (const body of [{},{confirm:true},{version:reopened.version}])
    await request(admin,incUrl+'/'+incReopen.id,body,400,'DELETE');
  await request(admin,path+'/'+other.id+'/increases/'+incReopen.id,{confirm:true,version:(await get(other.id)).version},404,'DELETE');
  await request(admin,incUrl+'/'+incReopen.id,{confirm:true,version:settled.version},409,'DELETE');
  await request(admin,incUrl+'/'+incReopen.id,{confirm:true,version:reopened.version},200,'DELETE');
  assert.equal((await get()).remaining,'0.00');
  await request(admin,incUrl+'/'+incReopen.id,{confirm:true,version:(await get()).version},404,'DELETE');
  await request(admin,incUrl,reopenReq,409); // delayed retry cannot recreate undone increase

  // Retry original POST /debts still works after increases & undo
  assert.equal((await request(admin,path,origin,201)).id,id);

  // Delete whole debt after increases, verify clean removal and delayed retries blocked
  const finalBeforeDelete = await get();
  await request(admin,path+'/'+id,{confirm:true,version:finalBeforeDelete.version},200,'DELETE');
  assert.equal(await get(),undefined);
  await request(admin,path,origin,409);
  await request(admin,incUrl,{...first,request_id:randomUUID(),expected_remaining:'0.00'},404);
  const snapshot = await db.snapshot();
  assert.ok(!snapshot.data.audit_log.some(r => r.action==='debt_increased' && JSON.parse(r.details).debt_id===id));

  // Cleanup other debt
  await request(admin,path+'/'+other.id,{confirm:true,version:(await get(other.id)).version},200,'DELETE');

  // Cash totals, collections, dashboards, activity feeds, finance/editor/public views remain untouched & private
  assert.deepEqual(await request(admin,root+service+'/families'),families);
  assert.deepEqual(await request(admin,root+water+'/periods'),sheets);
  const after = await request(admin,'/admin/summary');
  const afterFinance = await request(finance,'/admin/summary');
  const afterEditor = await request('editor','/admin/summary');
  const afterPublic = await request('guest','/public/'+before.token);
  for (const key of ['balance','income','expense','count','buckets','monthly','movements','payers'])
    assert.deepEqual(after[key],before[key]);
  assert.deepEqual(after.auditGroups,before.auditGroups);
  assert.deepEqual(afterFinance.auditGroups,beforeFinance.auditGroups);
  assert.deepEqual(afterEditor.audit,beforeEditor.audit);
  for (const data of [after,afterFinance,afterEditor,afterPublic]) {
    const serialized = JSON.stringify(data);
    for (const secret of ['debt_increased','increase_deleted',first.reason,similar.reason,reopenReq.reason,first.request_id,reopenReq.request_id])
      assert.ok(!serialized.includes(secret),'leaked '+secret);
  }
});

test('debt writes do not lock audit_log against unrelated inserts and stay fresh under REPEATABLE READ', async () => {
  const path = '/admin/debts';
  const origin = {name:'قفل سجل',reason:'اختبار عدم حجب التدقيق',amount:200,date:'2026-04-01',request_id:randomUUID()};
  const {id} = await request(admin,path,origin,201);
  const {DB_HOST:host,DB_PORT:port,DB_USER:user,DB_PASSWORD:pwd,DB_NAME:database} = isolated.env;
  const connect = () => mysql.createConnection({host,port:Number(port),user,password:pwd,database,allowPublicKeyRetrieval:true});
  const c1 = await connect();
  const c2 = await connect();
  try {
    await c1.query('SET SESSION innodb_lock_wait_timeout = 2');
    await c2.query('SET SESSION innodb_lock_wait_timeout = 2');
    const [[fin]] = await c1.execute('SELECT id FROM users WHERE username=?',[finance]);
    const [[adm]] = await c1.execute('SELECT id FROM users WHERE username=?',[admin]);

    // 1. Hold an uncommitted unrelated audit_log insert (by another user so users.id FK doesn't collide);
    // real HTTP debt writes must not block on audit_log.
    await c1.beginTransaction();
    await c1.execute("INSERT INTO audit_log(user_id,action,details) VALUES (?,'add','unrelated open audit row')",[fin.id]);
    const timed = async (url, method, body) => {
      const res = await fetch(base + url, {
        method, signal: AbortSignal.timeout(3000),
        headers: {cookie: sessions[admin], 'content-type': 'application/json'},
        body: JSON.stringify(body),
      });
      return {status: res.status, data: await res.json()};
    };
    const inc = await timed(path+'/'+id+'/increases', 'POST', {
      amount: 40, date: '2026-04-02', reason: 'زيادة دون قفل سجل التدقيق',
      request_id: randomUUID(), expected_remaining: '200.00',
    });
    assert.equal(inc.status, 201);
    const replayRes = await timed(path, 'POST', origin);
    assert.equal(replayRes.status, 201);
    assert.equal(replayRes.data.id, id);
    const current = (await request(admin,path)).debts.find(d => d.id === id);
    const undo = await timed(path+'/'+id+'/increases/'+inc.data.id, 'DELETE', {confirm: true, version: current.version});
    assert.equal(undo.status, 200);
    await c1.rollback();

    // 2. Under REPEATABLE READ, locking the parent debt + reading audit_log without FOR UPDATE
    // neither blocks an unrelated audit_log insert nor leaves a waiting writer with a stale snapshot.
    await c1.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
    await c1.beginTransaction();
    await c1.execute("SELECT id FROM users WHERE id=? AND role='admin' FOR UPDATE",[adm.id]);
    const [[locked]] = await c1.execute('SELECT amount,paid_on FROM building_debts WHERE id=? FOR UPDATE',[id]);
    assert.equal(locked.amount,'200.00');
    await c1.execute("SELECT id,user_id,details FROM audit_log WHERE action='debt_increased' ORDER BY id DESC");

    // Unrelated audit_log insert runs immediately while c1 holds the debt lock and open transaction.
    await c2.beginTransaction();
    await c2.execute("INSERT INTO audit_log(user_id,action,details) VALUES (?,'add','unrelated concurrent audit')",[fin.id]);
    await c2.rollback();

    // A competing writer under REPEATABLE READ waits on building_debts FOR UPDATE (no earlier non-locking read),
    // then must see both c1's updated amount and its committed debt_increased row.
    await c2.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
    await c2.beginTransaction();
    const waiter = c2.execute('SELECT amount,paid_on FROM building_debts WHERE id=? FOR UPDATE',[id]);
    const commitKey = randomUUID();
    const details = JSON.stringify({debt_id:id,request_id:commitKey,amount:'50.00',date:'2026-04-03',reason:'تحديث متزامن'});
    await c1.execute('UPDATE building_debts SET amount=? WHERE id=?',['250.00',id]);
    await c1.execute("INSERT INTO audit_log(user_id,action,details) VALUES (?,'debt_increased',?)",[adm.id,details]);
    await c1.commit();

    const [[afterWait]] = await waiter;
    assert.equal(afterWait.amount,'250.00');
    const [seen] = await c2.execute("SELECT details FROM audit_log WHERE action='debt_increased' ORDER BY id DESC");
    assert.ok(seen.some(r => JSON.parse(r.details).request_id === commitKey));
    await c2.rollback();

    // Clean up test debt
    const latest = (await request(admin,path)).debts.find(d => d.id === id);
    await request(admin,path+'/'+id,{confirm:true,version:latest.version},200,'DELETE');
  } finally {
    await c1.rollback().catch(() => {});
    await c2.rollback().catch(() => {});
    await Promise.all([c1.end(), c2.end()]);
  }
});
