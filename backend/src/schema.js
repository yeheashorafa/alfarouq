const fs = require('node:fs');
const path = require('node:path');
const coreTables = [
  'schema_migrations',
  'users',
  'payers',
  'transactions',
  'audit_log',
  'settings',
  'transaction_requests',
];
const buildingTables = [
  'building_departments',
  'building_families',
  'building_subscriptions',
  'building_periods',
  'building_charges',
  'building_payments',
  'building_transfers',
];
const settlementTables = [
  'building_adjustments',
  'building_payment_reversals',
  'building_transfer_decisions',
  'building_imports',
];
const councilTables = ['transaction_origins','audit_scopes','news_posts','news_images'];
const council = connection => sqlFile(connection, '007-council');
const debtTables = ['building_debts','building_debt_deductions'];
const fillTables = ['building_external_fills'];
const fills = connection => sqlFile(connection, '010-external-fills');
const tables = [...coreTables, ...buildingTables, ...settlementTables, ...councilTables, ...debtTables, ...fillTables];
async function debts(connection) {
  await sqlFile(connection, '008-building-debts');
  // A very small service price can round to zero. Preserve paused vs billable rows on repricing.
  // Legacy rows keep NULL and use their original recorded fee as before.
  const [fields] = await connection.query("SHOW COLUMNS FROM building_charges LIKE 'chargeable'");
  if (!fields.length) await connection.query('ALTER TABLE building_charges ADD COLUMN chargeable TINYINT(1) NULL');
  const [payments] = await connection.query("SHOW COLUMNS FROM building_payments LIKE 'applied_amount'");
  if (!payments.length) await connection.query('ALTER TABLE building_payments ADD COLUMN applied_amount DECIMAL(14,2) NULL');
  const [adjustments] = await connection.query("SHOW COLUMNS FROM building_charges LIKE 'rounding_delta'");
  if (!adjustments.length) await connection.query('ALTER TABLE building_charges ADD COLUMN rounding_delta DECIMAL(14,2) NOT NULL DEFAULT 0');
}

async function sqlFile(connection, name) {
  const sql = fs.readFileSync(path.join(__dirname, '..', 'migrations', name + '.sql'), 'utf8');
  for (const statement of sql
    .split(';')
    .map((x) => x.trim())
    .filter(Boolean))
    await connection.query(statement);
}
async function core(connection) {
  await sqlFile(connection, '001-initial');
  // Device sessions are ephemeral. A restore creates an empty table and never imports login tokens.
  await sqlFile(connection, '009-remembered-sessions');
  await connection.query(
    'CREATE TABLE IF NOT EXISTS transaction_requests (user_id INT UNSIGNED NOT NULL, request_key CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL, payload_hash CHAR(64) CHARACTER SET ascii NOT NULL, transaction_id INT UNSIGNED NULL, PRIMARY KEY(user_id,request_key), FOREIGN KEY(user_id) REFERENCES users(id), FOREIGN KEY(transaction_id) REFERENCES transactions(id)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci'
  );
}
async function building(connection) {
  await connection.query(
    "ALTER TABLE users MODIFY role ENUM('admin','editor','finance','water_internal','water_external','services') NOT NULL DEFAULT 'editor'"
  );
  await sqlFile(connection, '004-building');
}
async function settlements(connection) {
  await sqlFile(connection, '005-settlements');
}
// MySQL commits DDL independently. Probe each column so an interrupted upgrade can resume.
async function collections(connection) {
  for (const [table, field, type] of [
    ['payers', 'account_code', "ENUM('karim_services','karim_water','karim_review') NULL UNIQUE"],
    ['building_periods', 'unit', "ENUM('m3','kg','month') NOT NULL DEFAULT 'm3'"],
    ['building_payments', 'allocation', "ENUM('oldest','current','full') NOT NULL DEFAULT 'oldest'"],
  ]) {
    const [columns] = await connection.query('SHOW COLUMNS FROM ' + table + ' LIKE ?', [field]);
    if (!columns.length) await connection.query('ALTER TABLE ' + table + ' ADD COLUMN ' + field + ' ' + type);
  }
}
module.exports = { fills, fillTables, debts, debtTables, council, councilTables, core, building, settlements, collections, tables, coreTables, buildingTables, settlementTables };
