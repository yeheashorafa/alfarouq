const {createHash} = require('node:crypto');
const {tables} = require('./schema');

const checksum = data => createHash('sha256').update(JSON.stringify(data)).digest('hex');

// Field names, nulls, decimal strings, timestamps and image bytes all participate.
// A sorted multiset retains duplicate rows but ignores physical storage order.
function fingerprint(rows) {
  const digests = rows.map(row => checksum(Object.keys(row).sort().map(key => [key,row[key]])));
  return checksum(digests.sort());
}

async function compareTable(c, table, expected) {
  if (!tables.includes(table) || !Array.isArray(expected)) throw Error('Unknown backup table');
  // Backup DATEs are calendar strings, never midnight timestamps. Callers may
  // supply a connection that defaults to inflating every DATE to a Date object.
  const [rows] = await c.query({sql:'SELECT * FROM ' + table,dateStrings:['DATE'],timezone:'Z'});
  if (rows.length !== expected.length || fingerprint(rows) !== fingerprint(expected))
    throw Error('Backup data mismatch: ' + table);
}

// For an already migrated destination. Earlier versions are compared inside restore().
async function compareBackup(c, snapshot) {
  if (snapshot?.format !== 'alfarouq-mysql-json-v1' || !snapshot.data ||
      checksum(snapshot.data) !== snapshot.sha256 || Object.keys(snapshot.data).length !== tables.length ||
      !tables.every(t => Array.isArray(snapshot.data[t])) ||
      !snapshot.data.schema_migrations.some(r => r.version===10))
    throw Error('A complete current JSON backup is required');
  for (const table of tables) await compareTable(c,table,snapshot.data[table]);
  return {tables:tables.length,rows:tables.reduce((sum,t) => sum+snapshot.data[t].length,0)};
}
module.exports = {checksum,compareTable,compareBackup};
