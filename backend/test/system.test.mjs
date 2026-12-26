import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { execFile, spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, readdir, readFile, writeFile, unlink, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { createTestDatabase } = require('./mysql-test-env.cjs');
const { readSheet } = require('../src/xlsx');
const run = promisify(execFile);
const random = () => randomBytes(24).toString('hex');
async function port() {
  const s = createServer().listen(0, '127.0.0.1');
  await once(s, 'listening');
  const value = s.address().port;
  s.close();
  await once(s, 'close');
  return String(value);
}
async function boot(env) {
  const child = spawn(process.execPath, ['src/server.js'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  child.stderr.on('data', (x) => {
    output += x;
  });
  await new Promise((resolve, reject) => {
    const t = setTimeout(() => {
      child.kill();
      reject(Error('startup timeout'));
    }, 20000);
    child.stdout.on('data', (x) => {
      if (String(x).includes('API listening')) {
        clearTimeout(t);
        resolve();
      }
    });
    child.once('exit', () => {
      clearTimeout(t);
      reject(Error(output));
    });
    child.once('error', reject);
  });
  return async () => {
    const exit = once(child, 'exit');
    child.kill('SIGTERM');
    await exit;
  };
}

test(
  'system: real restart, CLI snapshot, restore into a clean schema and refuse overwrite',
  { timeout: 90000 },
  async () => {
    const source = await createTestDatabase();
    const target = await createTestDatabase();
    const dir = await mkdtemp(join(tmpdir(), 'alfarouq-qa-'));
    let stop, file;
    try {
      const env = {
        ...process.env,
        ...source.env,
        PORT: await port(),
        HOST: '127.0.0.1',
        JWT_SECRET: random(),
        ADMIN_USERNAME: 'qa_system',
        ADMIN_NAME: 'مدير اختبار',
        ADMIN_PASSWORD: random(),
        COOKIE_SECURE: 'false',
        BACKUP_DIR: dir,
      };
      const origin = 'http://127.0.0.1:' + env.PORT;
      let cookie;
      async function req(path, body, method) {
        const response = await fetch(origin + '/api/' + path, {
          method: method || (body ? 'POST' : 'GET'),
          headers: { ...(cookie ? { cookie } : {}), 'Content-Type': 'application/json' },
          body: body ? JSON.stringify(body) : undefined,
        });
        assert.ok(response.ok, path + ' returned ' + response.status);
        if (response.headers.has('set-cookie')) cookie = response.headers.get('set-cookie').split(';')[0];
        if (path.endsWith('.xlsx')) return readSheet(Buffer.from(await response.arrayBuffer()));
        return response.json();
      }
      const login = () => req('auth/login', { username: env.ADMIN_USERNAME, password: env.ADMIN_PASSWORD, remember:true });
      stop = await boot(env);
      await login();
      const f = await req('building/services/families', { name: 'عائلة الاستعادة', opening_due: 20.6 });
      const p = await req('building/services/periods', { starts: '2026-12-01', ends: '2026-12-31' });
      const [c] = (await req('building/period/' + p.id)).rows;
      const body = { request_id: randomUUID(), amount: 60.5 };
      const path = 'building/period/' + p.id + '/charge/' + c.id + '/payment';
      await req(path, body);
      assert.equal((await req('admin/summary')).balance,0);
      const payer = (await req('admin/payers')).payers.find(p => p.name === 'أبو مصعب صبح');
      const manual = {type:'income',category:'خدمات',amount:45.5,date:'2026-12-10',payer_id:payer.id,
        note:'استلام منفصل من المسؤول',request_id:randomUUID()};
      await req('admin/transactions',manual);
      const post = await req('admin/news',{title:'اختبار الحفظ',body:'خبر بعد الاستعادة',kind:'news',request_id:randomUUID()});
      const debtReq = {name:'محمد',reason:'صيانة',date:'2026-12-01',amount:500,request_id:randomUUID()};
      const debt = await req('admin/debts',debtReq);
      await req('admin/debts/'+debt.id+'/deductions',{
        category:'services',date:'2026-12-02',amount:50,expected_remaining:'500.00',request_id:randomUUID()
      });
      const incReq = {date:'2026-12-03',amount:125.5,reason:'صيانة إضافية للمضخة',expected_remaining:'450.00',request_id:randomUUID()};
      const inc = await req('admin/debts/'+debt.id+'/increases',incReq);
      await req('building/services/finish-trial',{confirm:true,department:'services'});
      await req('building/water_external/families',{name:'تعبئات الاستعادة'});
      const outside = await req('building/water_external/periods',{starts:'2026-12-03',rate:10});
      const week = 'building/period/'+outside.id;
      const [blank] = (await req(week)).rows;
      await req(week+'/charge/'+blank.id,{
        previous_reading:1,current_reading:1.62,expected_fills:blank.fill_version,
        extra_readings:[{previous_reading:15,current_reading:15.31},{previous_reading:0,current_reading:0.01}],
        note:''
      },'PATCH');
      const verify = async (checkNews=true) => {
        const [external] = (await req(week)).rows;
        assert.equal(external.amount,checkNews ? '10.00' : '7.00');
        assert.equal(external.fills.length,checkNews ? 3 : 1);
        assert.equal(external.consumption,checkNews ? '0.940' : '0.620');
        assert.equal((await req('building/services/periods')).trial,false);
        assert.equal((await req('building/water_internal/periods')).trial,true);
        await req(path, body); // client retry after a service restart
        const s = await req('building/services/families/' + f.id + '/statement');
        assert.equal(s.remaining, '10.00');
        assert.equal(s.paid, '61.00');
        assert.equal(s.payments.length, 1);
        assert.equal(s.payments[0].received_amount, '60.50');
        assert.equal(Number(s.payments[0].amount), 61);
        const funds = await req('building/services/transfers');
        assert.equal(funds.collected,60.5);
        assert.equal(funds.accepted,0);
        await req('admin/transactions',manual);
        if (checkNews) {
          const [record] = (await req('admin/debts')).debts;
          assert.equal(record.original_amount,'500.00');
          assert.equal(record.amount,'625.50');
          assert.equal(record.remaining,'575.50');
          assert.equal(record.deductions[0].category,'services');
          assert.equal(record.increases.length,1);
          assert.equal(record.increases[0].id,inc.id);
          assert.equal(record.increases[0].amount,'125.50');
          assert.equal(record.increases[0].date,'2026-12-03');
          assert.equal(record.increases[0].reason,'صيانة إضافية للمضخة');
          assert.equal(record.increases[0].author,env.ADMIN_NAME);
          assert.equal((await req('admin/debts',debtReq)).id,debt.id);
          assert.equal((await req('admin/debts/'+debt.id+'/increases',incReq)).id,inc.id);
          const published = (await req('news')).items;
          assert.equal(published.length,1);
          assert.equal(published[0].id,post.id);
          assert.equal(published[0].body,'خبر بعد الاستعادة');
        }
        const summary = await req('admin/summary');
        assert.equal(summary.count, 1);
        assert.equal(summary.balance, 45.5);
        assert.ok(!JSON.stringify(summary).includes('debt_increased'));
        assert.ok(!JSON.stringify(summary).includes(incReq.reason));
        const sheet = await req('admin/transactions.xlsx');
        assert.equal(sheet[1].values[3], '45.5');
      };
      await stop();
      stop = null;
      const fresh = { ...env, ADMIN_PASSWORD: '', ADMIN_USERNAME: '', ADMIN_NAME: '' };
      stop = await boot(fresh);
      await verify();
      await stop();
      stop = null;
      await run(process.execPath, ['scripts/backup.js'], { env: fresh });
      const files = await readdir(dir);
      assert.equal(files.length, 1);
      file = join(dir, files[0]);
      const snapshot = JSON.parse(await readFile(file, 'utf8'));
      assert.equal(snapshot.data.building_payments.length, 1);
      assert.equal(snapshot.data.building_external_fills.length,2);
      assert.ok(!Object.hasOwn(snapshot.data,'remembered_sessions'));
      const dest = { ...fresh, ...target.env, JWT_SECRET: random() };
      const restore = ['scripts/restore.js', file, '--target=' + target.env.DB_NAME];
      await assert.rejects(run(process.execPath, restore, { env: fresh }), /Specify backup/);
      const result = await run(process.execPath, restore, { env: dest });
      assert.match(result.stdout, /Restore verified/);
      const checkOut = await run(process.execPath, ['scripts/integrity.js', '--backup=' + file], { env: dest });
      assert.match(checkOut.stdout, /"ok": true/);
      assert.match(checkOut.stdout, /Matching backup:/);
      await assert.rejects(run(process.execPath, restore, { env: dest }), /empty database/);
      stop = await boot({...dest, DB_AUTO_MIGRATE:'false'});
      const oldSession = await fetch(origin + '/api/auth/me', {headers:{cookie}});
      assert.equal(oldSession.status,401);
      cookie = null;
      await login();
      await verify();
      await stop();
      stop = null;
      // Reconstruct the pre-upgrade JSON format written by the original 14-table release.
      const prior = await createTestDatabase();
      const legacy = join(dir, 'before-v5.json');
      try {
        const { settlementTables,councilTables,debtTables,fillTables } = require('../src/schema');
        const data = Object.fromEntries(
          Object.entries(snapshot.data).filter(([key]) => ![...settlementTables,...councilTables,...debtTables,...fillTables].includes(key))
        );
        data.schema_migrations = data.schema_migrations.filter((r) => r.version <= 4);
        for (const row of data.payers) delete row.account_code;
        for (const row of data.building_periods) delete row.unit;
        for (const row of data.building_payments) { delete row.allocation; delete row.applied_amount; }
        for (const row of data.building_charges) { delete row.chargeable; delete row.rounding_delta; }
        data.building_charges.find(row=>row.id===blank.id).amount='6.20';
        assert.equal(Object.keys(data).length, 14);
        await writeFile(
          legacy,
          JSON.stringify({ format: snapshot.format, exportedAt: snapshot.exportedAt, data }),
          { mode: 0o600 }
        );
        const legacyEnv = { ...fresh, ...prior.env, JWT_SECRET: random() };
        await run(process.execPath, ['scripts/restore.js', legacy, '--target=' + prior.env.DB_NAME], {
          env: legacyEnv,
        });
        stop = await boot(legacyEnv);
        cookie = null;
        await login();
        await verify(false);
        const upgraded = await req('admin/backup');
        assert.equal(Object.keys(upgraded.data).length, 25);
        assert.deepEqual(upgraded.data.building_payments, snapshot.data.building_payments.map(r => ({...r, allocation:'oldest', applied_amount:'61.00'})));
        assert.deepEqual(upgraded.data.transactions, snapshot.data.transactions);
        console.log(
          'Verified legacy 14-table JSON upgrade to 25 tables without overwriting the income or payment'
        );
      } finally {
        if (stop) {
          await stop();
          stop = null;
        }
        await prior.cleanup();
        await unlink(legacy).catch(() => {});
      }
      console.log(
        'Cold restart + CLI JSON + separate DB restart: receipt 60.50, credited 61, open 10, independent manual receipt 45.50'
      );
    } finally {
      if (stop) await stop();
      await Promise.all([source.cleanup(), target.cleanup()]);
      if (file) await unlink(file);
      await rmdir(dir).catch(() => {});
    }
  }
);

test('version 6 upgrade repairs inverted water assignments once without moving balances or names', async () => {
  const isolated = await createTestDatabase();
  let sql;
  try {
    const env = {...process.env,...isolated.env};
    const schema = require('../src/schema');
    sql = await require('mysql2/promise').createConnection({
      host:env.DB_HOST,port:Number(env.DB_PORT),user:env.DB_USER,password:env.DB_PASSWORD,
      database:env.DB_NAME,allowPublicKeyRetrieval:true,
    });
    await schema.core(sql);
    await schema.building(sql);
    await schema.settlements(sql);
    await schema.collections(sql);
    await sql.query('INSERT INTO schema_migrations(version) VALUES(1),(2),(3),(4),(5),(6)');
    await sql.query(`INSERT INTO payers(id,name,duty,account_code) VALUES
      (10,'أبو آدم الحلاق','مياه داخلي',NULL),(11,'أبو العز شحادة','مياه خارجي',NULL),
      (12,'أبو مصعب صبح','خدمات',NULL),(13,'أبو كريم الشرفا مياه','مياه','karim_water'),
      (14,'أبو كريم الشرفا خدمات','خدمات','karim_services'),(15,'أبو كريم مراجعة','مراجعة','karim_review')`);
    await sql.query("INSERT INTO building_departments(code,payer_id) VALUES ('water_internal',10),('water_external',11),('services',12)");
    await sql.query(`INSERT INTO users(id,username,name,password_hash,role) VALUES
      (1,'admin','مدير','unused','admin'),(2,'a','أبو آدم الحلاق','unused','water_internal'),
      (3,'z','أبو العز شحادة','unused','water_external'),(4,'other','حساب إضافي','unused','water_internal')`);
    await sql.query("INSERT INTO transactions(type,amount,date,payer_id,category,note) VALUES ('income',951.25,'2026-01-05',10,'كهرباء','تفصيل قديم')");
    await sql.query("INSERT INTO building_families(name,location,reference_code) VALUES('اسم قديم','internal','X01')");
    await sql.query("INSERT INTO building_subscriptions(family_id,department,initial_reading,opening_due) VALUES (1,'water_internal',24.125,3.75)");
    await sql.query("INSERT INTO building_periods(department,starts,ends,rate,status) VALUES ('water_internal','2026-01-01','2026-01-08',1,'closed'),('water_internal','2026-01-08','2026-01-15',1,'open')");
    await sql.query("INSERT INTO building_charges(period_id,family_id,family_name,previous_reading,current_reading,amount) VALUES (1,1,'اسم قديم',24.125,30.625,6.50),(2,1,'اسم قديم',30.625,37.115,6.49)");
    await sql.query("INSERT INTO building_payments(charge_id,amount,allocation,request_id,created_by) VALUES (1,6.50,'current',?,1),(2,3.75,'oldest',?,1)",
      [randomUUID(),randomUUID()]);
    // Two 0.50 components and a 1.00 waiver must still net to zero.
    await sql.query("INSERT INTO building_families(name,location,reference_code) VALUES('عائلة الإعفاء','external','X02')");
    await sql.query("INSERT INTO building_subscriptions(family_id,department,opening_due) VALUES (2,'water_external',0.50)");
    await sql.query("INSERT INTO building_periods(department,starts,ends,rate,status) VALUES ('water_external','2026-01-01','2026-01-08',1,'closed'),('water_external','2026-01-08','2026-01-15',1,'closed')");
    await sql.query("INSERT INTO building_charges(period_id,family_id,family_name,previous_reading,current_reading,amount) VALUES (3,2,'عائلة الإعفاء',0,0.5,0.50),(4,2,'عائلة الإعفاء',0.5,7,6.50)");
    await sql.query("INSERT INTO building_adjustments(charge_id,amount,reason,request_id,created_by) VALUES (3,-1,'إعفاء',?,1)",[randomUUID()]);
    await sql.query("INSERT INTO building_payments(charge_id,amount,request_id,created_by) VALUES (4,3.1,?,1),(4,3.4,?,1)",[randomUUID(),randomUUID()]);
    await Promise.all([1,2].map(()=>run(process.execPath,['scripts/migrate.js'],{env})));
    const read = async query => (await sql.query(query))[0];
    const {ledger, cash} = require('../src/ledger');
    const q = {all:async (query,args)=>(await sql.execute(query,args))[0],
      get:async (query,args)=>(await sql.execute(query,args))[0][0]};
    const migrated = await ledger(q,'water_internal');
    assert.deepEqual(migrated.map(r=>[r.amount,r.paid,r.current_remaining,r.previous_remaining]),
      [['7.00','7.00','0.00','4.00'],['7.00','4.00','7.00','0.00']]);
    assert.equal((await cash(q,'water_internal')).collected,10.25);
    const [waived,paid] = await ledger(q,'water_external');
    assert.equal(waived.remaining,'0.00');
    assert.deepEqual([paid.amount,paid.paid,paid.remaining,paid.payment_status],['7.00','7.00','0.00','paid']);
    assert.equal((await cash(q,'water_external')).collected,6.5);
    assert.deepEqual((await read('SELECT applied_amount FROM building_payments WHERE charge_id=4 ORDER BY id')).map(r=>r.applied_amount),['4.00','3.00']);
    assert.deepEqual((await read('SELECT amount FROM building_payments ORDER BY id')).map(r=>r.amount),['6.50','3.75','3.10','3.40']);
    assert.deepEqual((await read('SELECT payer_id FROM building_departments ORDER BY code')).map(r=>r.payer_id),[12,10,11]);
    assert.deepEqual((await read('SELECT role,session_version FROM users ORDER BY id')).map(u=>[u.role,u.session_version]),
      [['admin',0],['water_external',1],['water_internal',1],['water_internal',0]]);
    assert.deepEqual(await read('SELECT amount,payer_id,category,note,original_category FROM transactions t JOIN transaction_origins o ON o.transaction_id=t.id'),
      [{amount:'951.25',payer_id:10,category:'كهرباء',note:'تفصيل قديم',original_category:'كهرباء'}]);
    assert.deepEqual(await read('SELECT department,reference_code,initial_reading,opening_due FROM building_families f JOIN building_subscriptions s ON s.family_id=f.id WHERE f.id=1'),
      [{department:'water_internal',reference_code:'X01',initial_reading:'24.125',opening_due:'3.75'}]);
  } finally {
    if (sql) await sql.end();
    await isolated.cleanup();
  }
});

test('v8 ceiling upgrade rebuilds old rounded bills and keeps settlements through a second startup', async () => {
  const isolated = await createTestDatabase();
  let sql;
  try {
    const env = {...process.env,...isolated.env,ADMIN_USERNAME:'ceiling_admin',
      ADMIN_NAME:'مدير',ADMIN_PASSWORD:random(),JWT_SECRET:random()};
    const migrate = () => run(process.execPath,['scripts/migrate.js'],{env});
    await migrate();
    sql = await require('mysql2/promise').createConnection({
      host:env.DB_HOST,port:Number(env.DB_PORT),user:env.DB_USER,password:env.DB_PASSWORD,
      database:env.DB_NAME,allowPublicKeyRetrieval:true,dateStrings:['DATE'],
    });
    await sql.query('DELETE FROM schema_migrations WHERE version>=9');
    await sql.query("INSERT INTO building_families(name,location) VALUES ('الأولى','internal'),('الثانية','internal'),('الثالثة','internal')");
    await sql.query("INSERT INTO building_subscriptions(family_id,department) VALUES (1,'water_internal'),(2,'services'),(3,'services')");
    await sql.query(`INSERT INTO building_periods(department,starts,ends,rate,status,unit) VALUES
      ('water_internal','2026-02-01','2026-02-08',3,'closed','m3'),
      ('water_internal','2026-02-08','2026-02-15',3,'closed','m3'),
      ('services','2026-02-01','2026-02-28',49.10,'closed','month')`);
    await sql.query(`INSERT INTO building_charges(period_id,family_id,family_name,previous_reading,current_reading,amount,chargeable) VALUES
      (1,1,'الأولى',10.125,12.25,6,1),(2,1,'الأولى',12.25,12.251,0,1),
      (3,2,'الثانية',NULL,NULL,49,1),(3,3,'الثالثة',NULL,NULL,0,0)`);
    await sql.query(`INSERT INTO building_payments(charge_id,amount,applied_amount,allocation,request_id,created_by)
      VALUES (1,6,6,'full',?,1),(3,10.01,10,'oldest',?,1),(3,2.01,2,'oldest',?,1)`,
      [randomUUID(),randomUUID(),randomUUID()]);
    const {ledger,cash} = require('../src/ledger');
    const q = {all:async (query,args)=>(await sql.execute(query,args))[0],
      get:async (query,args)=>(await sql.execute(query,args))[0][0]};
    for (let i=0;i<2;i++) {
      await migrate();
      const water = await ledger(q,'water_internal');
      assert.deepEqual(water.map(r=>[r.amount,r.paid,r.remaining]),
        [['7.00','7.00','0.00'],['1.00','0.00','1.00']]);
      const services = await ledger(q,'services');
      const partial = services.find(r=>r.family_id===2);
      assert.deepEqual([partial.amount,partial.paid,partial.remaining],['50.00','14.00','36.00']);
      assert.equal(services.find(r=>r.family_id===3).amount,'0.00');
      assert.equal((await cash(q,'water_internal')).collected,6);
      assert.deepEqual((await q.all('SELECT applied_amount AS credit FROM building_payments WHERE charge_id=3 ORDER BY id')).map(p=>p.credit),['11.00','3.00']);
      assert.equal((await cash(q,'services')).collected,12.02);
    }
  } finally {
    if (sql) await sql.end();
    await isolated.cleanup();
  }
});
