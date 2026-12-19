const db = require('../src/db');
db.migrate().then(() => console.log('MySQL migrations and initial settings ready')).catch(err => { console.error('Migration failed:', err.code || err.message); process.exitCode = 1; }).finally(() => db.close());
