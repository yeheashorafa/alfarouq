const fs = require('node:fs');
const db = require('../src/db');
const { restore } = require('../src/restore');
async function main() {
  const [file, target] = process.argv.slice(2);
  if (!file || target !== '--target=' + process.env.DB_NAME)
    throw Error('Specify backup file and --target matching DB_NAME');
  const snapshot = JSON.parse(fs.readFileSync(file, 'utf8'));
  // Never run init() on the empty destination before loading the snapshot.
  const result = await db.withConnection((c) => restore(c, snapshot));
  await db.init();
  await db.verifySchema();
  console.log('Restore verified', result);
}
main()
  .catch((err) => {
    console.error('Restore failed:', err.code || err.message);
    process.exitCode = 1;
  })
  .finally(() => db.close());
