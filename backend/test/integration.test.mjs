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
