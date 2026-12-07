const fs = require('node:fs');
const path = require('node:path');
const db = require('../src/db');
const crypto = require('node:crypto');
async function main() {
  const dir = process.env.BACKUP_DIR || path.join(__dirname, '..', 'data', 'backups');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const filename = 'alfarouq-' + new Date().toISOString().replace(/[:.]/g,'-') + '-' + crypto.randomBytes(4).toString('hex') + '.json';
  const file = path.join(dir,filename);
  const snapshot = await db.snapshot();
  fs.writeFileSync(file, JSON.stringify(snapshot,null,2), { flag:'wx',mode:0o600 });
  console.log('Backup saved:', file);
}
main().catch(err => { console.error('Backup failed:', err.code || err.name); process.exitCode=1; }).finally(() => db.close());
