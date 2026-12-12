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
const tables = [...coreTables, ...buildingTables, ...settlementTables];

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
  await connection.query(
    'CREATE TABLE IF NOT EXISTS transaction_requests (user_id INT UNSIGNED NOT NULL, request_key CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL, payload_hash CHAR(64) CHARACTER SET ascii NOT NULL, transaction_id INT UNSIGNED NULL, PRIMARY KEY(user_id,request_key), FOREIGN KEY(user_id) REFERENCES users(id), FOREIGN KEY(transaction_id) REFERENCES transactions(id)) ENGINE=InnoDB'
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
module.exports = { core, building, settlements, tables, coreTables, buildingTables, settlementTables };
