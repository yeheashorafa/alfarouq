const { DatabaseSync } = require('node:sqlite'); // مدمجة في Node 22 — لا تحتاج تثبيت
const bcrypt = require('bcryptjs');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

const dir = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
fs.mkdirSync(dir, { recursive: true });
const db = new DatabaseSync(path.join(dir, 'alfarouq.db'));
db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');

db.exec(`
CREATE TABLE IF NOT EXISTS users(
  id INTEGER PRIMARY KEY,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'editor' CHECK(role IN ('admin','editor')),
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
CREATE TABLE IF NOT EXISTS payers(
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  duty TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS transactions(
  id INTEGER PRIMARY KEY,
  type TEXT NOT NULL CHECK(type IN ('income','expense')),
  amount REAL NOT NULL CHECK(amount > 0),
  date TEXT NOT NULL,
  payer_id INTEGER NOT NULL REFERENCES payers(id),
  category TEXT NOT NULL,
  note TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','cancelled')),
  cancel_reason TEXT,
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
CREATE TABLE IF NOT EXISTS audit_log(
  id INTEGER PRIMARY KEY,
  user_id INTEGER,
  action TEXT NOT NULL,
  details TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_tx_date ON transactions(date);
CREATE INDEX IF NOT EXISTS idx_tx_payer ON transactions(payer_id);
CREATE INDEX IF NOT EXISTS idx_tx_status_date ON transactions(status,date);
`);

const seed = db.prepare('INSERT OR IGNORE INTO settings(key,value) VALUES(?,?)');
seed.run('share_token', crypto.randomBytes(18).toString('base64url'));
seed.run('building', 'عمارة الفاروق');
seed.run('officer', '');
seed.run('opening_balance', '0');

if (!db.prepare('SELECT 1 FROM payers LIMIT 1').get()) {
  const ins = db.prepare('INSERT INTO payers(name,duty) VALUES(?,?)');
  ins.run('أبو أدم الحلاق', 'مياه خارجي');
  ins.run('أبو العز شحادة', 'مياه داخلي');
  ins.run('أبو مصعب صبح', 'خدمات');
}

// إنشاء أول مدير من متغيرات البيئة (الاستضافة المُدارة بدون SSH)
const { ADMIN_USERNAME: au, ADMIN_NAME: an, ADMIN_PASSWORD: ap } = process.env;
if (au && an && ap && ap.length >= 8 && !db.prepare('SELECT 1 FROM users LIMIT 1').get()) {
  db.prepare("INSERT INTO users(username,name,password_hash,role) VALUES(?,?,?,'admin')").run(au, an, bcrypt.hashSync(ap, 10));
}

module.exports = db;
