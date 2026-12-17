import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomUUID, randomBytes } from 'node:crypto';
import { once } from 'node:events';
const require = createRequire(import.meta.url);
const { createTestDatabase } = require('./mysql-test-env.cjs');
const { mime, readSheet } = require('../src/xlsx');
const { restore, checksum } = require('../src/restore');
const schema = require('../src/schema');
const mysql = require('mysql2/promise');
const roles = ['admin', 'editor', 'finance', 'water_internal', 'water_external', 'services'];
const [admin, editor, finance, inside, outside, services] = roles;
const root = '/api/building',
  cookies = {};
const password = randomBytes(20).toString('hex');
let isolated, server, base, db;

function connect({ env }) {
  return mysql.createConnection({
    host: env.DB_HOST,
    port: Number(env.DB_PORT),
    user: env.DB_USER,
    password: env.DB_PASSWORD,
    database: env.DB_NAME,
    timezone: 'Z',
    dateStrings: ['DATE'],
    allowPublicKeyRetrieval: true,
  });
}
async function request(role, path, body, method = body === undefined ? 'GET' : 'POST', extra = {}) {
  const headers = { ...extra };
  if (cookies[role]) headers.cookie = cookies[role];
  if (body !== undefined) headers['content-type'] = Buffer.isBuffer(body) ? mime : 'application/json';
  const response = await fetch(base + (path.startsWith('/api/') ? path : root + path), {
    method,
    headers,
    body: Buffer.isBuffer(body) ? body : JSON.stringify(body),
  });
  const data = response.headers.get('content-type')?.includes(mime)
    ? Buffer.from(await response.arrayBuffer())
    : await response.json();
  return {
    status: response.status,
    data,
    cookie: response.headers.get('set-cookie')?.split(';')[0],
    headers: response.headers,
  };
}
async function ok(role, path, body, method) {
  const { status, data } = await request(role, path, body, method);
  assert.ok([200, 201].includes(status), role + ' ' + path + ' ' + status + ' ' + (data.error || ''));
  return data;
}
async function reject(code, ...args) {
  const r = await request(...args);
  assert.equal(r.status, code, args[0] + ' ' + args[1] + ' ' + JSON.stringify(r.data).slice(0, 150));
}
const period = (role, id) => ok(role, '/period/' + id);
const rowPath = (c) => '/period/' + c.period_id + '/charge/' + c.id;
const pay = (role, c, amount, request_id = randomUUID()) =>
  ok(role, rowPath(c) + '/payment', { amount, request_id });
const close = (role, id, status = 'closed') => ok(role, '/period/' + id + '/status', { status });
const postPeriod = (d, starts, ends, rate) => ok(d, '/' + d + '/periods', { starts, ends, rate });
const update = (role, c, current_reading, note = 'ملاحظة خاصة') =>
  ok(role, rowPath(c), { current_reading, note }, 'PATCH');

before(async () => {
  isolated = await createTestDatabase();
  Object.assign(process.env, isolated.env, {
    JWT_SECRET: randomBytes(32).toString('hex'),
    ADMIN_USERNAME: 'test_admin',
    ADMIN_NAME: 'مدير الاختبار',
    ADMIN_PASSWORD: password,
    COOKIE_SECURE: 'true',
    APP_ORIGINS: 'http://localhost:3000',
  });
  // A populated V1 database must survive startup, including non-default IDs.
  const seed = await connect(isolated);
  try {
    await schema.core(seed);
    await seed.query("INSERT INTO payers(id,name,duty) VALUES(42,'مسؤول سابق','إدارة')");
    await seed.query(
      "INSERT INTO transactions(id,type,amount,date,payer_id,category,note) VALUES(91,'income',950,'2025-11-01',42,'تحصيل','قيد قديم')"
    );
    await seed.query("INSERT INTO settings(`key`,value) VALUES('opening_balance','-15.25')");
  } finally {
    await seed.end();
  }
  const app = require('../src/server');
  db = require('../src/db');
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = 'http://127.0.0.1:' + server.address().port;
  for (const role of roles) {
    const username = 'test_' + role;
    if (role !== admin) await ok(admin, '/api/admin/users', { username, name: 'مستخدم ' + role, password, role });
    const login = await request(null, '/api/auth/login', { username, password, remember:role === 'water_internal' });
    assert.equal(login.status, 200);
    assert.equal(login.data.user.role, role);
    assert.match(login.headers.get('set-cookie'), /HttpOnly; Secure; SameSite=Lax/i);
    cookies[role] = login.cookie;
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

test('upgrade preserves existing ledger and mappings, health checks the MySQL schema', async () => {
  const health = await ok(null, '/api/health');
  assert.equal(health.database, 'mysql');
  assert.ok(health.schemaReady);
  assert.equal((await ok(admin, '/api/admin/summary')).balance, 934.75);
  const rows = await db.all('SELECT * FROM building_departments');
  assert.equal(rows.length, 3);
  assert.ok(rows.every((r) => r.payer_id));
  assert.equal((await db.get('SELECT note FROM transactions WHERE id=91')).note, 'قيد قديم');
  const version = await db.get('SELECT VERSION() AS v');
  console.log('MySQL', version.v, 'migration preserved transaction 91 and opening balance');
});

test('role boundaries, origins, account access and export authorization', async () => {
  await reject(401, null, '/departments');
  await reject(403, editor, '/departments');
  await reject(403, finance, '/api/admin/users');
  await reject(403, finance, '/api/admin/backup');
  for (const role of [services, inside, outside]) {
    assert.deepEqual((await ok(role, '/departments')).departments, [role]);
    for (const other of [services, inside, outside].filter((x) => x !== role)) {
      for (const path of ['families', 'periods', 'transfers', 'excel/families'])
        await reject(403, role, '/' + other + '/' + path);
      await reject(403, role, '/' + other + '/families', { name: 'غير مسموح' });
    }
    for (const path of [
      '/finance',
      '/api/admin/summary',
      '/api/admin/transactions',
      '/api/admin/settings',
      '/api/admin/backup',
    ])
      await reject(403, role, path);
    await reject(404, role, '/' + role + '/import/families', Buffer.from('invalid'));
  }
  for (const role of [admin, finance]) assert.equal((await ok(role, '/departments')).departments.length, 3);
  await reject(403, admin, '/services/families', { name: 'مرفوض' }, 'POST', {
    origin: 'https://untrusted.invalid',
  });
  await reject(403, finance, '/services/payer', { payer_id: 42 }, 'PATCH');
  await reject(400, admin, '/services/families', { name: 'عائلة', initial_reading: 3 });
  await reject(400, admin, '/services/families', { name: 'عائلة', opening_due: -1 });
});

test('closed sheets without families do not set the earliest week or month', async () => {
  for (const d of [inside, outside, services]) {
    const url = '/' + d + '/periods';
    const servicesMonth = d === services;
    const later = servicesMonth
      ? {starts:'2026-12-01', ends:'2026-12-31', rate:50}
      : {starts:'2026-12-21', ends:'2026-12-28', rate:23};
    const earlier = servicesMonth
      ? {starts:'2026-11-01', ends:'2026-11-30', rate:50}
      : {starts:'2026-11-26', ends:'2026-12-03', rate:23};
    const empty = await ok(d, url, later);
    await reject(409,d,url,earlier); // Empty but still open.
    await close(d,empty.id);
    const saved = await period(d,empty.id);
    assert.deepEqual(saved.rows,[]);
    const backdated = await ok(d,url,earlier);
    const list = await ok(d,url);
    assert.deepEqual(list.periods.map(p=>p.id),[backdated.id]);
    assert.deepEqual(list.emptyPeriods.map(p=>p.id),[empty.id]);
    assert.deepEqual(await period(d,empty.id),saved);
    await reject(409,admin,'/period/'+empty.id+'/status',{status:'open'});
    await close(d,backdated.id);
    await reject(409,d,url,earlier);
    await reject(409,d,url,{...earlier,reuse_empty_id:empty.id});
    const reuse = {...earlier,reuse_empty_id:backdated.id};
    const attempts = await Promise.all([request(d,url,reuse),request(d,url,reuse)]);
    assert.deepEqual(attempts.map(r=>r.status).sort(),[201,409]);
    assert.equal(attempts.find(r=>r.status===201).data.id,backdated.id);
    await close(d,backdated.id);
    assert.equal((await ok(d,url)).emptyPeriods.length,2);
  }
});

test('shared internal directory, exemptions and arrears across three monthly prices', async () => {
  const f = await ok(services, '/services/families', {
    name: 'اسم محمي',
    reference_code: '001',
    opening_due: 12.25,
  });
  const match = (await ok(inside, '/water_internal/families')).directory.find((x) => x.id === f.id);
  assert.equal(match.reference_code, '001');
  assert.equal((await ok(outside, '/water_external/families')).directory.length, 0);
  await reject(404, outside, '/water_external/families', { family_id: f.id });
  const water = await ok(inside, '/water_internal/families', { family_id: f.id, initial_reading: 10.125 });
  assert.equal(water.id, f.id);
  await reject(409, services, '/services/families', { name: 'اسم محمي', reference_code: '001' });
  await reject(403, services, '/services/families/' + f.id, { name: 'تجربة', reference_code: '' }, 'PATCH');
  const suspended = await ok(services, '/services/families', { name: 'مستثنى', active: false });
  const jan = await postPeriod(services, '2026-01-01', '2026-01-31');
  const [c] = (await period(services, jan.id)).rows;
  assert.equal(c.amount, '50.00');
  assert.equal(c.remaining, '63.00');
  await reject(403, inside, '/period/' + jan.id);
  await reject(409, services, '/services/periods', { starts: '2026-02-01', ends: '2026-02-28', rate: 60 });
  await reject(400, services, '/period/' + jan.id + '/charge/' + c.id + '/payment', {
    amount: 63.01,
    request_id: randomUUID(),
  });
  const k = randomUUID();
  await Promise.all([pay(services, c, 30.25, k), pay(services, c, 30.25, k)]);
  await reject(409, services, rowPath(c) + '/payment', { amount: 20, request_id: k });
  await update(services, c, null);
  const after = (await period(services, jan.id)).rows[0];
  assert.equal(after.payment_status, 'partial');
  assert.equal(after.paid, '31.00');
  assert.equal(after.remaining, '32.00');
  await close(services, jan.id);
  for (const role of [services, finance]) {
    await reject(403, role, '/period/' + jan.id + '/status', { status: 'open' });
    await reject(403, role, rowPath(c), { note: '' }, 'PATCH');
    await reject(403, role, rowPath(c) + '/payment', { amount: 1, request_id: randomUUID() });
  }
  await close(admin, jan.id, 'open');
  await close(finance, jan.id);
  await reject(409, services, '/services/periods', { starts: '2026-01-01', ends: '2026-01-31' });
  const feb = await postPeriod(services, '2026-02-01', '2026-02-28', 60);
  await reject(409, admin, '/period/' + jan.id + '/status', { status: 'open' });
  const [b] = (await period(finance, feb.id)).rows;
  assert.equal(b.previous_due, '32.00');
  assert.equal(b.total_due, '92.00');
  const adjustment = { amount: -2, reason: 'دعم عائلة', request_id: randomUUID() };
  await reject(403, services, rowPath(b) + '/adjustment', adjustment);
  await ok(finance, rowPath(b) + '/adjustment', adjustment);
  await ok(finance, rowPath(b) + '/adjustment', adjustment);
  await pay(services, b, 90);
  await reject(409, admin, rowPath(c) + '/adjustment', { ...adjustment, request_id: randomUUID() });
  assert.equal((await period(services, feb.id)).rows[0].payment_status, 'paid');
  assert.equal((await period(services, jan.id)).period.rate, '50.00');
  await close(services, feb.id);
  await ok(services, '/services/families/' + suspended.id, { active: true }, 'PATCH');
  const mar = await postPeriod(services, '2026-03-01', '2026-03-31', 65);
  const entries = (await period(services, mar.id)).rows;
  assert.equal(entries.length, 2);
  assert.ok(entries.every((r) => r.previous_due === '0.00'));
  await ok(services, '/services/families', { name: 'اشتراك لاحق' });
  assert.equal((await period(services, mar.id)).rows.length, 3);
  const url = '/services/families/' + f.id + '/statement';
  const stmt = await ok(services, url);
  assert.equal(stmt.paid, '121.00');
  assert.equal(stmt.remaining, '65.00');
  assert.equal(stmt.adjustments.length, 1);
  await reject(404, outside, '/water_external/families/' + f.id + '/statement');
  const file = await ok(finance, '/services/excel/statement?family=' + f.id);
  assert.ok(readSheet(file).some((r) => r.values.includes('دعم عائلة')));
});

test('water carry, exact billing and historical admin correction with forward validation', async () => {
  const a = await postPeriod(inside, '2026-01-01', '2026-01-08', 3);
  const [c] = (await period(inside, a.id)).rows;
  assert.equal(c.previous_reading, '10.125');
  await reject(409, inside, '/period/' + a.id + '/status', { status: 'closed' });
  await reject(400, inside, rowPath(c), { current_reading: 10, note: '' }, 'PATCH');
  await update(inside, c, 12.25);
  assert.equal((await period(inside, a.id)).rows[0].amount, '7.00');
  await pay(inside, c, 2);
  await close(inside, a.id);
  const preserved = await period(inside,a.id);
  await reject(409,inside,'/water_internal/periods',{starts:'2025-12-01',rate:23});
  await reject(409,inside,'/water_internal/periods',{starts:'2026-01-01',rate:23,reuse_empty_id:a.id});
  assert.deepEqual(await period(inside,a.id),preserved);
  await close(admin,a.id,'open');
  await close(admin,a.id);
  const b = await postPeriod(inside, '2026-01-08', '2026-01-15', 4);
  const [next] = (await period(inside, b.id)).rows;
  assert.equal(next.previous_reading, '12.250');
  assert.equal(next.previous_due, '5.00');
  await update(inside, next, 14.25);
  await update(admin, c, 12.125);
  const revised = (await period(inside, b.id)).rows[0];
  assert.equal(revised.previous_reading, '12.125');
  assert.equal(revised.consumption, '2.125');
  assert.equal(revised.amount, '9.00');
  assert.equal(revised.previous_due, '4.00');
  await reject(409, admin, rowPath(c), { current_reading: 15, note: '' }, 'PATCH');
  await pay(inside, next, 13);
  await reject(409, admin, rowPath(c), { current_reading: 13, note: '' }, 'PATCH');
  assert.equal((await period(inside, b.id)).rows[0].remaining, '0.00');
  await close(inside, b.id);
  const p = await postPeriod(inside, '2026-01-15', '2026-01-22', 5);
  const [carried] = (await period(inside, p.id)).rows;
  assert.equal(carried.previous_reading, '14.250');
  assert.equal(carried.previous_due, '0.00');
});

test('manual external families, no upload routes, and scoped Excel reports', async () => {
  const sheet = '/water_external/excel/';
  for (const role of [admin, finance, outside]) {
    for (const kind of ['families','readings'])
      await reject(404, role, '/water_external/import/'+kind, Buffer.from('invalid'));
    await reject(404, role, sheet+'template');
  }
  await ok(outside, '/water_external/families', { name:'عائلة خارجية',reference_code:'0002',initial_reading:22.375,opening_due:4.25 });
  await ok(outside, '/water_external/families', { name:'أرشيف',reference_code:'0021',initial_reading:12,active:false });
  const subs = (await ok(outside, '/water_external/families')).families;
  assert.equal(subs.length, 2);
  assert.ok(subs.every(f => f.location === 'external'));
  const p = await postPeriod(outside,'2026-02-01','2026-02-08',2);
  const [c] = (await period(outside,p.id)).rows;
  assert.equal(c.previous_due,'5.00');
  assert.equal(c.previous_reading,null);
  await reject(400,outside,rowPath(c),{current_reading:25.5,note:''},'PATCH');
  await reject(400,outside,rowPath(c),{previous_reading:26,current_reading:25.5,note:''},'PATCH');
  await ok(outside,rowPath(c),{previous_reading:22.375,current_reading:25.5,note:'ملاحظة عداد'},'PATCH');
  const result = (await period(outside,p.id)).rows[0];
  assert.equal(result.remaining,'12.00');
  assert.equal(result.note,'ملاحظة عداد');
  const report = readSheet(await ok(finance, sheet + 'period?period=' + p.id));
  assert.deepEqual(report[4].values, ['اسم العائلة','السابقة','الحالية','الاستهلاك','السعر','المبلغ']);
  assert.deepEqual(report[5].values, ['عائلة خارجية','22.375','25.5','3.125','2','7']);
  await reject(403, inside, '/water_internal/excel/period?period=' + p.id);
  for (const kind of ['families', 'balances', 'transfers'])
    assert.ok(readSheet(await ok(outside, sheet + kind)).length > 0);
  assert.equal((await db.get('SELECT COUNT(*) n FROM building_imports')).n, 0);
});

test('two simultaneous payments cannot overpay, reversal preserves history and debt-only inactive periods', async () => {
  const p = (await ok(outside, '/water_external/periods')).periods[0];
  const [c] = (await period(outside, p.id)).rows;
  const path = rowPath(c) + '/payment';
  const results = await Promise.all(
    [1, 2].map(() => request(outside, path, { amount: 8, request_id: randomUUID() }))
  );
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 400]);
  const url = '/water_external/families/' + c.family_id;
  const stmt = await ok(outside, url + '/statement');
  const reverse = path + '/' + stmt.payments[0].id + '/reverse';
  await reject(403, outside, reverse, { reason: 'عكس خاطئ' });
  await ok(finance, reverse, { reason: 'دفعة بالخطأ' });
  await ok(finance, reverse, { reason: 'دفعة بالخطأ' });
  assert.equal((await ok(finance, url + '/statement')).payments[0].reversal, 'دفعة بالخطأ');
  assert.equal((await ok(outside, '/water_external/transfers')).available, 0);
  await ok(outside, url, { active: false }, 'PATCH');
  await close(outside, p.id);
  const n = await postPeriod(outside, '2026-02-08', '2026-02-15', 7);
  const [debt] = (await period(outside, n.id)).rows;
  assert.equal(debt.amount, '0.00');
  assert.equal(debt.previous_due, '12.00');
  await pay(outside, debt, 12);
  await close(outside, n.id);
  const future = await postPeriod(outside, '2026-02-15', '2026-02-22', 8);
  assert.equal((await period(outside, future.id)).rows.length, 0);
});

test('collections stay off the cash balance and old accepted receipts remain immutable', async () => {
  const before = await ok(finance, '/api/admin/summary');
  assert.equal(before.balance,934.75);
  assert.equal(before.count,1);
  const expected = { services:120.25, water_internal:15, water_external:12 };
  for (const d of [services,inside,outside]) {
    const url = '/' + d + '/transfers', amount = expected[d];
    assert.equal((await ok(d,url)).collected, amount);
    await reject(410,d,url,{amount,request_id:randomUUID()});
    await reject(410,admin,url,{amount,request_id:randomUUID()});
    await reject(410,finance,'/transfer/1/decision',{status:'accepted',date:'2026-12-02'});
    await reject(403,d,'/transfer/1/decision',{status:'accepted',date:'2026-12-02'});
    assert.equal((await ok(finance,'/api/admin/summary')).count,1);
    assert.equal((await ok(d,url)).transfers.length,0);
  }
  // Simulate pre-upgrade receipts directly in the isolated fixture.
  for (const d of [services,inside,outside]) {
    const {payer_id} = await db.get('SELECT payer_id FROM building_departments WHERE code=?',[d]);
    const {id} = await db.get("SELECT id FROM users WHERE role='finance' LIMIT 1");
    const amount=expected[d];
    const tx = await db.run("INSERT INTO transactions(type,amount,date,payer_id,category,created_by) VALUES('income',?,'2026-12-02',?,?,?)",
      [amount,payer_id,d===services?'خدمات':'مياه',id]);
    await db.run("INSERT INTO building_transfers(department,amount,status,request_id,transaction_id,created_by,accepted_by) VALUES(?,?,'accepted',?,?,?,?)",
      [d,amount,randomUUID(),tx.insertId,id,id]);
    const transaction = await db.get('SELECT * FROM transactions WHERE id=?',[tx.insertId]);
    await reject(409,finance,'/api/admin/transactions/'+transaction.id+'/cancel',{reason:'إلغاء غير مسموح'});
    await reject(409,editor,'/api/admin/transactions/'+transaction.id,{...transaction,amount:1},'PATCH');
    assert.equal((await ok(d,'/'+d+'/transfers')).accepted,amount);
    const path = '/' + d + '/period-removal/all';
    const preview = await ok(admin,path);
    assert.match(preview.blocked,/محجوز|مسلّم/);
    await reject(409,admin,path,{confirm:true,version:preview.version},'DELETE');
  }
  const sections = (await ok(finance, '/finance')).sections;
  assert.equal(sections.length, 3);
  assert.ok(sections.every((d) => d.available === 0 && d.pending === 0));
  const ledger = await ok(admin, '/api/admin/summary');
  assert.equal(ledger.balance, 1082);
  assert.equal(ledger.count, 4);
  const c = (await period(services, (await ok(services, '/services/periods')).periods.at(-1).id)).rows[0];
  const p = (await ok(admin, '/services/families/' + c.family_id + '/statement')).payments.find(
    (p) => p.charge_id === c.id
  );
  await reject(409, admin, rowPath(c) + '/payment/' + p.id + '/reverse', { reason: 'تم التسليم' });
  console.log('Reconciled 934.75 + 120.25 + 15 + 12 =', ledger.balance);
});

test('public summaries contain allowlisted financial entries only and old share links expire', async () => {
  await ok(
    admin,
    '/api/admin/settings',
    { building: 'عمارة الفاروق', officer: 'مسؤول خاص', opening: -15.25 },
    'PUT'
  );
  const token = (await ok(admin, '/api/admin/summary')).token;
  const data = await ok(null, '/api/public/' + token);
  assert.equal(data.balance, 1082);
  assert.equal(data.officer, '');
  assert.deepEqual(data.payers, []);
  assert.deepEqual(data.recent, []);
  assert.equal(data.movements.length, data.count);
  for (const row of data.movements)
    assert.deepEqual(Object.keys(row).sort(),['amount','category','date','payer','source','type']);
  assert.ok(data.movements.some(t => t.category === 'غير مصنّف' && t.amount === 950));
  assert.doesNotMatch(JSON.stringify(data.movements),/تحصيل|اسم محمي|تسليم .*#|بحاجة لمراجعة/);
  assert.deepEqual(data.audit, []);
  assert.doesNotMatch(
    JSON.stringify(data),
    /اسم محمي|مسؤول خاص|قيد قديم|ملاحظة|previous_due|opening_due|password_hash|token/
  );
  await ok(admin, '/api/admin/share/regenerate', {});
  await reject(404, null, '/api/public/' + token);
});

test('opening corrections, access control, payer changes and financial Excel', async () => {
  const entries = (await ok(inside, '/water_internal/families')).families;
  const family = entries.find((f) => f.reference_code === '001');
  const url = '/water_internal/families/' + family.id;
  await reject(403, finance, url, { opening_due: 1 }, 'PATCH');
  await reject(403, inside, url, { initial_reading: 1 }, 'PATCH');
  await reject(409, admin, url, { initial_reading: 11 }, 'PATCH');
  await reject(400, admin, url, { initial_reading: 99 }, 'PATCH');
  await ok(admin, url, { initial_reading: 10, opening_due: 0.5 }, 'PATCH');
  const statement = await ok(admin, url + '/statement');
  assert.equal(statement.rows[0].previous_reading, '10.000');
  assert.equal(statement.rows[0].amount, '7.00');
  assert.equal(statement.remaining, '2.00');
  await ok(admin, url, { initial_reading: 10.125, opening_due: 0 }, 'PATCH');
  await ok(finance, url, { name: 'الاسم الجديد', reference_code: 'U-901' }, 'PATCH');
  const edited = await ok(admin, url + '/statement');
  assert.equal(edited.remaining, '0.00');
  assert.equal(edited.rows[0].family_name, 'اسم محمي');
  assert.equal(edited.rows.at(-1).family_name, 'الاسم الجديد');
  const payer = (await ok(admin, '/finance')).sections.find((s) => s.department === inside).payer;
  await ok(admin, '/water_internal/payer', { payer_id: 42 }, 'PATCH');
  assert.equal((await ok(finance, '/finance')).sections.find((s) => s.department === inside).payer.id, 42);
  const prior = await db.get(
    'SELECT t.payer_id FROM transactions t JOIN building_transfers b ON b.transaction_id=t.id WHERE b.department=?',
    [inside]
  );
  assert.equal(prior.payer_id, payer.id);
  await reject(403, editor, '/api/admin/transactions.xlsx');
  const sheet = readSheet(await ok(finance, '/api/admin/transactions.xlsx'));
  assert.equal(sheet.length, 5);
  assert.equal(sheet.filter((r) => r.values[10]).length, 4);
  await reject(400, finance, '/api/admin/transactions?before_id=invalid');
  const history = (await ok(finance, '/api/admin/transactions?before_date=2026-12-01&before_id=100')).list;
  assert.deepEqual(
    history.map((x) => x.id),
    [91]
  );
});

test('role changes invalidate sessions and protect administration', async () => {
  const users = (await ok(admin, '/api/admin/users')).users;
  const target = users.find((u) => u.role === editor);
  await ok(admin, '/api/admin/users/' + target.id, { role: services }, 'PATCH');
  await reject(401, editor, '/api/auth/me');
  await reject(
    400,
    admin,
    '/api/admin/users/' + users.find((u) => u.role === admin).id,
    { active: false },
    'PATCH'
  );
  await ok(admin, '/api/admin/users/' + target.id, { active: false }, 'PATCH');
  await reject(401, null, '/api/auth/login', { username: target.username, password });
});

test('restore all V2 rows and relationships to independent MySQL and compare every field', async () => {
  const snapshot = await ok(admin, '/api/admin/backup');
  assert.equal(snapshot.sha256, checksum(snapshot.data));
  const destination = await createTestDatabase();
  const conn = await connect(destination);
  try {
    const bad = structuredClone(snapshot);
    bad.data.transactions[0].amount = '1.00';
    await assert.rejects(restore(conn, bad), /damaged/);
    assert.equal((await conn.query('SHOW TABLES'))[0].length, 0);
    const result = await restore(conn, snapshot);
    assert.equal(result.tables, schema.tables.length);
    for (const table of schema.tables) {
      const [rows] = await conn.query('SELECT * FROM ' + table);
      const normalize = (items) => items.map((r) => JSON.stringify(r)).sort();
      assert.deepEqual(normalize(rows), normalize(snapshot.data[table]), table);
    }
    const [[totals]] = await conn.query(
      "SELECT COUNT(*) n,SUM(t.amount) paid FROM building_transfers b JOIN transactions t ON b.transaction_id=t.id WHERE b.status='accepted'"
    );
    assert.equal(totals.n, 3);
    assert.equal(totals.paid, '147.25');
    await assert.rejects(restore(conn, snapshot), /empty/);
    console.log(
      'Verified all fields in',
      result.tables,
      'tables and',
      result.rows,
      'rows on a separate MySQL database'
    );
  } finally {
    await conn.end();
    await destination.cleanup();
  }
});

test('transaction history cursor preserves tied dates and financial export includes all rows', async () => {
  const before = await db.get('SELECT COUNT(*) AS n FROM transactions');
  const records = Array.from({ length: 505 }, (_, i) => [1, '2026-12-05', 42, 'خدمات', 'صف ' + i]);
  await db.run(
    'INSERT INTO transactions(type,amount,date,payer_id,category,note) VALUES ' +
      records.map(() => "('income',?,?,?,?,?)").join(','),
    records.flat()
  );
  const first = await ok(finance, '/api/admin/transactions');
  assert.equal(first.list.length, 500);
  assert.ok(first.hasMore);
  const last = first.list.at(-1);
  const second = await ok(finance, '/api/admin/transactions?before_date=' + last.date + '&before_id=' + last.id);
  const ids = new Set([...first.list, ...second.list].map((x) => x.id));
  assert.equal(ids.size, before.n + 505);
  assert.equal(second.hasMore, false);
  const excel = await ok(finance, '/api/admin/transactions.xlsx');
  const zip = new (require('adm-zip'))(excel);
  assert.equal((zip.readAsText('xl/worksheets/sheet1.xml').match(/<row r=/g) || []).length, ids.size + 1);
  console.log('Paged and exported', ids.size, 'transactions including tied dates');
});
