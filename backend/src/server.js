const express = require('express');
const cookieParser = require('cookie-parser');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const db = require('./db');
const { validDate, validPassword, validId, validAmount } = require('./validation');

const SECRET = process.env.JWT_SECRET;
if (!SECRET || SECRET.length < 24) throw new Error('JWT_SECRET must have at least 24 characters');
const ISSUER = 'alfarouq-mysql-v1';
const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use((req, res, next) => {
  res.set({ 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store' });
  if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
    const origin = req.get('origin');
    const allowed = (process.env.APP_ORIGINS || 'https://alfarouq.dnine9.com').split(',').map(x => x.trim());
    if ((origin && !allowed.includes(origin)) || req.get('sec-fetch-site') === 'cross-site') {
      return res.status(403).json({ error: 'مصدر الطلب غير مسموح' });
    }
    if (req.is('application/x-www-form-urlencoded') || req.is('multipart/form-data') || req.is('text/plain')) {
      return res.status(415).json({ error: 'نوع البيانات غير مدعوم' });
    }
  }
  next();
});
const json = express.json({ limit: '50kb' });
// Media payloads are parsed only after authenticating the news editor.
app.use((req,res,next) => /^\/api\/admin\/news(?:\/\d+)?\/?$/.test(req.path) ? next() : json(req,res,next));
app.use(cookieParser());

// Managed hosting can import the Express application instead of executing
// this module directly. Initialize on requests in either launch mode.
app.use(async (req, res, next) => {
  if (['/health', '/api/health', '/'].includes(req.path)) return next();
  try { await db.init(); next(); }
  catch (err) {
    console.error('Database initialization failed:', err.code || err.message);
    res.status(503).json({ error: 'قاعدة البيانات غير جاهزة' });
  }
});

const safe = fn => (req, res, next) => Promise.resolve().then(() => fn(req, res, next)).catch(next);
const route = (router, method, url, ...handlers) => router[method](url, ...handlers.map(safe));
class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const bad = (res, error, code = 400) => res.status(code).json({ error });
const fmt = n => Number(n).toLocaleString('en-US', { maximumFractionDigits: 2 });
const pub = u => ({ id: u.id, username: u.username, name: u.name, role: u.role });
const getS = async (key, q = db) => (await q.get('SELECT value FROM settings WHERE `key`=?', [key]))?.value;

const setS = (key, value, q = db) => q.run('INSERT INTO settings(`key`,value) VALUES(?,?) ON DUPLICATE KEY UPDATE value=?', [key, String(value), String(value)]);
const { log, logs } = require('./council');
const validCategory = category => ['مياه','خدمات'].includes(category);
const categoryFor = code => ({karim_services:'خدمات',karim_water:'مياه'})[code];
const cashCategory = name => validCategory(name) ? name : 'غير مصنّف';
const secureCookie = () => process.env.COOKIE_SECURE === 'true';
const cookieOptions = () => ({ httpOnly:true, sameSite:'lax', path:'/', secure:secureCookie() });
const rememberedDays = 30;
const deviceToken = token => typeof token === 'string' && /^remember\.[A-Za-z0-9_-]{43}$/.test(token);
const digest = token => crypto.createHmac('sha256', SECRET).update(token).digest();

async function forgetDevice(token) {
  if (deviceToken(token)) await db.run('DELETE FROM remembered_sessions WHERE token_hash=?', [digest(token)]);
}

async function issueCookie(req, res, user, remember) {
  await forgetDevice(req.cookies.token);
  if (remember) {
    const token = 'remember.' + crypto.randomBytes(32).toString('base64url');
    await db.run('DELETE FROM remembered_sessions WHERE expires_at<=UTC_TIMESTAMP()');
    await db.run(
      'INSERT INTO remembered_sessions(token_hash,user_id,session_version,expires_at) VALUES(?,?,?,TIMESTAMPADD(DAY,?,UTC_TIMESTAMP()))',
      [digest(token),user.id,user.session_version,rememberedDays]
    );
    res.cookie('token',token,{...cookieOptions(), maxAge:rememberedDays * 864e5});
    return;
  }
  const token = jwt.sign({ uid: user.id, sv: user.session_version }, SECRET, {
    algorithm: 'HS256', issuer: ISSUER, expiresIn: '7d'
  });
  // Without Max-Age or Expires this remains a browser-session cookie.
  res.cookie('token', token, cookieOptions());
}

const fails = new Map();
const sweep = setInterval(() => {
  for (const [key, value] of fails) if (value.t <= Date.now()) fails.delete(key);
}, 60_000);
sweep.unref();

route(app, 'post', '/api/auth/login', async (req, res) => {
  const { username = '', password = '', remember = false } = req.body || {};
  if (typeof remember !== 'boolean') return bad(res,'خيار تذكّر الدخول غير صحيح');
  if (typeof username !== 'string' || typeof password !== 'string' || username.length > 30 || Buffer.byteLength(password) > 72) {
    return bad(res, 'بيانات الدخول غير صحيحة');
  }
  const key = req.ip + '|' + username.trim().toLowerCase();
  const f = fails.get(key);
  const locked = f && f.t > Date.now();
  if (locked && f.n >= 5) return bad(res, 'محاولات كثيرة، حاول بعد 15 دقيقة', 429);
  const u = await db.get('SELECT * FROM users WHERE username=? AND active=1', [username.trim()]);
  if (!u || !await bcrypt.compare(password, u.password_hash)) {
    if (!fails.has(key) && fails.size >= 10000) return bad(res, 'محاولات كثيرة، حاول لاحقًا', 429);
    fails.set(key, { n: (locked ? f.n : 0) + 1, t: Date.now() + 15 * 60000 });
    return bad(res, 'اسم المستخدم أو كلمة المرور غير صحيحة', 401);
  }
  fails.delete(key);
  await issueCookie(req, res, u, remember);
  res.json({ user: pub(u) });
});

route(app, 'post', '/api/auth/logout', async (req, res) => {
  res.clearCookie('token', cookieOptions());
  await forgetDevice(req.cookies.token);
  res.json({ ok: true });
});

async function auth(req, res, next) {
  if (deviceToken(req.cookies.token)) {
    const user = await db.get(
      'SELECT u.* FROM remembered_sessions s JOIN users u ON u.id=s.user_id ' +
      'WHERE s.token_hash=? AND s.expires_at>UTC_TIMESTAMP() AND u.active=1 AND u.session_version=s.session_version',
      [digest(req.cookies.token)]
    );
    if (!user) return bad(res, 'يلزم تسجيل الدخول', 401);
    req.user = user;
    return next();
  }
  let claims;
  try { claims = jwt.verify(req.cookies.token || '', SECRET, { algorithms: ['HS256'], issuer: ISSUER }); }
  catch { return bad(res, 'يلزم تسجيل الدخول', 401); }
  if (!validId(claims.uid) || !Number.isSafeInteger(claims.sv)) return bad(res, 'يلزم تسجيل الدخول', 401);
  const u = await db.get('SELECT * FROM users WHERE id=? AND active=1', [claims.uid]);
  if (!u || u.session_version !== claims.sv) return bad(res, 'يلزم تسجيل الدخول', 401);
  req.user = u;
  next();
}
const adminOnly = (req, res, next) => req.user.role === 'admin' ? next() : bad(res, 'هذه الصلاحية للمدير فقط', 403);

route(app, 'get', '/api/auth/me', auth, (req, res) => res.json({ user: pub(req.user) }));
route(app, 'post', '/api/auth/password', auth, async (req, res) => {
  const { current = '', next = '' } = req.body || {};
  if (typeof current !== 'string' || Buffer.byteLength(current) > 72 || !await bcrypt.compare(current, req.user.password_hash)) {
    return bad(res, 'كلمة المرور الحالية غير صحيحة');
  }
  if (!validPassword(next)) return bad(res, 'كلمة المرور الجديدة غير صالحة');
  const hash = await bcrypt.hash(next, 12);
  const result = await db.run('UPDATE users SET password_hash=?,session_version=session_version+1 WHERE id=? AND password_hash=? AND session_version=? AND active=1',
    [hash, req.user.id, req.user.password_hash, req.user.session_version]);
  if (result.affectedRows !== 1) return bad(res, 'تغيرت الجلسة، سجل الدخول مجددًا', 409);
  await issueCookie(req, res, { ...req.user, session_version: req.user.session_version + 1 },
    deviceToken(req.cookies.token));
  res.json({ ok: true });
});

const number = value => Number(value ?? 0);
const minor = value => Math.round(number(value) * 100);
const money = cents => cents / 100;
const { sharedPayer, normalize } = require('./payer-accounts');
const transactionSelect = 'SELECT t.id,t.type,t.amount,t.date,t.category,t.note,t.status,t.cancel_reason,t.payer_id,p.name AS payer_name FROM transactions t JOIN payers p ON p.id=t.payer_id';
const amounts = rows => rows.map(row => ({ ...row, amount: number(row.amount) }));

async function summary(q, publicOnly = false, restrictAudit = false) {
  const opening = minor(await getS('opening_balance', q));
  const totals = await q.all("SELECT type,SUM(amount) AS total,COUNT(*) AS count FROM transactions WHERE status='active' GROUP BY type");
  const income = minor(totals.find(row => row.type === 'income')?.total);
  const expense = minor(totals.find(row => row.type === 'expense')?.total);
  const count = totals.reduce((sum, row) => sum + Number(row.count), 0);
  const months = await q.all("SELECT DATE_FORMAT(date,'%Y-%m') AS month, SUM(CASE WHEN type='income' THEN amount ELSE 0 END) AS income, SUM(CASE WHEN type='expense' THEN amount ELSE 0 END) AS expense FROM transactions WHERE status='active' GROUP BY DATE_FORMAT(date,'%Y-%m') ORDER BY month");
  let balance = opening;
  const monthly = months.map(row => {
    balance += minor(row.income) - minor(row.expense);
    return { month: row.month, income: number(row.income), expense: number(row.expense), balance: money(balance) };
  });
  const entries = await q.all(
    `SELECT t.type,t.amount,t.date,t.category,b.department,p.name,p.account_code${publicOnly ? '' : ',t.note'}
     FROM transactions t JOIN payers p ON p.id=t.payer_id
     LEFT JOIN building_transfers b ON b.transaction_id=t.id
     WHERE t.status='active' ORDER BY t.date DESC,t.id DESC`
  );
  const buckets = { water:{income:0,expense:0}, services:{income:0,expense:0}, other:{income:0,expense:0} };
  for (const t of entries) {
    const key = t.category === 'مياه' ? 'water' : t.category === 'خدمات' ? 'services' : 'other';
    buckets[key][t.type] += minor(t.amount);
  }
  for (const [key,v] of Object.entries(buckets)) {
    // The opening balance and legacy categories do not belong to either fund.
    if (key !== 'other') v.net = money(v.income - v.expense);
    v.income = money(v.income);
    v.expense = money(v.expense);
  }
  const categories = [
    {name:'مياه',value:buckets.water.expense},
    {name:'خدمات',value:buckets.services.expense},
    {name:'غير مصنّف',value:buckets.other.expense},
  ].filter(row => row.value > 0).sort((a,b) => b.value-a.value);
  const movements = entries.map(t => ({
    date: t.date, type: t.type, amount: number(t.amount),
    category: cashCategory(t.category),
    payer: publicOnly ? sharedPayer(t.account_code, t.name) : t.name,
    source: ({services:'تسليم الخدمات',water_internal:'تسليم المياه الداخلية',water_external:'تسليم المياه الخارجية'})[t.department] || 'حركة يدوية',
    ...(!publicOnly && t.note ? {note: t.note} : {})
  }));
  if (publicOnly) {
    const updated = await q.get("SELECT MAX(created_at) AS at FROM audit_log WHERE action IN ('add','edit','cancel','settings','building_transfer_decision')");
    return {
      building: await getS('building', q), updatedAt: updated.at, opening: money(opening), buckets,
      income: money(income), expense: money(expense), balance: money(opening+income-expense), count, monthly,
      categories,
      movements, officer:'', payers:[], recent:[], audit:[]
    };
  }
  const payers = (await q.all("SELECT p.id,p.name,p.duty,p.account_code,COUNT(t.id) AS entries,COALESCE(SUM(CASE WHEN t.type='income' THEN t.amount ELSE 0 END),0) AS received,COALESCE(SUM(CASE WHEN t.type='expense' THEN t.amount ELSE 0 END),0) AS spent FROM payers p LEFT JOIN transactions t ON t.payer_id=p.id AND t.status='active' GROUP BY p.id,p.name,p.duty,p.account_code HAVING COALESCE(p.account_code,'') <> 'karim_review' OR COUNT(t.id)>0 ORDER BY p.id"))
    .map(row => ({ ...row, received: number(row.received), spent: number(row.spent) }));
  // Private debt records and deletion receipts never appear in the dashboard.
  const visibleAudit = restrictAudit
    ? "a.action IN ('add','edit','cancel','payer','settings')"
    : "a.action NOT IN ('debt_deleted','deduction_deleted','debt_increased','increase_deleted')";
  const audit = await q.all('SELECT a.id,a.action,a.details,u.name AS author,a.created_at AS at ' +
    'FROM audit_log a LEFT JOIN users u ON u.id=a.user_id WHERE ' + visibleAudit + ' ORDER BY a.id DESC LIMIT 15');
  const recent = amounts(await q.all(transactionSelect + ' ORDER BY t.date DESC,t.id DESC LIMIT 40'));
  return {
    building: await getS('building', q), officer: await getS('officer', q), updatedAt: audit[0]?.at || null,
    opening: money(opening), income: money(income), expense: money(expense), balance: money(opening + income - expense), count,
    monthly, categories, payers, movements, recent, audit, buckets, auditGroups: restrictAudit ? undefined : await logs(q)
  };
}
route(app, 'get', '/api/public/:token', async (req, res) => {
  res.set('X-Robots-Tag', 'noindex');
  const data = await db.transaction(async q => {
    if (req.params.token !== await getS('share_token', q)) throw new HttpError(404, 'الرابط غير صالح');
    return summary(q,true);
  });
  res.json(data);
});

require('./council').register({ app, route, db, getS, HttpError });
const admin = express.Router();
admin.use(safe(auth));
admin.use((req,res,next)=>['admin','editor','finance'].includes(req.user.role)?next():bad(res,'غير مصرح لهذا القسم',403));

route(admin, 'get', '/summary', async (req, res) => {
  res.json(await db.transaction(async q => ({ ...await summary(q,false,req.user.role==='editor'), token: await getS('share_token', q) })));
});
route(admin, 'get', '/payers', async (req, res) => res.json({ payers: await db.all("SELECT id,name,duty,account_code FROM payers WHERE COALESCE(account_code,'') <> 'karim_review' ORDER BY account_code IS NULL,id") }));
route(admin, 'post', '/payers', adminOnly, async (req, res) => {
  const { name, duty } = req.body || {};
  if (typeof name !== 'string' || typeof duty !== 'string' || !name.trim() || !duty.trim() || name.trim().length > 60 || duty.trim().length > 60) {
    return bad(res, 'اكتب الاسم والمهمة (حتى 60 حرفًا)');
  }
  const result = await db.transaction(async q => {
    const result = await q.run('INSERT INTO payers(name,duty) VALUES(?,?)', [name.trim(), duty.trim()]);
    await log(req.user.id, 'payer', 'أُضيف مسؤول دفع: ' + name.trim() + ' (' + duty.trim() + ')', q);
    return result;
  });
  res.status(201).json({ ok: true, id: result.insertId });
});
const transactionDetails = 'SELECT t.id,t.type,t.amount,t.date,t.category,t.note,t.status,t.cancel_reason,t.payer_id,p.name AS payer_name,p.account_code,u.name AS created_by_name,bt.id AS transfer_id,o.original_category FROM transactions t LEFT JOIN transaction_origins o ON o.transaction_id=t.id LEFT JOIN building_transfers bt ON bt.transaction_id=t.id JOIN payers p ON p.id=t.payer_id LEFT JOIN users u ON u.id=t.created_by';
route(admin, 'get', '/transactions', async (req, res) => {
  const {before_date:date,before_id:id} = req.query;
  const next = date!==undefined || id!==undefined;
  if(next && (!validDate(date)||!validId(id)))return bad(res,'مؤشر صفحة غير صحيح');
  const filters = [];
  if (req.query.uncategorized === '1') filters.push("BINARY t.category NOT IN ('مياه','خدمات') AND t.status='active'");
  if (req.query.review === '1') filters.push("p.account_code='karim_review' AND t.status='active'");
  if (next) filters.push('(t.date<? OR (t.date=? AND t.id<?))');
  const rows=await db.all(transactionDetails+(filters.length?' WHERE '+filters.join(' AND '):'')+
    ' ORDER BY t.date DESC,t.id DESC LIMIT 501',next?[date,date,Number(id)]:[]);
  const pending = await db.get("SELECT 1 AS found FROM transactions t JOIN payers p ON p.id=t.payer_id WHERE p.account_code='karim_review' AND t.status='active' LIMIT 1");
  const uncategorized = await db.get("SELECT COUNT(*) AS n FROM transactions WHERE status='active' AND BINARY category NOT IN ('مياه','خدمات')");
  res.json({list:amounts(rows.slice(0,500)),hasMore:rows.length>500,hasReview:!!pending,uncategorized:Number(uncategorized.n)});
});
route(admin, 'get', '/reports/transactions', async (req,res) => {
  if(!['finance','admin'].includes(req.user.role))return bad(res,'للمدير والمسؤول المالي فقط',403);
  await require('./reports').financial(req,res,(status,message)=>{throw new HttpError(status,message)});
});
route(admin, 'get', '/transactions.xlsx', async (req,res)=>{
  if(!['finance','admin'].includes(req.user.role))return bad(res,'للمدير والمسؤول المالي فقط',403);
  const list=await db.all(transactionDetails+' ORDER BY t.date DESC,t.id DESC');
  require('./xlsx').download(res,'transactions','الحركات المالية',[
    ['رقم الحركة','التاريخ','النوع','المبلغ','البند','مسؤول الدفع','الملاحظات','الحالة','سبب الإلغاء','المدخل','رقم التسليم','البند الأصلي'],
    ...list.map(t=>[t.id,t.date,t.type==='income'?'مدخول':'مصروف',Number(t.amount),t.category,t.payer_name,t.note,
      t.status==='active'?'فعّالة':'ملغاة',t.cancel_reason,t.created_by_name,t.transfer_id,t.original_category ?? t.category])
  ]);
});
route(admin, 'post', '/transactions', async (req, res) => {
  const b = req.body || {};
  if (!validAmount(b.amount)) return bad(res, 'المبلغ غير صحيح');
  const amount = Math.round(Number(b.amount) * 100) / 100;
  if (!['income','expense'].includes(b.type)) return bad(res, 'نوع الحركة غير صحيح');
  if (!validDate(b.date)) return bad(res, 'التاريخ غير صحيح');
  if (!validId(b.payer_id)) return bad(res, 'اختر مسؤول الدفع');
  if (!validCategory(b.category)) return bad(res, 'اختر مياه أو خدمات');
  if (b.note != null && (typeof b.note !== 'string' || b.note.trim().length > 200)) return bad(res, 'الملاحظة غير صالحة');
  const category = b.category.trim();
  const note = b.note?.trim() || null;
  const key = b.request_id;
  if (typeof key !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(key)) return bad(res, 'معرف الطلب غير صحيح');
  const hash = crypto.createHash('sha256').update(JSON.stringify([b.type,amount.toFixed(2),b.date,Number(b.payer_id),category,note])).digest('hex');
  const result = await db.transaction(async q => {
    await q.run('INSERT INTO transaction_requests(user_id,request_key,payload_hash) VALUES(?,?,?) ON DUPLICATE KEY UPDATE request_key=request_key', [req.user.id,key,hash]);
    const prior = await q.get('SELECT payload_hash,transaction_id FROM transaction_requests WHERE user_id=? AND request_key=? FOR UPDATE',[req.user.id,key]);
    if (prior.payload_hash !== hash) throw new HttpError(409,'معرف الطلب مستخدم لبيانات مختلفة');
    if (prior.transaction_id) return {insertId:prior.transaction_id,replayed:true};
    const payer = await q.get("SELECT id,name,account_code FROM payers WHERE id=? AND COALESCE(account_code,'') <> 'karim_review'", [Number(b.payer_id)]);
    if (!payer) throw new HttpError(400, 'اختر مسؤول الدفع');
    if (categoryFor(payer.account_code) && categoryFor(payer.account_code) !== category) throw new HttpError(400,'اختر حساب أبو كريم المطابق للبند');
    const result = await q.run('INSERT INTO transactions(type,amount,date,payer_id,category,note,created_by) VALUES(?,?,?,?,?,?,?)',
      [b.type, amount.toFixed(2), b.date, payer.id, category, note, req.user.id]);
    await q.run('INSERT INTO transaction_origins(transaction_id,original_category,author_role) VALUES(?,?,?)',
      [result.insertId,category,req.user.role]);
    await log(req.user.id, 'add', 'أُضيف ' + (b.type === 'income' ? 'مدخول' : 'مصروف') + ' ' + fmt(amount) + ' ₪ — ' + (note || category) + ' — ' + payer.name, q, [payer.id]);
    await q.run('UPDATE transaction_requests SET transaction_id=? WHERE user_id=? AND request_key=?',[result.insertId,req.user.id,key]);
    return result;
  });
  res.status(result.replayed ? 200 : 201).json({ id: result.insertId });
});
// Reclassify a historical entry without touching the original label, money or other fields.
async function classifyEntry(req,res) {
  if (!['admin','finance'].includes(req.user.role)) return bad(res,'للمدير والمسؤول المالي فقط',403);
  const {payer_id,expected_payer,category,expected_category} = req.body || {};
  const byAccount = req.path.endsWith('/account');
  if (![req.params.id,expected_payer].every(validId) || (byAccount ? !validId(payer_id) : !validCategory(category)))
    return bad(res,'اختر مياه أو خدمات');
  await db.write(async q => {
    const t = await q.get(`SELECT t.id,t.status,t.category,t.payer_id,p.account_code,p.name
      FROM transactions t JOIN payers p ON p.id=t.payer_id WHERE t.id=? FOR UPDATE`,[Number(req.params.id)]);
    if (!t || t.status !== 'active' || t.payer_id !== Number(expected_payer) ||
        ((!byAccount || expected_category !== undefined) && t.category !== expected_category))
      throw new HttpError(409,'تغيّرت الحركة، حدّث القائمة');
    let target = {id:t.payer_id,name:t.name};
    let next = category;
    if (byAccount) {
      if (!t.account_code) throw new HttpError(409,'الحساب غير قابل للنقل');
      target = await q.get("SELECT id,name,account_code FROM payers WHERE id=? AND account_code IN ('karim_services','karim_water')",[Number(payer_id)]);
      if (!target) throw new HttpError(400,'اختر حسابًا صحيحًا');
      next = categoryFor(target.account_code);
    } else if (t.account_code) {
      target = await q.get('SELECT id,name FROM payers WHERE account_code=?',
        [category === 'مياه' ? 'karim_water' : 'karim_services']);
      if (!target) throw new HttpError(409,'حساب أبو كريم غير موجود');
    }
    if (target.id === t.payer_id && t.category === next) return;
    await q.run('UPDATE transactions SET payer_id=?,category=? WHERE id=?',[target.id,next,t.id]);
    await log(req.user.id,'edit','تصنيف الحركة #'+t.id+' من '+t.name+' ('+t.category+') إلى '+target.name+' ('+next+')',q,[target.id]);
  });
  res.json({ok:true});
}
route(admin,'patch','/transactions/:id/account',classifyEntry);
route(admin,'patch','/transactions/:id/category',classifyEntry);
route(admin, 'patch', '/transactions/:id', async (req, res) => {
  if (!validId(req.params.id)) return bad(res, 'معرف غير صحيح');
  const b = req.body || {};
  if (!validAmount(b.amount)) return bad(res, 'المبلغ غير صحيح');
  if (!['income','expense'].includes(b.type)) return bad(res, 'نوع الحركة غير صحيح');
  if (!validDate(b.date)) return bad(res, 'التاريخ غير صحيح');
  if (!validId(b.payer_id)) return bad(res, 'اختر مسؤول الدفع');
  if (!validCategory(b.category)) return bad(res, 'اختر مياه أو خدمات');
  if (b.note != null && (typeof b.note !== 'string' || b.note.trim().length > 200)) return bad(res, 'الملاحظة غير صالحة');
  const fields = { type:b.type, amount:Number(b.amount).toFixed(2), date:b.date, payer_id:Number(b.payer_id), category:b.category.trim(), note:b.note?.trim() || null };
  const id = Number(req.params.id);
  await db.transaction(async q => {
    const old = await q.get('SELECT * FROM transactions WHERE id=? FOR UPDATE',[id]);
    if (!old) throw new HttpError(404,'الحركة غير موجودة');
    if (await q.get('SELECT id FROM building_transfers WHERE transaction_id=?',[id])) throw new HttpError(409,'حركة تسليم معتمدة لا تعدل مباشرة');
    if (old.status !== 'active') throw new HttpError(409,'لا يمكن تعديل حركة ملغاة');
    const original = await q.get('SELECT account_code FROM payers WHERE id=?',[old.payer_id]);
    if (original.account_code === 'karim_review') throw new HttpError(409,'يجب تصنيف الحركة أولًا بواسطة المدير أو المالي');
    const payer = await q.get("SELECT id,name,account_code FROM payers WHERE id=? AND COALESCE(account_code,'') <> 'karim_review'",[fields.payer_id]);
    if (!payer) throw new HttpError(400,'اختر مسؤول الدفع');
    if (categoryFor(payer.account_code) && categoryFor(payer.account_code) !== b.category) throw new HttpError(400,'اختر حساب أبو كريم المطابق للبند');
    if (!validCategory(old.category) && req.user.role === 'editor')
      throw new HttpError(403,'تصنيف الحركات القديمة للمدير أو المالي');
    if (b.expected && Object.keys(fields).some(k => String(old[k] ?? '') !== String(b.expected[k] ?? '')))
      throw new HttpError(409,'تغيّرت الحركة. حدّث القائمة وراجع التعديل.');
    const previous = Object.fromEntries(Object.keys(fields).map(k=>[k,old[k]]));
    if (Object.keys(fields).every(k=>previous[k]===fields[k])) return;
    await q.run('UPDATE transactions SET type=?,amount=?,date=?,payer_id=?,category=?,note=? WHERE id=?',[fields.type,fields.amount,fields.date,fields.payer_id,fields.category,fields.note,id]);
    const describe = v => (v.type==='income'?'مدخول':'مصروف')+' '+v.amount+' ₪، '+v.date+'، مسؤول #'+v.payer_id+'، '+v.category+'، '+(v.note||'بدون ملاحظة');
    await log(req.user.id,'edit','تعديل حركة #'+id+' — قبل: '+describe(previous)+' — بعد: '+describe(fields),q,[old.payer_id,fields.payer_id]);
  });
  res.json({ok:true,id});
});
route(admin, 'post', '/transactions/:id/cancel', async (req, res) => {
  if (!validId(req.params.id)) return bad(res, 'معرف غير صحيح');
  const reason = req.body?.reason;
  if (typeof reason !== 'string' || reason.trim().length < 3 || reason.trim().length > 200) return bad(res, 'اكتب سبب الإلغاء');
  await db.transaction(async q => {
    const t = await q.get('SELECT * FROM transactions WHERE id=? FOR UPDATE', [Number(req.params.id)]);
    if (!t) throw new HttpError(404, 'الحركة غير موجودة');
    if (await q.get('SELECT id FROM building_transfers WHERE transaction_id=?',[t.id])) throw new HttpError(409,'حركة تسليم معتمدة لا تلغى مباشرة');
    if (req.user.role === 'editor' && await q.get("SELECT id FROM payers WHERE id=? AND account_code='karim_review'",[t.payer_id]))
      throw new HttpError(403,'الحركة بانتظار مراجعة المدير أو المالي');
    if (t.status === 'cancelled') throw new HttpError(400, 'الحركة ملغاة مسبقًا');
    await q.run("UPDATE transactions SET status='cancelled',cancel_reason=? WHERE id=?", [reason.trim(), t.id]);
    await log(req.user.id, 'cancel', 'أُلغيت حركة ' + fmt(t.amount) + ' ₪ (' + (t.note || t.category) + ') — السبب: ' + reason.trim(), q, [t.payer_id]);
  });
  res.json({ ok: true });
});
const protectedUser = 'لهذا الحساب سجلات أو بيانات باسمه. يمكن تعطيله فقط.';
async function checkUsers(q, id) {
  // These references include cancelled and reversed records. The log also covers
  // readings, family changes and other writes that have no separate author column.
  const users = await q.all(`SELECT u.id,u.username,u.name,u.role,u.active,u.created_at,
    (EXISTS(SELECT 1 FROM audit_log WHERE user_id=u.id)
     OR EXISTS(SELECT 1 FROM transactions WHERE created_by=u.id)
     OR EXISTS(SELECT 1 FROM transaction_requests WHERE user_id=u.id)
     OR EXISTS(SELECT 1 FROM building_payments WHERE created_by=u.id)
     OR EXISTS(SELECT 1 FROM building_transfers WHERE created_by=u.id OR accepted_by=u.id)
     OR EXISTS(SELECT 1 FROM building_adjustments WHERE created_by=u.id)
     OR EXISTS(SELECT 1 FROM building_payment_reversals WHERE created_by=u.id)
     OR EXISTS(SELECT 1 FROM building_imports WHERE created_by=u.id)
     OR EXISTS(SELECT 1 FROM building_debts WHERE created_by=u.id)
     OR EXISTS(SELECT 1 FROM building_debt_deductions WHERE created_by=u.id)
     OR EXISTS(SELECT 1 FROM news_posts WHERE created_by=u.id OR updated_by=u.id)) AS linked
    FROM users u` + (id ? ' WHERE u.id=?' : ' ORDER BY u.id'), id ? [id] : []);
  // Legacy payer identities are separate from logins. Also protect the named
  // recipient of a movement recorded by another user, including both Karim funds.
  const payers = await q.all(`SELECT p.name,p.account_code FROM payers p
    WHERE EXISTS(SELECT 1 FROM transactions WHERE payer_id=p.id)
       OR EXISTS(SELECT 1 FROM building_departments b WHERE b.payer_id=p.id AND (
         EXISTS(SELECT 1 FROM building_periods WHERE department=b.code)
         OR EXISTS(SELECT 1 FROM building_subscriptions WHERE department=b.code)
         OR EXISTS(SELECT 1 FROM building_transfers WHERE department=b.code)))`);
  const key = name => normalize(name).toLowerCase();
  const named = new Set(payers.map(p => key(p.name)).filter(Boolean));
  if (payers.some(p => p.account_code)) named.add(key('أبو كريم الشرفا'));
  return users.map(({linked,...u}) => ({
    ...u, can_delete: !u.active && !linked && !named.has(key(u.name))
  }));
}
route(admin, 'get', '/users', adminOnly, async (req, res) =>
  res.json({ users: await db.transaction(q => checkUsers(q)) }));
route(admin, 'post', '/users', adminOnly, async (req, res) => {
  const { username = '', name = '', password = '', role = 'editor' } = req.body || {};
  if (typeof username !== 'string' || !/^[a-z0-9_.-]{3,30}$/i.test(username)) return bad(res, 'اسم المستخدم: 3-30 حرفًا إنجليزيًا أو أرقام');
  if (typeof name !== 'string' || !name.trim() || name.trim().length > 60) return bad(res, 'اكتب الاسم');
  if (!validPassword(password)) return bad(res, 'كلمة المرور غير صالحة');
  if (!['admin','editor','finance','water_internal','water_external','services'].includes(role)) return bad(res, 'صلاحية غير صحيحة');
  const hash = await bcrypt.hash(password, 12);
  await db.transaction(async q => {
    if (await q.get('SELECT id FROM users WHERE username=?', [username])) throw new HttpError(409, 'اسم المستخدم مستخدم مسبقًا');
    await q.run('INSERT INTO users(username,name,password_hash,role) VALUES(?,?,?,?)', [username, name.trim(), hash, role]);
    await log(req.user.id, 'user', 'أُضيف مستخدم جديد: ' + name.trim(), q);
  });
  res.status(201).json({ ok: true });
});
route(admin, 'patch', '/users/:id', adminOnly, async (req, res) => {
  if (!validId(req.params.id)) return bad(res, 'معرف غير صحيح');
  const id = Number(req.params.id);
  const { active, password, role } = req.body || {};
  if (role !== undefined && (!['admin','editor','finance','water_internal','water_external','services'].includes(role) || id === req.user.id)) return bad(res,'صلاحية غير صحيحة');
  if (active === undefined && password === undefined && role === undefined) return bad(res, 'لا توجد بيانات للتحديث');
  if (active !== undefined && typeof active !== 'boolean') return bad(res, 'حالة المستخدم غير صحيحة');
  if (password !== undefined && !validPassword(password)) return bad(res, 'كلمة المرور غير صالحة');
  if (active === false && id === req.user.id) return bad(res, 'لا يمكنك تعطيل حسابك');
  const hash = password === undefined ? null : await bcrypt.hash(password, 12);
  await db.transaction(async q => {
    // Two administrators may try to disable each other concurrently.
    const admins = await q.all("SELECT id FROM users WHERE active=1 AND role='admin' ORDER BY id FOR UPDATE");
    if(!admins.some(u=>u.id===req.user.id)) throw new HttpError(403,'هذه الصلاحية للمدير فقط');
    const user = await q.get('SELECT id,name,active FROM users WHERE id=? FOR UPDATE', [id]);
    if (!user) throw new HttpError(404, 'المستخدم غير موجود');
    if (typeof active === 'boolean' && Number(active) !== user.active) {
      await q.run('UPDATE users SET active=?,session_version=session_version+1 WHERE id=?', [Number(active), id]);
      await log(req.user.id, 'user', (active ? 'فُعّل' : 'عُطّل') + ' حساب المستخدم: ' + user.name, q);
    }
    if (role !== undefined) {
      await q.run('UPDATE users SET role=?,session_version=session_version+1 WHERE id=?',[role,id]);
      await log(req.user.id,'user','تعديل صلاحية '+user.name,q);
    }
    if (hash) {
      await q.run('UPDATE users SET password_hash=?,session_version=session_version+1 WHERE id=?', [hash, id]);
      await log(req.user.id, 'user', 'أُعيد تعيين كلمة مرور: ' + user.name, q);
    }
  });
  res.json({ ok: true });
});
route(admin, 'delete', '/users/:id', adminOnly, async (req, res) => {
  if (!validId(req.params.id)) return bad(res, 'معرف غير صحيح');
  const id = Number(req.params.id);
  if (id === req.user.id) return bad(res, 'لا يمكنك حذف حسابك');
  if (req.body?.confirm !== true || typeof req.body.username !== 'string')
    return bad(res, 'أكّد حذف الحساب أولًا');
  await db.transaction(async q => {
    // Take locks in the same order as activation and role changes.
    const admins = await q.all("SELECT id FROM users WHERE active=1 AND role='admin' ORDER BY id FOR UPDATE");
    if (!admins.some(u => u.id === req.user.id)) throw new HttpError(403, 'هذه الصلاحية للمدير فقط');
    const user = await q.get('SELECT id,name,username,active FROM users WHERE id=? FOR UPDATE', [id]);
    if (!user) throw new HttpError(404, 'المستخدم غير موجود');
    if (user.active) throw new HttpError(409, 'عطّل الحساب قبل حذفه');
    if (user.username !== req.body.username) throw new HttpError(409, 'تغيّر الحساب، حدّث الصفحة');
    const [checked] = await checkUsers(q, id);
    if (!checked.can_delete) throw new HttpError(409, protectedUser);
    try {
      await q.run('DELETE FROM users WHERE id=? AND active=0', [id]);
    } catch (error) {
      // A concurrent reference or a foreign key added in a later migration also blocks deletion.
      if (error.code === 'ER_ROW_IS_REFERENCED_2') throw new HttpError(409, protectedUser);
      throw error;
    }
    await log(req.user.id, 'user', 'حُذف حساب المستخدم ' + user.name + ' (#' + id + ')', q);
  });
  res.json({ ok: true });
});
route(admin, 'get', '/settings', async (req, res) => {
  res.json(await db.transaction(async q => ({
    building: await getS('building', q), officer: await getS('officer', q),
    opening: number(await getS('opening_balance', q)), token: await getS('share_token', q)
  })));
});
route(admin, 'put', '/settings', adminOnly, async (req, res) => {
  const { building, officer = '', opening } = req.body || {};
  if (typeof building !== 'string' || !building.trim() || building.trim().length > 60) return bad(res, 'اكتب اسم العمارة');
  if (typeof officer !== 'string' || officer.trim().length > 60) return bad(res, 'اسم المسؤول غير صحيح');
  if (typeof opening !== 'number' || !Number.isFinite(opening) || Math.abs(opening) > 1e9 || Math.abs(opening * 100 - Math.round(opening * 100)) > 1e-5) return bad(res, 'الرصيد الافتتاحي غير صحيح');
  await db.transaction(async q => {
    await setS('building', building.trim(), q);
    await setS('officer', officer.trim(), q);
    await setS('opening_balance', opening.toFixed(2), q);
    await log(req.user.id, 'settings', 'تم تحديث إعدادات اللوحة', q);
  });
  res.json({ ok: true });
});
route(admin, 'post', '/share/regenerate', adminOnly, async (req, res) => {
  const token = crypto.randomBytes(18).toString('base64url');
  await db.transaction(async q => {
    await setS('share_token', token, q);
    await log(req.user.id, 'share', 'تم إنشاء رابط جديد لصفحة الأعضاء', q);
  });
  res.json({ token });
});
route(admin, 'get', '/integrity', adminOnly, async (req, res) => {
  const {inspect} = require('./integrity');
  const report = await db.withConnection(async c => {
    await c.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
    await c.query('START TRANSACTION READ ONLY');
    try { return await inspect(c); } finally { await c.rollback(); }
  });
  // Only aggregate results leave the server.
  res.json({
    checks:report.checks, disabled:report.disabled.length, relations:report.relations,
    badLinks:report.badLinks.length, violations:report.violations.length,
    collation:report.collation.length, review:report.review,
  });
});
route(admin, 'get', '/backup', adminOnly, async (req, res) => {
  const snapshot = await db.snapshot();
  res.attachment('alfarouq-' + new Date().toISOString().slice(0,10) + '.json').json(snapshot);
});
require('./debts')({ admin, adminOnly, route, db, HttpError });
require('./news')({ app, admin, route, db, log, HttpError });
app.use('/api/admin', admin);
app.use('/api/building', require('./building')({auth,safe,HttpError,log}));
async function health(req, res) {
  let connected = false;
  try {
    await db.health();
    connected = true;
    await db.init();
    await db.verifySchema();
    res.json({ status: 'ok', database: 'mysql', connected: true, schemaReady: true });
  } catch (err) {
    console.error('Database readiness failed:', err.code || err.message);
    res.status(503).json({ status: 'unavailable', database: 'mysql', connected, schemaReady: false });
  }
}
route(app, 'get', '/health', health);
route(app, 'get', '/api/health', health);
route(app, 'get', '/', async (req, res) => {
  try { await db.health(); await db.init(); await db.verifySchema(); res.type('text').send('alfarouq-api OK'); }
  catch { res.status(503).type('text').send('alfarouq-api database unavailable'); }
});
app.use('/api', (req, res) => bad(res, 'غير موجود', 404));
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  if (err instanceof HttpError) return bad(res, err.message, err.status);
  if (err.type === 'entity.parse.failed') return bad(res, 'بيانات JSON غير صحيحة', 400);
  if (err.type === 'entity.too.large') return bad(res, 'حجم الطلب كبير', 413);
  if (err.code === 'ER_LOCK_DEADLOCK' || err.code === 'ER_LOCK_WAIT_TIMEOUT') return bad(res,'تغيرت البيانات، أعد المحاولة',409);
  if (err.code === 'ER_DUP_ENTRY') return bad(res, 'البيانات موجودة مسبقًا', 409);
  console.error('API error:', err.code || err.name || 'Error');
  bad(res, 'خطأ في الخادم', 500);
});
if (require.main === module) {
  db.init().then(() => {
    const port = Number(process.env.PORT || 4000);
    const server = app.listen(port, process.env.NODE_ENV === 'test' ? '127.0.0.1' : undefined, () => console.log('API listening on ' + port + ' (MySQL)'));
    let closing = false;
    const stop = () => {
      if (closing) return;
      closing = true;
      server.close(() => db.close().then(() => process.exit(0), () => process.exit(1)));
      setTimeout(() => process.exit(1), 15000).unref();
    };
    process.on('SIGTERM', stop);
    process.on('SIGINT', stop);
  }).catch(async err => {
    console.error('Database startup failed:', err.code || err.message);
    await db.close().catch(() => {});
    process.exitCode = 1;
  });
}
module.exports = app;
