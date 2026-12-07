const express = require('express');
const cookieParser = require('cookie-parser');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const db = require('./db');
const { validDate, validPassword, validId, validAmount } = require('./validation');

const SECRET = process.env.JWT_SECRET;
if (!SECRET || SECRET.length < 24) {
  console.error('JWT_SECRET مطلوب (24 حرفًا على الأقل) في ملف .env');
  process.exit(1);
}

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use((req, res, next) => {
  res.set({ 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store' });
  if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
    const origin = req.get('origin');
    const allowed = (process.env.APP_ORIGINS || 'https://alfarouq.dnine9.com').split(',').map(x => x.trim());
    if (origin && !allowed.includes(origin)) return res.status(403).json({ error: 'مصدر الطلب غير مسموح' });
    if (req.get('sec-fetch-site') === 'cross-site') return res.status(403).json({ error: 'مصدر الطلب غير مسموح' });
    if (req.is('application/x-www-form-urlencoded') || req.is('multipart/form-data') || req.is('text/plain')) return res.status(415).json({ error: 'نوع البيانات غير مدعوم' });
  }
  next();
});
app.use(express.json({ limit: '50kb' }));
app.use(cookieParser());

const getS = (k) => db.prepare('SELECT value FROM settings WHERE key=?').get(k)?.value;
const setS = (k, v) =>
  db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(k, String(v));
const log = (uid, action, details) =>
  db.prepare('INSERT INTO audit_log(user_id,action,details) VALUES(?,?,?)').run(uid, action, details);
const atomic = (fn) => {
  db.exec('BEGIN IMMEDIATE');
  try { const result = fn(); db.exec('COMMIT'); return result; }
  catch (err) { db.exec('ROLLBACK'); throw err; }
};
const fmt = (n) => Number(n).toLocaleString('en-US', { maximumFractionDigits: 2 });
const bad = (res, error, code = 400) => res.status(code).json({ error });
const pub = (u) => ({ id: u.id, username: u.username, name: u.name, role: u.role });

/* ---------- المصادقة ---------- */
const fails = new Map();
const sweep = setInterval(() => { for (const [k, v] of fails) if (v.t <= Date.now()) fails.delete(k); }, 60_000);
sweep.unref();
app.post('/api/auth/login', (req, res) => {
  const { username = '', password = '' } = req.body || {};
  if (typeof username !== 'string' || typeof password !== 'string' || username.length > 30 || Buffer.byteLength(password) > 72) return bad(res, 'بيانات الدخول غير صحيحة', 400);
  const key = req.ip + '|' + username.trim().toLowerCase();
  const f = fails.get(key);
  const locked = f && f.t > Date.now();
  if (locked && f.n >= 5) return bad(res, 'محاولات كثيرة، حاول بعد 15 دقيقة', 429);
  const u = db.prepare('SELECT * FROM users WHERE username=? AND active=1').get(String(username).trim());
  if (!u || !bcrypt.compareSync(String(password), u.password_hash)) {
    if (!fails.has(key) && fails.size >= 10000) return bad(res, 'محاولات كثيرة، حاول لاحقًا', 429);
    fails.set(key, { n: (locked ? f.n : 0) + 1, t: Date.now() + 15 * 60000 });
    return bad(res, 'اسم المستخدم أو كلمة المرور غير صحيحة', 401);
  }
  fails.delete(key);
  const token = jwt.sign({ uid: u.id }, SECRET, { algorithm: 'HS256', expiresIn: '7d' });
  res.cookie('token', token, {
    httpOnly: true, sameSite: 'lax', path: '/',
    secure: process.env.COOKIE_SECURE === 'true', maxAge: 7 * 864e5,
  });
  res.json({ user: pub(u) });
});

app.post('/api/auth/logout', (req, res) => {
  res.clearCookie('token', { path: '/', httpOnly: true, sameSite: 'lax', secure: process.env.COOKIE_SECURE === 'true' });
  res.json({ ok: true });
});

function auth(req, res, next) {
  try {
    const { uid } = jwt.verify(req.cookies.token || '', SECRET, { algorithms: ['HS256'] });
    const u = db.prepare('SELECT * FROM users WHERE id=? AND active=1').get(uid);
    if (!u) throw new Error('no user');
    req.user = u;
    next();
  } catch {
    bad(res, 'يلزم تسجيل الدخول', 401);
  }
}
const adminOnly = (req, res, next) => (req.user.role === 'admin' ? next() : bad(res, 'هذه الصلاحية للمدير فقط', 403));

app.get('/api/auth/me', auth, (req, res) => res.json({ user: pub(req.user) }));

app.post('/api/auth/password', auth, (req, res) => {
  const { current = '', next = '' } = req.body || {};
  if (typeof current !== 'string' || Buffer.byteLength(current) > 72 || !bcrypt.compareSync(current, req.user.password_hash)) return bad(res, 'كلمة المرور الحالية غير صحيحة');
  if (!validPassword(next)) return bad(res, 'كلمة المرور الجديدة يجب ألا تقل عن 8 أحرف');
  db.prepare('UPDATE users SET password_hash=? WHERE id=?').run(bcrypt.hashSync(String(next), 10), req.user.id);
  res.json({ ok: true });
});

/* ---------- الملخص المالي ---------- */
function summary() {
  const opening = Number(getS('opening_balance') || 0);
  const all = db.prepare(`
    SELECT t.id,t.type,t.amount,t.date,t.category,t.note,t.status,t.cancel_reason,t.payer_id,p.name AS payer_name
    FROM transactions t JOIN payers p ON p.id=t.payer_id
    ORDER BY t.date DESC, t.id DESC`).all();
  const act = all.filter((t) => t.status === 'active');
  const sum = (a, ty) => a.filter((t) => t.type === ty).reduce((s, t) => s + t.amount, 0);
  const income = sum(act, 'income');
  const expense = sum(act, 'expense');

  const months = Object.create(null);
  act.forEach((t) => { (months[t.date.slice(0, 7)] ??= { income: 0, expense: 0 })[t.type] += t.amount; });
  let run = opening;
  const monthly = Object.keys(months).sort().map((m) => {
    run += months[m].income - months[m].expense;
    return { month: m, income: months[m].income, expense: months[m].expense, balance: run };
  });

  const cat = Object.create(null);
  act.filter((t) => t.type === 'expense').forEach((t) => { cat[t.category] = (cat[t.category] || 0) + t.amount; });
  const categories = Object.entries(cat).map(([name, value]) => ({ name, value })).sort((a, b) => b.value - a.value);

  const payers = db.prepare('SELECT id,name,duty FROM payers ORDER BY id').all().map((p) => ({
    ...p,
    received: sum(act.filter((t) => t.payer_id === p.id), 'income'),
    spent: sum(act.filter((t) => t.payer_id === p.id), 'expense'),
  }));

  const audit = db.prepare(`
    SELECT a.id,a.action,a.details,u.name AS author,a.created_at AS at
    FROM audit_log a LEFT JOIN users u ON u.id=a.user_id
    ORDER BY a.id DESC LIMIT 15`).all();

  return {
    building: getS('building'), officer: getS('officer'), updatedAt: audit[0]?.at || null,
    opening, income, expense, balance: opening + income - expense, count: act.length,
    monthly, categories, payers, recent: all.slice(0, 40), audit,
  };
}

app.get('/api/public/:token', (req, res) => {
  res.set({ 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' });
  if (req.params.token !== getS('share_token')) return bad(res, 'الرابط غير صالح', 404);
  res.json(summary());
});

/* ---------- لوحة الإدارة ---------- */
const admin = express.Router();
admin.use(auth);

admin.get('/summary', (req, res) => res.json({ ...summary(), token: getS('share_token') }));

admin.get('/payers', (req, res) => res.json({ payers: db.prepare('SELECT id,name,duty FROM payers ORDER BY id').all() }));
admin.post('/payers', adminOnly, (req, res) => {
  const name = String(req.body?.name || '').trim().slice(0, 60);
  const duty = String(req.body?.duty || '').trim().slice(0, 60);
  if (!name || !duty) return bad(res, 'اكتب الاسم والمهمة');
  db.prepare('INSERT INTO payers(name,duty) VALUES(?,?)').run(name, duty);
  log(req.user.id, 'payer', `أُضيف مسؤول دفع: ${name} (${duty})`);
  res.status(201).json({ ok: true });
});

admin.get('/transactions', (req, res) => {
  const list = db.prepare(`
    SELECT t.id,t.type,t.amount,t.date,t.category,t.note,t.status,t.cancel_reason,t.payer_id,
           p.name AS payer_name,u.name AS created_by_name
    FROM transactions t JOIN payers p ON p.id=t.payer_id LEFT JOIN users u ON u.id=t.created_by
    ORDER BY t.date DESC, t.id DESC LIMIT 500`).all();
  res.json({ list });
});

admin.post('/transactions', (req, res) => {
  const b = req.body || {};
  if (!validAmount(b.amount)) return bad(res, 'المبلغ غير صحيح');
  const amount = Math.round(Number(b.amount) * 100) / 100;
  if (!['income', 'expense'].includes(b.type)) return bad(res, 'نوع الحركة غير صحيح');
  if (!validDate(b.date)) return bad(res, 'التاريخ غير صحيح');
  if (!validId(b.payer_id)) return bad(res, 'اختر مسؤول الدفع');
  const payer = db.prepare('SELECT * FROM payers WHERE id=?').get(Number(b.payer_id));
  if (!payer) return bad(res, 'اختر مسؤول الدفع');
  const category = String(b.category || '').trim().slice(0, 40);
  if (!category) return bad(res, 'اختر البند');
  const note = String(b.note || '').trim().slice(0, 200) || null;
  const r = atomic(() => {
  const result = db.prepare(
    'INSERT INTO transactions(type,amount,date,payer_id,category,note,created_by) VALUES(?,?,?,?,?,?,?)'
  ).run(b.type, amount, b.date, payer.id, category, note, req.user.id);
  log(req.user.id, 'add', `أُضيف ${b.type === 'income' ? 'مدخول' : 'مصروف'} ${fmt(amount)} ₪ — ${note || category} — ${payer.name}`);
  return result;
  });
  res.status(201).json({ id: Number(r.lastInsertRowid) });
});

admin.post('/transactions/:id/cancel', (req, res) => {
  if (!validId(req.params.id)) return bad(res, 'معرف غير صحيح');
  const t = db.prepare('SELECT * FROM transactions WHERE id=?').get(Number(req.params.id));
  if (!t) return bad(res, 'الحركة غير موجودة', 404);
  if (t.status === 'cancelled') return bad(res, 'الحركة ملغاة مسبقًا');
  const reason = String(req.body?.reason || '').trim().slice(0, 200);
  if (reason.length < 3) return bad(res, 'اكتب سبب الإلغاء');
  atomic(() => {
  db.prepare("UPDATE transactions SET status='cancelled', cancel_reason=? WHERE id=?").run(reason, t.id);
  log(req.user.id, 'cancel', `أُلغيت حركة ${fmt(t.amount)} ₪ (${t.note || t.category}) — السبب: ${reason}`);
  });
  res.json({ ok: true });
});

admin.get('/users', adminOnly, (req, res) =>
  res.json({ users: db.prepare('SELECT id,username,name,role,active,created_at FROM users ORDER BY id').all() }));

admin.post('/users', adminOnly, (req, res) => {
  const { username = '', name = '', password = '', role = 'editor' } = req.body || {};
  if (typeof username !== 'string' || !/^[a-z0-9_.-]{3,30}$/i.test(username)) return bad(res, 'اسم المستخدم: 3-30 حرفًا إنجليزيًا أو أرقام');
  if (typeof name !== 'string' || !name.trim() || name.length > 60) return bad(res, 'اكتب الاسم');
  if (!validPassword(password)) return bad(res, 'كلمة المرور لا تقل عن 8 أحرف');
  if (!['admin', 'editor'].includes(role)) return bad(res, 'صلاحية غير صحيحة');
  if (db.prepare('SELECT 1 FROM users WHERE username=?').get(username)) return bad(res, 'اسم المستخدم مستخدم مسبقًا');
  db.prepare('INSERT INTO users(username,name,password_hash,role) VALUES(?,?,?,?)')
    .run(username, String(name).trim(), bcrypt.hashSync(String(password), 10), role);
  log(req.user.id, 'user', `أُضيف مستخدم جديد: ${String(name).trim()}`);
  res.status(201).json({ ok: true });
});

admin.patch('/users/:id', adminOnly, (req, res) => {
  if (!validId(req.params.id)) return bad(res, 'معرف غير صحيح');
  const id = Number(req.params.id);
  const u = db.prepare('SELECT * FROM users WHERE id=?').get(id);
  if (!u) return bad(res, 'المستخدم غير موجود', 404);
  const { active, password } = req.body || {};
  if (password !== undefined && (typeof password !== 'string' || password.length < 8 || Buffer.byteLength(password) > 72)) return bad(res, 'كلمة المرور غير صالحة');
  if (active !== undefined && typeof active !== 'boolean') return bad(res, 'حالة المستخدم غير صحيحة');
  if (typeof active === 'boolean' && id === req.user.id) return bad(res, 'لا يمكنك تعطيل حسابك');
  atomic(() => {
  if (typeof active === 'boolean') {
    db.prepare('UPDATE users SET active=? WHERE id=?').run(active ? 1 : 0, id);
    log(req.user.id, 'user', `${active ? 'فُعّل' : 'عُطّل'} حساب المستخدم: ${u.name}`);
  }
  if (password !== undefined) {
    db.prepare('UPDATE users SET password_hash=? WHERE id=?').run(bcrypt.hashSync(String(password), 10), id);
    log(req.user.id, 'user', `أُعيد تعيين كلمة مرور: ${u.name}`);
  }
  });
  res.json({ ok: true });
});

admin.get('/settings', (req, res) =>
  res.json({ building: getS('building'), officer: getS('officer'), opening: Number(getS('opening_balance')), token: getS('share_token') }));

admin.put('/settings', adminOnly, (req, res) => {
  const { building, officer, opening } = req.body || {};
  const op = Number(opening);
  if (!String(building || '').trim()) return bad(res, 'اكتب اسم العمارة');
  if (!Number.isFinite(op)) return bad(res, 'الرصيد الافتتاحي غير صحيح');
  atomic(() => {
  setS('building', String(building).trim().slice(0, 60));
  setS('officer', String(officer || '').trim().slice(0, 60));
  setS('opening_balance', op);
  log(req.user.id, 'settings', 'تم تحديث إعدادات اللوحة');
  });
  res.json({ ok: true });
});

admin.post('/share/regenerate', adminOnly, (req, res) => {
  const token = crypto.randomBytes(18).toString('base64url');
  setS('share_token', token);
  log(req.user.id, 'share', 'تم إنشاء رابط جديد لصفحة الأعضاء');
  res.json({ token });
});

admin.get('/backup', adminOnly, (req, res) => {
  const tmp = path.join(os.tmpdir(), `alfarouq-${Date.now()}.db`);
  db.exec(`VACUUM INTO '${tmp.replace(/'/g, "''")}'`);
  res.download(tmp, `alfarouq-${new Date().toISOString().slice(0, 10)}.db`, () => fs.unlink(tmp, () => {}));
});

app.use('/api/admin', admin);
app.get('/', (req, res) => res.type('text').send('alfarouq-api OK'));
app.use('/api', (req, res) => bad(res, 'غير موجود', 404));
app.use((err, req, res, next) => { if (res.headersSent) return next(err); if (err.type === 'entity.parse.failed') return bad(res, 'بيانات JSON غير صحيحة', 400); if (err.type === 'entity.too.large') return bad(res, 'حجم الطلب كبير', 413); console.error(err.name || 'Error'); bad(res, 'خطأ في الخادم', 500); });

const port = Number(process.env.PORT || 4000);
if (require.main === module) app.listen(port, () => console.log(`API على المنفذ ${port}`));
module.exports = app;
