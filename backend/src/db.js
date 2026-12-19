const mysql = require('mysql2/promise');
const schema = require('./schema');
const { departments } = require('./accounting');
const { phaseKey } = require('./collection-phase');
const { checksum } = require('./compare-backup');
const { assertChecks } = require('./integrity');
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
async function transaction(fn, {fresh = false} = {}) {
  return withConnection(async (connection, q) => {
    // Mutations look up a period before taking the department lock. A writer that
    // waited on that lock must see the last committed payment, not an older snapshot.
    await connection.query(fresh ? 'SET TRANSACTION ISOLATION LEVEL READ COMMITTED' : 'SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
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
  if (!initialization) {
    const mode = process.env.DB_AUTO_MIGRATE ?? 'true';
    if (!['true','false'].includes(mode)) return Promise.reject(Error('DB_AUTO_MIGRATE must be true or false'));
    const start = mode === 'false' ? verifySchema : migrate;
    initialization = start().catch(error => { initialization = undefined; throw error; });
  }
  return initialization;
}
async function migrate() {
  return withConnection(async (connection, q) => {
    // Serialize schema creation and initial account across concurrent application starts.
    const lock = 'alfarouq:' + crypto.createHash('sha256').update(database).digest('hex').slice(0, 48);
    const acquired = await q.get('SELECT GET_LOCK(?, 30) AS acquired', [lock]);
    if (Number(acquired?.acquired) !== 1) throw new Error('Database migration lock unavailable');
    try {
      await schema.core(connection);
      await q.run('INSERT IGNORE INTO schema_migrations(version) VALUES(?)', [1]);
      await q.run('INSERT IGNORE INTO schema_migrations(version) VALUES(?)', [3]);
      if (!(await q.get('SELECT version FROM schema_migrations WHERE version=?',[4]))) {
        await schema.building(connection);
        await q.run('INSERT INTO schema_migrations(version) VALUES(?)',[4]);
      }
      if (!(await q.get('SELECT version FROM schema_migrations WHERE version=?',[5]))) {
        await schema.settlements(connection);
        await q.run('INSERT INTO schema_migrations(version) VALUES(?)',[5]);
      }
      const upgrade = !(await q.get('SELECT version FROM schema_migrations WHERE version=6'));
      if (upgrade) await schema.collections(connection);
      const council = !(await q.get('SELECT version FROM schema_migrations WHERE version=7'));
      if (council) await schema.council(connection);
      const debts = !(await q.get('SELECT version FROM schema_migrations WHERE version=8'));
      if (debts) await schema.debts(connection);
      const fills = !(await q.get('SELECT version FROM schema_migrations WHERE version=10'));
      if (fills) await schema.fills(connection);
      const ceiling = !(await q.get('SELECT version FROM schema_migrations WHERE version=9'));
      await assertChecks(connection);
      await connection.beginTransaction();
      try {
        const defaults = [
          ['share_token', crypto.randomBytes(18).toString('base64url')],
          ['building', 'عمارة الفاروق'],
          ['officer', ''],
          ['opening_balance', '0'],
        ];
        // A lost phase setting for a populated department must not re-enable cleanup.
        const enrolled = new Set((await q.all('SELECT DISTINCT department FROM building_subscriptions'))
          .map(row => row.department));
        for (const d of departments) defaults.push([phaseKey(d), enrolled.has(d) ? 'live' : 'trial']);
        for (const [key, value] of defaults) {
          await q.run('INSERT IGNORE INTO settings(`key`,value) VALUES(?,?)', [key, value]);
        }
        // Add only missing defaults; preserve existing IDs, duties and financial references.
        if (!(await q.get('SELECT version FROM schema_migrations WHERE version=?', [2]))) {
          const payers = [
            ['أبو كريم الشرفا', 'مسؤول دفع'],
            ['أبو آدم الحلاق', 'مياه خارجي'],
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
        for(const [code,name] of [['water_internal','أبو العز شحادة'],['water_external','أبو آدم الحلاق'],['services','أبو مصعب صبح']]){
          const payer=await q.get('SELECT id FROM payers WHERE name IN (?,?) ORDER BY id LIMIT 1',[name,code==='water_external'?'أبو أدم الحلاق':name]);
          await q.run('INSERT INTO building_departments(code,payer_id) VALUES(?,?) ON DUPLICATE KEY UPDATE payer_id=COALESCE(payer_id,?)',[code,payer?.id??null,payer?.id??null]);
        }
        if (upgrade) {
          await require('./payer-accounts').splitAccounts(q);
          await q.run("UPDATE building_periods SET unit='month' WHERE department='services'");
          await q.run('INSERT INTO schema_migrations(version) VALUES(6)');
        }
        if (council) {
          await require('./council').upgrade(q);
          await q.run('INSERT INTO schema_migrations(version) VALUES(7)');
        }
        if (debts) await q.run('INSERT INTO schema_migrations(version) VALUES(8)');
        if (ceiling) {
          // Earlier databases have exact amounts. V8 already has nearest-shekel credits.
          await require('./rounding').upgrade(q, { fromNearest: !debts });
          await q.run('INSERT INTO schema_migrations(version) VALUES(9)');
        }
        if (fills) await q.run('INSERT INTO schema_migrations(version) VALUES(10)');
        await connection.commit();
      } catch (err) {
        await connection.rollback();
        throw err;
      }
    } finally { await q.get('SELECT RELEASE_LOCK(?)', [lock]); }
  });
}
async function health() { await get('SELECT 1 AS ok'); }
async function verifySchema() {
  await withConnection(assertChecks);
  const tables = schema.tables;
  for (const table of tables) await get('SELECT 1 FROM ' + table + ' LIMIT 1');
  if (!(await get('SELECT version FROM schema_migrations WHERE version=?', [10]))) {
    throw new Error('Required building migration missing');
  }
  await get('SELECT token_hash FROM remembered_sessions LIMIT 1');
  await get('SELECT chargeable,rounding_delta FROM building_charges LIMIT 1');
  await get('SELECT applied_amount FROM building_payments LIMIT 1');
  await get('SELECT unit FROM building_periods LIMIT 1');
  await get('SELECT allocation FROM building_payments LIMIT 1');
  const keys = await get('SELECT COUNT(DISTINCT account_code) n FROM payers');
  if (Number(keys.n) !== 3) throw new Error('Missing finance accounts');
  const links = await get("SELECT COUNT(*) n FROM building_departments WHERE code IN ('services','water_internal','water_external')");
  if(Number(links.n)!==3) throw new Error('Missing departments');
  if (!(await get("SELECT id FROM users WHERE role='admin' AND active=1 LIMIT 1"))) {
    throw new Error('Active administrator missing');
  }
}
async function snapshot() {
  return transaction(async q => {
    const data = {};
    for (const table of schema.tables) {
      // Table names are fixed internal constants, never request input.
      data[table] = await q.all('SELECT * FROM ' + table);
    }
    return { format: 'alfarouq-mysql-json-v1', exportedAt: new Date().toISOString(), data, sha256: checksum(data) };
  });
}
const write = fn => transaction(fn, {fresh:true});
module.exports = { init, migrate, write, withConnection, all, get, run, transaction, health, verifySchema, snapshot, close: () => pool.end() };
