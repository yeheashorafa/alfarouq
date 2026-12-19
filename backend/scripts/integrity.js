const fs = require('node:fs');
const db = require('../src/db');
const {inspect,repair} = require('../src/integrity');
const {compareBackup} = require('../src/compare-backup');

// No init() here: inspection must work even if startup checks reject an imported schema.
async function main() {
  const args = process.argv.slice(2);
  const apply = args.includes('--apply');
  const file = args.find(arg => arg.startsWith('--backup='))?.slice(9);
  const target = '--target=' + process.env.DB_NAME;
  if (apply && (!args.includes(target) || !file || args.length!==3))
    throw Error('Specify --target matching DB_NAME and --backup pointing to a current JSON backup');
  if (!apply && args.length !== Number(Boolean(file))) throw Error('Use db:check [--backup=file]');
  const backup = file && JSON.parse(fs.readFileSync(file,'utf8'));
  await db.withConnection(async c => {
    const [[selected]] = await c.query('SELECT DATABASE() AS selected_db');
    if (selected.selected_db !== process.env.DB_NAME) throw Error('Wrong target database');
    const verify = () => compareBackup(c,backup);
    if (!apply) {
      await c.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
      await c.query('START TRANSACTION READ ONLY');
      try {
        const report = await inspect(c);
        console.log(JSON.stringify(report,null,2));
        if (backup) console.log('Matching backup:', await verify());
        if (!report.ok) process.exitCode=1;
      } finally { await c.rollback(); }
      return;
    }
    console.log('Verified after repair:', await repair(c,verify));
  });
}
main().catch(err => {
  console.error('Integrity check failed:',err.code || (err instanceof SyntaxError ? 'Invalid JSON' : err.message));
  process.exitCode=1;
}).finally(() => db.close());
