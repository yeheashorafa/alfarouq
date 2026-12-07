const bcrypt = require('bcryptjs');
const db = require('../src/db');
const { validPassword } = require('../src/validation');
async function main() {
  const { ADMIN_USERNAME: username, ADMIN_NAME: name, ADMIN_PASSWORD: password } = process.env;
  if (!/^[a-z0-9_.-]{3,30}$/i.test(username || '') || !name?.trim() || name.trim().length > 60 || !validPassword(password)) {
    throw new Error('Set ADMIN_USERNAME, ADMIN_NAME and ADMIN_PASSWORD in the environment');
  }
  await db.init();
  const hash = await bcrypt.hash(password, 12);
  await db.transaction(async q => {
    const ex = await q.get('SELECT id FROM users WHERE username=? FOR UPDATE', [username]);
    if (ex) await q.run("UPDATE users SET name=?,password_hash=?,role='admin',active=1,session_version=session_version+1 WHERE id=?", [name.trim(), hash, ex.id]);
    else await q.run("INSERT INTO users(username,name,password_hash,role) VALUES(?,?,?,'admin')", [username, name.trim(), hash]);
  });
  console.log('Administrator created or updated');
}
main().catch(err => { console.error('Administrator command failed:', err.code || err.message); process.exitCode = 1; }).finally(() => db.close());
