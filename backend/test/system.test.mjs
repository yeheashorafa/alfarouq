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
      async function req(path, body) {
        const response = await fetch(origin + '/api/' + path, {
          method: body ? 'POST' : 'GET',
          headers: { ...(cookie ? { cookie } : {}), 'Content-Type': 'application/json' },
          body: body ? JSON.stringify(body) : undefined,
        });
        assert.ok(response.ok, path + ' returned ' + response.status);
        if (response.headers.has('set-cookie')) cookie = response.headers.get('set-cookie').split(';')[0];
        if (path.endsWith('.xlsx')) return readSheet(Buffer.from(await response.arrayBuffer()));
        return response.json();
      }
      const login = () => req('auth/login', { username: env.ADMIN_USERNAME, password: env.ADMIN_PASSWORD });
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
      const verify = async (checkNews=true) => {
        await req(path, body); // client retry after a service restart
        const s = await req('building/services/families/' + f.id + '/statement');
        assert.equal(s.remaining, '10.10');
        assert.equal(s.payments.length, 1);
        const funds = await req('building/services/transfers');
        assert.equal(funds.collected,60.5);
        assert.equal(funds.accepted,0);
        await req('admin/transactions',manual);
        if (checkNews) {
          const published = (await req('news')).items;
          assert.equal(published.length,1);
          assert.equal(published[0].id,post.id);
          assert.equal(published[0].body,'خبر بعد الاستعادة');
        }
        const summary = await req('admin/summary');
        assert.equal(summary.count, 1);
        assert.equal(summary.balance, 45.5);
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
      const dest = { ...fresh, ...target.env, JWT_SECRET: random() };
      const restore = ['scripts/restore.js', file, '--target=' + target.env.DB_NAME];
      await assert.rejects(run(process.execPath, restore, { env: fresh }), /Specify backup/);
      const result = await run(process.execPath, restore, { env: dest });
      assert.match(result.stdout, /Restore verified/);
      await assert.rejects(run(process.execPath, restore, { env: dest }), /empty database/);
      stop = await boot(dest);
      cookie = null;
      await login();
      await verify();
      await stop();
      stop = null;
      // Reconstruct the pre-upgrade JSON format written by the original 14-table release.
      const prior = await createTestDatabase();
      const legacy = join(dir, 'before-v5.json');
      try {
        const { settlementTables,councilTables } = require('../src/schema');
        const data = Object.fromEntries(
          Object.entries(snapshot.data).filter(([key]) => ![...settlementTables,...councilTables].includes(key))
        );
        data.schema_migrations = data.schema_migrations.filter((r) => r.version <= 4);
        for (const row of data.payers) delete row.account_code;
        for (const row of data.building_periods) delete row.unit;
        for (const row of data.building_payments) delete row.allocation;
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
        assert.equal(Object.keys(upgraded.data).length, 22);
        assert.deepEqual(upgraded.data.building_payments, snapshot.data.building_payments.map(r => ({...r, allocation:'oldest'})));
        assert.deepEqual(upgraded.data.transactions, snapshot.data.transactions);
        console.log(
          'Verified legacy 14-table JSON upgrade to 22 tables without overwriting the income or payment'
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
        'Cold restart + CLI JSON + separate DB restart: paid 60.50, open 10.10, independent manual receipt 45.50'
      );
    } finally {
      if (stop) await stop();
      await Promise.all([source.cleanup(), target.cleanup()]);
      if (file) await unlink(file);
      await rmdir(dir).catch(() => {});
    }
  }
);
