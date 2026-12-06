// الاستخدام: node scripts/create-admin.js <username> "<الاسم>" <password>
const bcrypt = require('bcryptjs');
const db = require('../src/db');
const [username, name, password] = process.argv.slice(2);
if (!username || !name || !password || password.length < 8) {
  console.log('الاستخدام: node scripts/create-admin.js <username> "<الاسم>" <password 8+>');
  process.exit(1);
}
const hash = bcrypt.hashSync(password, 10);
const ex = db.prepare('SELECT id FROM users WHERE username=?').get(username);
if (ex) db.prepare("UPDATE users SET name=?,password_hash=?,role='admin',active=1 WHERE id=?").run(name, hash, ex.id);
else db.prepare("INSERT INTO users(username,name,password_hash,role) VALUES(?,?,?,'admin')").run(username, name, hash);
console.log('تم إنشاء/تحديث المدير:', username);
