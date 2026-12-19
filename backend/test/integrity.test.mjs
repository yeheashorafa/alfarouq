import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {randomBytes} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtemp,readdir,readFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
const require = createRequire(import.meta.url);
const {createTestDatabase} = require('./mysql-test-env.cjs');
const {inspect,assertChecks} = require('../src/integrity');
const {compareBackup,checksum} = require('../src/compare-backup');
const {canCleanTrial} = require('../src/collection-phase');
const schema = require('../src/schema');
const mysql = require('mysql2/promise');
const run = promisify(execFile);

test('import without CHECK: read-only diagnosis, guarded repair, verified values and idempotence', async () => {
  const isolated = await createTestDatabase();
  const folder = await mkdtemp(join(tmpdir(),'alfarouq-integrity-'));
  const env = {...process.env,...isolated.env,BACKUP_DIR:folder,DB_AUTO_MIGRATE:'false',
    ADMIN_USERNAME:'qa_integrity',ADMIN_NAME:'مدير',ADMIN_PASSWORD:randomBytes(24).toString('hex')};
  const cli = (...args) => run(process.execPath,args,{env});
  const check = (...args) => cli('scripts/integrity.js',...args);
  let c;
  try {
    c = await mysql.createConnection({host:env.DB_HOST,port:Number(env.DB_PORT),user:env.DB_USER,
      password:env.DB_PASSWORD,database:env.DB_NAME,allowPublicKeyRetrieval:true,timezone:'Z',dateStrings:['DATE']});
    await c.query("SET time_zone='+00:00'");
    // Check-only startup must not create even the migrations table.
    await assert.rejects(cli('-e',"const db=require('./src/db'); db.init().finally(()=>db.close())"));
    assert.deepEqual((await c.query('SHOW TABLES'))[0],[]);
    // Simulate a lossy SQL export when building this disposable database.
    const stripped = {query(sql,params) {
      return c.query(sql.replace(/,?\s+CHECK \([^\n]+\)(?=,|\s*\))/g,'')
        .replace('original_category VARCHAR(40) NOT NULL',
          'original_category VARCHAR(40) CHARACTER SET utf8mb4 COLLATE utf8mb4_general_ci NOT NULL'),params);
    }};
    for (const install of [schema.core,schema.building,schema.settlements,schema.collections,schema.council,schema.debts,schema.fills])
      await install(stripped);
    await c.query('INSERT INTO schema_migrations(version) VALUES (1),(2),(3),(4),(5),(6),(7),(8),(9),(10)');
    await c.query("INSERT INTO users(username,name,password_hash,role) VALUES ('test','مدير','unused','admin')");
    await c.query("INSERT INTO payers(name,duty) VALUES ('تجربة','خدمات')");
    await c.query("INSERT INTO transactions(type,date,payer_id,amount,category) VALUES ('income','2026-01-01',1,12.50,'مياه')");
    await c.query("INSERT INTO transaction_origins(transaction_id,original_category) VALUES (1,'مياه')");
    await c.query("INSERT INTO news_posts(title,body,kind,created_by,updated_by,request_id,payload_hash) VALUES ('خبر','نص','news',1,1,UUID(),'test')");
    await c.query("INSERT INTO news_images(post_id,position_no,jpeg) VALUES (1,1,'YWJj')");
    const before = await inspect(c);
    assert.equal(before.missing.length,6);
    assert.equal(before.relations,34);
    assert.deepEqual(before.badLinks,[]);
    assert.deepEqual(before.collation,['transaction_origins']);
    await assert.rejects(assertChecks(c),/Missing or disabled/);
    await assert.rejects(check(),e=>e.code===1 && JSON.parse(e.stdout).checks===0);
    await cli('scripts/backup.js');
    const path = join(folder,(await readdir(folder))[0]);
    const snapshot = JSON.parse(await readFile(path,'utf8'));
    const target = '--target='+env.DB_NAME, file = '--backup='+path;
    await assert.rejects(check('--apply',target),/Specify/);
    await assert.rejects(check('--apply','--target=wrong',file),/Specify/);
    await c.query('UPDATE transactions SET amount=0 WHERE id=1');
    await assert.rejects(check('--apply',target,file),/invalid rows/);
    await c.query('UPDATE transactions SET amount=12.51 WHERE id=1');
    await assert.rejects(check('--apply',target,file),/data mismatch/);
    assert.deepEqual(await inspect(c),before);
    await c.query('UPDATE transactions SET amount=12.50 WHERE id=1');
    await check('--apply',target,file);
    await check('--apply',target,file);
    const result = await inspect(c);
    assert.equal(result.ok,true);
    assert.equal(result.checks,6);
    await assertChecks(c);
    await check(file);
    assert.equal((await compareBackup(c,snapshot)).tables,25);
    const [[same]] = await c.query('SELECT t.category=o.original_category AS equal_text FROM transactions t JOIN transaction_origins o ON o.transaction_id=t.id');
    assert.equal(same.equal_text,1);
    const bad = structuredClone(snapshot);
    bad.data.news_images[0].jpeg='YWJk';
    bad.sha256=checksum(bad.data);
    await assert.rejects(compareBackup(c,bad),/news_images/);
    await c.query("INSERT INTO building_departments(code) VALUES ('services'),('water_external')");
    await c.query("INSERT INTO building_families(name,location) VALUES ('اختبار','internal')");
    await c.query("INSERT INTO building_subscriptions(family_id,department) VALUES (1,'services')");
    await c.query("INSERT INTO building_periods(department,starts,ends,rate) VALUES ('services','2026-01-01','2026-01-31',50)");
    await c.query("INSERT INTO building_charges(period_id,family_id,family_name,amount) VALUES (1,1,'اختبار',50)");
    await c.query("INSERT INTO building_debts(name,amount,reason,paid_on,created_by,request_id) VALUES ('تجربة',100,'إصلاح','2026-01-01',1,UUID())");
    for (const sql of [
      'UPDATE users SET active=2 WHERE id=1',
      'UPDATE transactions SET amount=0 WHERE id=1',
      "INSERT INTO building_adjustments(charge_id,amount,reason,request_id,created_by) VALUES (1,0,'تجربة',UUID(),1)",
      "UPDATE building_debts SET amount=-1 WHERE id=1",
      "INSERT INTO building_debt_deductions(debt_id,amount,category,deducted_on,created_by,request_id) VALUES (1,0,'water','2026-01-01',1,UUID())",
      'INSERT INTO building_external_fills VALUES (1,2,8,7)',
    ]) await assert.rejects(c.query(sql), e=>[4025,3819].includes(e.errno));
    await c.query("INSERT INTO settings VALUES ('collection_phase_services','trial')");
    const q = {get:async (sql,params)=>(await c.execute(sql,params))[0][0]};
    assert.equal(await canCleanTrial(q,'services'),true);
    await c.query('INSERT INTO building_payments(charge_id,amount,request_id,created_by) VALUES (1,50,UUID(),1)');
    assert.equal(await canCleanTrial(q,'services'),false);
    assert.equal((await inspect(c)).ok,true);
    await c.query('UPDATE building_payments SET amount=51 WHERE charge_id=1');
    assert.deepEqual((await inspect(c)).violations,[{label:'invalid_balance_services',bad:1}]);
    await c.query('UPDATE building_payments SET amount=50 WHERE charge_id=1');
    await c.query("INSERT INTO building_debt_deductions(debt_id,amount,category,deducted_on,created_by,request_id) VALUES (1,101,'water','2026-01-01',1,UUID())");
    assert.deepEqual((await inspect(c)).violations,[{label:'debt_balance',bad:1}]);
    await c.query("INSERT INTO building_payment_reversals(payment_id,reason,created_by) VALUES (1,'تصحيح',1)");
    assert.equal(await canCleanTrial(q,'services'),false);
  } finally {
    await c?.end();
    await isolated.cleanup();
    await rm(folder,{recursive:true,force:true});
  }
});
