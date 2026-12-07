// نسخة احتياطية (للتشغيل اليدوي أو عبر cron). تحتفظ بآخر 14 نسخة.
const fs = require('fs');
const path = require('path');
const db = require('../src/db');
const dir = path.join(process.env.DATA_DIR || path.join(__dirname, '..', 'data'), 'backups');
fs.mkdirSync(dir, { recursive: true });
const file = path.join(dir, `alfarouq-${new Date().toISOString().slice(0, 10)}.db`);
if (fs.existsSync(file)) fs.unlinkSync(file);
db.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
fs.readdirSync(dir).filter((f) => f.endsWith('.db')).sort().slice(0, -14).forEach((f) => fs.unlinkSync(path.join(dir, f)));
console.log('تم:', file);
