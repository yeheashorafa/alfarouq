// نسخة احتياطية آمنة (تعمل والموقع شغال). تحتفظ بآخر 14 نسخة.
const fs = require('fs');
const path = require('path');
const db = require('../src/db');
const dir = path.join(process.env.DATA_DIR || path.join(__dirname, '..', 'data'), 'backups');
fs.mkdirSync(dir, { recursive: true });
const file = path.join(dir, `alfarouq-${new Date().toISOString().slice(0, 10)}.db`);
db.backup(file).then(() => {
  fs.readdirSync(dir).filter((f) => f.endsWith('.db')).sort().slice(0, -14).forEach((f) => fs.unlinkSync(path.join(dir, f)));
  console.log('تم:', file);
  process.exit(0);
}).catch((e) => { console.error(e); process.exit(1); });
