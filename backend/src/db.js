const mysql = require('mysql2/promise');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const bcrypt = require('bcryptjs');
const { validPassword } = require('./validation');

function required(key) {
  const value = process.env[key];
  if (typeof value !== 'string' || !value.length) throw new Error(key + ' is required');
  return value;
}
function integer(key, fallback, min, max) {
  const n = Number(process.env[key] || fallback);
  if (!Number.isInteger(n) || n < min || n > max) throw new Error(key + ' is invalid');
  return n;
}
const database = required('DB_NAME');
const pool = mysql.createPool({
  host: required('DB_HOST'),
  port: integer('DB_PORT', 3306, 1, 65535),
  user: required('DB_USER'),
  password: required('DB_PASSWORD'),
  database,
  charset: 'utf8mb4',
  timezone: 'Z',
  dateStrings: ['DATE'],
  waitForConnections: true,
  connectionLimit: integer('DB_CONNECTION_LIMIT', 5, 1, 20),
  queueLimit: 50,
  connectTimeout: 10000,
  multipleStatements: false,
  // RSA key retrieval is restricted to disposable loopback test databases.
  ...(process.env.NODE_ENV === 'test' && process.env.DB_LOCAL_TEST_AUTH === 'true' &&
    ['127.0.0.1','localhost','::1'].includes(process.env.DB_HOST) &&
    /^alfarouq_test_[a-f0-9]{20}$/.test(database) ? { allowPublicKeyRetrieval: true } : {}),
  ...(process.env.DB_SSL === 'true' ? {
    ssl: { rejectUnauthorized: true, ...(process.env.DB_SSL_CA ? { ca: process.env.DB_SSL_CA } : {}) }
  } : {})
});

function executor(connection) {
  return {
    async all(sql, params = []) { const [rows] = await connection.execute(sql, params); return rows; },
    async get(sql, params = []) { const [rows] = await connection.execute(sql, params); return rows[0]; },
    async run(sql, params = []) { const [result] = await connection.execute(sql, params); return result; }
  };
}
async function withConnection(fn) {
  const connection = await pool.getConnection();
  try {
    await connection.query("SET time_zone = '+00:00'");
    return await fn(connection, executor(connection));
  } finally { connection.release(); }
}
const all = (sql, params) => withConnection((_, q) => q.all(sql, params));
const get = (sql, params) => withConnection((_, q) => q.get(sql, params));
const run = (sql, params) => withConnection((_, q) => q.run(sql, params));
async function transaction(fn) {
  return withConnection(async (connection, q) => {
    await connection.beginTransaction();
    try { const result = await fn(q); await connection.commit(); return result; }
    catch (error) {
      try { await connection.rollback(); } catch { connection.destroy(); }
      throw error;
    }
  });
}

let initialization;
function init() {
  if (initialization) return initialization;
  initialization = withConnection(async (connection, q) => {
    // Serialize schema creation and initial account across concurrent application starts.
    const lock = 'alfarouq:' + crypto.createHash('sha256').update(database).digest('hex').slice(0, 48);
    const acquired = await q.get('SELECT GET_LOCK(?, 30) AS acquired', [lock]);
    if (Number(acquired?.acquired) !== 1) throw new Error('Database migration lock unavailable');
    try {
      const migration = fs.readFileSync(path.join(__dirname, '..', 'migrations', '001-initial.sql'), 'utf8');
      for (const statement of migration.split(';').map(x => x.trim()).filter(Boolean)) {
        await connection.query(statement);
      }
      await q.run('INSERT IGNORE INTO schema_migrations(version) VALUES(?)', [1]);
      await connection.query("CREATE TABLE IF NOT EXISTS transaction_requests (user_id INT UNSIGNED NOT NULL, request_key CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL, payload_hash CHAR(64) CHARACTER SET ascii NOT NULL, transaction_id INT UNSIGNED NULL, PRIMARY KEY(user_id,request_key), FOREIGN KEY(user_id) REFERENCES users(id), FOREIGN KEY(transaction_id) REFERENCES transactions(id)) ENGINE=InnoDB");
      await q.run('INSERT IGNORE INTO schema_migrations(version) VALUES(?)', [3]);
      if (!(await q.get('SELECT version FROM schema_migrations WHERE version=?',[4]))) {
        await connection.query("ALTER TABLE users MODIFY role ENUM('admin','editor','finance','water_internal','water_external','services') NOT NULL DEFAULT 'editor'");
        const sql=fs.readFileSync(path.join(__dirname,'..','migrations','004-building.sql'),'utf8');
        for(const statement of sql.split(';').map(x=>x.trim()).filter(Boolean)) await connection.query(statement);
        for(const [code,name] of [['water_internal','أبو العز شحادة'],['water_external','أبو أدم الحلاق'],['services','أبو مصعب صبح']]){
          const payer=await q.get('SELECT id FROM payers WHERE name=? ORDER BY id LIMIT 1',[name]);
          await q.run('INSERT IGNORE INTO building_departments(code,payer_id) VALUES(?,?)',[code,payer?.id ?? null]);
        }
        await q.run('INSERT INTO schema_migrations(version) VALUES(?)',[4]);
      }
      await connection.beginTransaction();
      try {
        const defaults = [
          ['share_token', crypto.randomBytes(18).toString('base64url')],
          ['building', 'عمارة الفاروق'],
          ['officer', ''],
          ['opening_balance', '0']
        ];
        for (const [key, value] of defaults) {
          await q.run('INSERT IGNORE INTO settings(`key`,value) VALUES(?,?)', [key, value]);
        }
        // Add only missing defaults; preserve existing IDs, duties and financial references.
        if (!(await q.get('SELECT version FROM schema_migrations WHERE version=?', [2]))) {
          const payers = [
            ['أبو كريم الشرفا', 'مسؤول دفع'],
            ['أبو أدم الحلاق', 'مياه خارجي'],
            ['أبو العز شحادة', 'مياه داخلي'],
            ['أبو مصعب صبح', 'خدمات']
          ];
          for (const [name, duty] of payers) {
            if (!(await q.get('SELECT id FROM payers WHERE name=? LIMIT 1', [name]))) {
              await q.run('INSERT INTO payers(name,duty) VALUES(?,?)', [name,duty]);
            }
          }
          await q.run('INSERT INTO schema_migrations(version) VALUES(?)', [2]);
        }
        if (!(await q.get('SELECT id FROM users LIMIT 1'))) {
          const username = required('ADMIN_USERNAME');
          const name = required('ADMIN_NAME').trim();
          const password = required('ADMIN_PASSWORD');
          if (!/^[a-z0-9_.-]{3,30}$/i.test(username) || !name || name.length > 60 || !validPassword(password)) {
            throw new Error('Invalid initial administrator configuration');
          }
          const hash = await bcrypt.hash(password, 12);
          await q.run("INSERT INTO users(username,name,password_hash,role) VALUES(?,?,?,'admin')", [username, name, hash]);
        }
        for(const [code,name] of [['water_internal','أبو العز شحادة'],['water_external','أبو أدم الحلاق'],['services','أبو مصعب صبح']]){
          const payer=await q.get('SELECT id FROM payers WHERE name=? ORDER BY id LIMIT 1',[name]);
          if(payer) await q.run('UPDATE building_departments SET payer_id=? WHERE code=? AND payer_id IS NULL',[payer.id,code]);
        }
        await connection.commit();
      } catch (err) {
        await connection.rollback();
        throw err;
      }
    } finally { await q.get('SELECT RELEASE_LOCK(?)', [lock]); }
  }).catch(error => { initialization = undefined; throw error; });
  return initialization;
}
async function health() { await get('SELECT 1 AS ok'); }
async function verifySchema() {
  const tables = ['schema_migrations','users','payers','transactions','audit_log','settings','transaction_requests','building_departments','building_families','building_subscriptions','building_periods','building_charges','building_payments','building_transfers'];
  for (const table of tables) await get('SELECT 1 FROM ' + table + ' LIMIT 1');
  if (!(await get('SELECT version FROM schema_migrations WHERE version=?', [4]))) {
    throw new Error('Required building migration missing');
  }
  if (!(await get("SELECT id FROM users WHERE role='admin' AND active=1 LIMIT 1"))) {
    throw new Error('Active administrator missing');
  }
}
async function snapshot() {
  return transaction(async q => {
    const data = {};
    for (const table of ['schema_migrations','users','payers','transactions','audit_log','settings','transaction_requests','building_departments','building_families','building_subscriptions','building_periods','building_charges','building_payments','building_transfers']) {
      // Table names are fixed internal constants, never request input.
      data[table] = await q.all('SELECT * FROM ' + table);
    }
    return { format: 'alfarouq-mysql-json-v1', exportedAt: new Date().toISOString(), data };
  });
}
module.exports = { init, all, get, run, transaction, health, verifySchema, snapshot, close: () => pool.end() };
