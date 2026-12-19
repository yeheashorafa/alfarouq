import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { createTestDatabase } = require('./mysql-test-env.cjs');
let isolated;
const password = randomBytes(24).toString('hex');
process.env.JWT_SECRET = randomBytes(32).toString('hex');
process.env.ADMIN_USERNAME = 'test_admin';
process.env.ADMIN_NAME = 'Test Admin';
process.env.ADMIN_PASSWORD = password;
process.env.COOKIE_SECURE = 'false';
process.env.APP_ORIGINS = 'http://localhost:3000';
let server, base, db;
before(async () => {
  isolated = await createTestDatabase();
  Object.assign(process.env, isolated.env);
  const app = require('../src/server');
  db = require('../src/db');
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => { server.once('listening', resolve); server.once('error', reject); });
  base = 'http://127.0.0.1:' + server.address().port;
});
after(async () => {
  if (server) await new Promise(resolve => server.close(resolve));
  try { if (db) await db.close(); } finally { if (isolated) await isolated.cleanup(); }
});
async function request(path, method = 'GET', body, cookie, origin) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (cookie) headers.Cookie = cookie;
  if (origin) headers.Origin = origin;
  const response = await fetch(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: response.status, data: await response.json(), setCookie: response.headers.get('set-cookie'), cookie: response.headers.get('set-cookie')?.split(';')[0] };
}
test('authentication, roles, financial lifecycle and negative cases', async () => {
  const health=await request('/api/health');
  assert.equal(health.status,200);
  assert.equal(health.data.schemaReady,true);
  assert.equal((await request('/api/admin/summary')).status, 401);
  assert.equal((await request('/api/auth/login','POST',{username:'test_admin',password:'incorrect'})).status,401);
  const admin = await request('/api/auth/login','POST',{username:'test_admin',password});
  assert.equal(admin.status,200);
  assert.equal(admin.data.user.role,'admin');
  assert.ok(admin.cookie);
  assert.equal((await request('/api/admin/users','GET',undefined,admin.cookie)).status,200);
  const editorPassword = randomBytes(24).toString('hex');
  assert.equal((await request('/api/admin/users','POST',{username:'test_editor',name:'Test Editor',password:editorPassword,role:'editor'},admin.cookie)).status,201);
  const editor = await request('/api/auth/login','POST',{username:'test_editor',password:editorPassword});
  assert.equal(editor.data.user.role,'editor');
  assert.equal((await request('/api/admin/users','GET',undefined,editor.cookie)).status,403);
  assert.equal((await request('/api/admin/backup','GET',undefined,editor.cookie)).status,403);
  assert.equal((await request('/api/admin/payers','POST',{name:'Test',duty:'Test'},editor.cookie)).status,403);
  assert.equal((await request('/api/admin/settings','PUT',{building:'Test',opening:0},editor.cookie)).status,403);
  assert.equal((await request('/api/health')).data.database,'mysql');
  const initial = await request('/api/admin/summary','GET',undefined,admin.cookie);
  assert.equal(initial.data.balance,0);
  assert.equal(initial.data.count,0);
  assert.equal((await request('/api/admin/payers','POST',{name:'QA Payer',duty:'QA Service'},admin.cookie)).status,201);
  const payers = await request('/api/admin/payers','GET',undefined,editor.cookie);
  for(const name of ['أبو كريم الشرفا خدمات','أبو كريم الشرفا مياه','أبو آدم الحلاق','أبو العز شحادة','أبو مصعب صبح']) assert.equal(payers.data.payers.filter(p=>p.name===name).length,1);
  const body={request_id:randomUUID(),type:'income',amount:12.34,date:'2026-01-01',payer_id:payers.data.payers[0].id,category:'خدمات'};
  assert.equal((await request('/api/admin/transactions','POST',{...body,date:'2026-02-30'},editor.cookie)).status,400);
  assert.equal((await request('/api/admin/transactions','POST',body,editor.cookie,'https://untrusted.invalid')).status,403);
  const tx=await request('/api/admin/transactions','POST',body,editor.cookie);
  assert.equal(tx.status,201);
  const replay=await request('/api/admin/transactions','POST',body,editor.cookie);
  assert.equal(replay.status,200);
  assert.equal(replay.data.id,tx.data.id);
  assert.equal((await request('/api/admin/transactions','POST',{...body,amount:22},editor.cookie)).status,409);
  assert.equal((await request('/api/admin/summary','GET',undefined,editor.cookie)).data.balance,12.34);
  assert.equal((await db.get('SELECT amount FROM transactions WHERE id=?',[tx.data.id])).amount,'12.34');
  const editPath='/api/admin/transactions/'+tx.data.id;
  const edited={...body,type:'expense',amount:20.25,date:'2026-02-01',payer_id:payers.data.payers[1].id,category:'مياه',note:'QA edited'};
  assert.equal((await request(editPath,'PATCH',edited)).status,401);
  assert.equal((await request(editPath,'PATCH',{...edited,amount:-1},editor.cookie)).status,400);
  assert.equal((await request(editPath,'PATCH',edited,editor.cookie)).status,200);
  assert.equal((await request('/api/admin/summary','GET',undefined,editor.cookie)).data.balance,-20.25);
  const saved=await db.get('SELECT * FROM transactions WHERE id=?',[tx.data.id]);
  for(const key of ['type','date','payer_id','category','note']) assert.equal(saved[key],edited[key]);
  assert.equal(saved.amount,'20.25');
  assert.ok(await db.get("SELECT id FROM audit_log WHERE action='edit' AND user_id=?",[editor.data.user.id]));
  assert.equal((await request(editPath,'PATCH',body,admin.cookie)).status,200);
  assert.equal((await request('/api/admin/summary','GET',undefined,editor.cookie)).data.balance,12.34);
  const exp=await request('/api/admin/transactions','POST',{...body,request_id:randomUUID(),type:'expense',amount:2.11,category:'خدمات'},editor.cookie);
  assert.equal(exp.status,201);
  assert.equal((await request('/api/admin/summary','GET',undefined,editor.cookie)).data.balance,10.23);
  assert.equal((await request('/api/admin/transactions/'+exp.data.id+'/cancel','POST',{reason:'QA expense cancellation'},editor.cookie)).status,200);
  assert.equal((await request('/api/admin/transactions/'+tx.data.id+'/cancel','POST',{reason:'Test cancellation'},editor.cookie)).status,200);
  assert.equal((await request('/api/admin/summary','GET',undefined,editor.cookie)).data.balance,0);
  assert.equal((await request(editPath,'PATCH',edited,admin.cookie)).status,409);
  const jwt=require('jsonwebtoken');
  const expired=jwt.sign({uid:admin.data.user.id,sv:0},process.env.JWT_SECRET,{expiresIn:-1,issuer:'alfarouq-mysql-v1'});
  assert.equal((await request('/api/auth/me','GET',undefined,'token='+expired)).status,401);
  assert.equal((await request('/api/admin/integrity')).status,401);
  assert.equal((await request('/api/admin/integrity','GET',undefined,editor.cookie)).status,403);
  const report=await request('/api/admin/integrity','GET',undefined,admin.cookie);
  assert.equal(report.status,200);
  assert.deepEqual([report.data.checks,report.data.relations,report.data.badLinks,report.data.violations,report.data.collation],[6,34,0,0,0]);
  assert.ok(!JSON.stringify(report.data).includes('password_hash'));
  const snapshot=await request('/api/admin/backup','GET',undefined,admin.cookie);
  assert.equal(snapshot.status,200);
  assert.equal(snapshot.data.format,'alfarouq-mysql-json-v1');
  assert.equal(snapshot.data.data.transactions.length,2);
  // Restore a real exported snapshot into a second disposable database.
  const restored=await createTestDatabase();
  const mysql=require('mysql2/promise');
  let connection;
  try {
    connection=await mysql.createConnection({host:restored.env.DB_HOST,port:Number(restored.env.DB_PORT),user:restored.env.DB_USER,password:restored.env.DB_PASSWORD,database:restored.env.DB_NAME,allowPublicKeyRetrieval:true,timezone:'Z',dateStrings:['DATE']});
    const {restore}=require('../src/restore');
    const result=await restore(connection,snapshot.data);
    assert.equal(result.tables,25);
    await assert.rejects(restore(connection,snapshot.data),/empty/);
    const [rows]=await connection.execute('SELECT amount,status FROM transactions WHERE id=?',[tx.data.id]);
    assert.equal(rows[0].amount,'12.34');
    assert.equal(rows[0].status,'cancelled');
  } finally {
    if(connection) await connection.end();
    await restored.cleanup();
  }
  const newPassword=randomBytes(24).toString('hex');
  const changed=await request('/api/auth/password','POST',{current:editorPassword,next:newPassword},editor.cookie);
  assert.equal(changed.status,200);
  assert.equal((await request('/api/auth/me','GET',undefined,editor.cookie)).status,401);
  assert.equal((await request('/api/auth/me','GET',undefined,changed.cookie)).status,200);
  assert.equal((await request('/api/auth/logout','POST',{},changed.cookie)).status,200);
});

test('remember me is optional, expires on the server and is revocable per device', async () => {
  const login = (remember, username='test_admin') =>
    request('/api/auth/login','POST',{username,password,remember});
  const status = async cookie => (await request('/api/auth/me','GET',undefined,cookie)).status;
  const persistent = res => {
    assert.equal(res.status,200);
    assert.ok(res.setCookie.includes('Max-Age=2592000'));
    assert.ok(res.setCookie.includes('HttpOnly'));
    assert.ok(res.setCookie.includes('SameSite=Lax'));
  };
  const normal = await login(false);
  assert.equal(normal.status,200);
  assert.ok(!/Max-Age|Expires/i.test(normal.setCookie));
  assert.equal((await login('true')).status,400);
  const first = await login(true), second = await login(true);
  persistent(first);
  persistent(second);
  assert.ok(first.cookie !== second.cookie);
  assert.equal(await status(first.cookie),200);
  assert.equal((await request('/api/auth/logout','POST',{},first.cookie)).status,200);
  assert.equal(await status(first.cookie),401);
  assert.equal(await status(second.cookie),200);
  await db.run('UPDATE remembered_sessions SET expires_at=DATE_SUB(UTC_TIMESTAMP(), INTERVAL 1 DAY)');
  assert.equal(await status(second.cookie),401);
  assert.equal(await status(normal.cookie),200);

  const username = 'qa_saved';
  assert.equal((await request('/api/admin/users','POST',{
    username,name:'حساب تجريبي',password,role:'water_internal'
  },normal.cookie)).status,201);
  const user = await login(true,username);
  const update = active => request('/api/admin/users/'+user.data.user.id,'PATCH',{active},normal.cookie);
  assert.equal((await update(false)).status,200);
  assert.equal(await status(user.cookie),401);
  assert.equal((await update(true)).status,200);
  assert.equal(await status(user.cookie),401);
  const here = await login(true,username), elsewhere = await login(true,username);
  const rotated = await request('/api/auth/password','POST',{
    current:password,next:randomBytes(24).toString('hex')
  },here.cookie);
  persistent(rotated);
  assert.equal(await status(here.cookie),401);
  assert.equal(await status(elsewhere.cookie),401);
  assert.equal(await status(rotated.cookie),200);
});

test('independent external fills share one weekly payment, exact total, exports and debt carry', async () => {
  const {cookie} = await request('/api/auth/login','POST',{username:'test_admin',password});
  async function send(path, body, method=body?'POST':'GET', status=200) {
    const res = await request('/api/'+path,method,body,cookie);
    assert.equal(res.status,status,method+' '+path+' '+(res.data.error||''));
    return res.data;
  }
  const before = await send('admin/summary');
  const setup = async department => {
    const scope = 'building/'+department;
    const {id:family} = await send(scope+'/families',{name:'عائلة '+department},'POST',201);
    const {id} = await send(scope+'/periods',{starts:'2026-02-01',rate:10},'POST',201);
    const path = 'building/period/'+id;
    const row = async () => (await send(path)).rows.find(r=>r.family_id===family);
    return {path,row,id,scope,family,charge:path+'/charge/'+(await row()).id};
  };
  const {path,row,id,scope,family,charge} = await setup('water_external');
  const pair = (previous_reading,current_reading) => ({previous_reading,current_reading});
  const data = (r,extra_readings) => ({...pair(20,20.62),extra_readings,expected_fills:r.fill_version,note:'ملاحظة خاصة'});
  const empty = await row();
  for (const d of ['water_internal','services']) {
    const other = await setup(d);
    await send(other.charge,{current_reading:1,extra_readings:[pair(4,5)],note:''},'PATCH',400);
    assert.equal((await other.row()).fills,undefined);
  }
  for (const bad of [pair(5,4),pair(-1,2),pair(0,1.0001),pair(0,null),{},null]) {
    await send(charge,data(empty,[bad]),'PATCH',400);
  }
  const two = data(empty,[pair(1,1.31)]);
  await send(charge,two,'PATCH');
  await send(charge,two,'PATCH',409);
  const first = await row();
  assert.deepEqual([first.consumption,first.amount,first.remaining],['0.930','10.00','10.00']);
  assert.deepEqual(first.fills.map(x=>Number(x.amount)),[6.2,3.1]);
  const council = (await request('/api/public/'+before.token+'/council/water_external?period='+id)).data;
  assert.equal(council.rows.length,1);
  assert.equal(council.rows[0].fills.length,2);
  assert.ok(!JSON.stringify(council).includes(two.note));
  assert.ok(!JSON.stringify(council).includes('fill_version'));
  const [report] = (await send('building/reports/collection?water_external='+id+'&format=json')).reports;
  assert.deepEqual(report.rows.map(r=>r[5]),[6.2,3.1,10]);
  assert.deepEqual(report.totals.map(x=>x[1]),[0.93,10]);
  const excel = await fetch(base+'/api/'+scope+'/excel/period?period='+id,{headers:{cookie}});
  assert.equal(excel.status,200);
  const sheet = require('../src/xlsx').readSheet(Buffer.from(await excel.arrayBuffer()));
  assert.deepEqual(sheet.slice(5,8).map(r=>r.values[5]),['6.2','3.1','10']);
  await send(charge+'/payment',{amount:4,request_id:randomUUID()});
  await send(charge,data(first,[pair(1,1.31),pair(8,8.07),pair(0,0.01)]),'PATCH');
  const four = await row();
  assert.deepEqual([four.fills.length,four.amount,four.remaining,four.paid],[4,'11.00','7.00','4.00']);
  await send(path+'/rate',{expected_rate:10,rate:20},'PATCH');
  const changed = await row();
  assert.equal(changed.amount,'21.00');
  assert.equal(changed.fills.length,4);
  await send(charge,data(changed,[pair(1,1.31)]),'PATCH');
  const less = await row();
  assert.equal(less.amount,'19.00');
  await send(charge+'/payment',{amount:15,allocation:'full',request_id:randomUUID()});
  assert.equal((await row()).payment_status,'paid');
  await send(charge,data(less,[]),'PATCH',409);
  assert.deepEqual((await row()).fills,less.fills);
  await send(charge,data(less,[pair(1,1.31),pair(5,5.25)]),'PATCH');
  assert.equal((await row()).remaining,'5.00');
  await send(path+'/status',{status:'closed'});
  const next = await send(scope+'/periods',{starts:'2026-02-08',rate:10},'POST',201);
  const [blank] = (await send('building/period/'+next.id)).rows;
  assert.deepEqual([blank.previous_due,blank.current_reading,blank.previous_reading,blank.fills],['5.00',null,null,[]]);
  const statement = await send(scope+'/families/'+family+'/statement');
  assert.equal(statement.rows.length,2);
  assert.equal(statement.remaining,'5.00');
  assert.equal(statement.payments.length,2);
  assert.equal((await send('admin/summary')).balance,before.balance);
  const removal = scope+'/period-removal/all';
  const preview = await send(removal);
  assert.equal(preview.readings,3);
  await send(removal,{confirm:true,version:preview.version},'DELETE');
  assert.equal((await db.get('SELECT COUNT(*) AS n FROM building_external_fills')).n,0);
});
