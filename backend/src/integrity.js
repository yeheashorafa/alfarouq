// Static identifiers and predicates only. Never run SQL from a backup or from metadata.
const {tables} = require('./schema');
const rules = {
  users: 'active IN (0,1)',
  transactions: 'amount > 0',
  building_adjustments: 'amount <> 0',
  building_debts: 'amount > 0',
  building_debt_deductions: 'amount > 0',
  building_external_fills:
    'fill_no >= 2 AND previous_reading >= 0 AND current_reading >= previous_reading AND current_reading <= 10000000000',
};
const categoryColumns = [ ['transactions','category'], ['transaction_origins','original_category'] ];
const normalize = text => text.toLowerCase().replace(/[`\s()]/g,'').replaceAll('!=','<>');

// MariaDB names can repeat across tables. MySQL exposes the table and enforcement
// flag through TABLE_CONSTRAINTS, not CHECK_CONSTRAINTS.
async function checkState(c) {
  const [[info]] = await c.query('SELECT VERSION() AS version, @@session.foreign_key_checks AS fk');
  const maria = /mariadb/i.test(info.version);
  const [rows] = await c.query(maria ?
    `SELECT TABLE_NAME AS tbl, CHECK_CLAUSE AS clause_text, 'YES' AS enabled
       FROM information_schema.CHECK_CONSTRAINTS WHERE CONSTRAINT_SCHEMA=DATABASE()` :
    `SELECT t.TABLE_NAME AS tbl, c.CHECK_CLAUSE AS clause_text, t.ENFORCED AS enabled
       FROM information_schema.TABLE_CONSTRAINTS t JOIN information_schema.CHECK_CONSTRAINTS c
         ON c.CONSTRAINT_SCHEMA=t.CONSTRAINT_SCHEMA AND c.CONSTRAINT_NAME=t.CONSTRAINT_NAME
      WHERE t.CONSTRAINT_SCHEMA=DATABASE() AND t.CONSTRAINT_TYPE='CHECK'`);
  const disabled = [];
  if (!Number(info.fk)) disabled.push('foreign_key_checks');
  if (maria) {
    const [[session]] = await c.query('SELECT @@session.check_constraint_checks AS enabled');
    if (!Number(session.enabled)) disabled.push('check_constraint_checks');
  }
  const missing = [];
  for (const [table, expression] of Object.entries(rules)) {
    const matches = rows.filter(r => r.tbl === table && normalize(r.clause_text) === normalize(expression));
    if (!matches.length) missing.push(table);
    else if (!matches.some(r => r.enabled === 'YES')) disabled.push(table);
  }
  return {missing, disabled};
}

async function assertChecks(c) {
  const {missing, disabled} = await checkState(c);
  if (missing.length || disabled.length)
    throw Error('Missing or disabled constraints: ' + [...missing,...disabled].join(', '));
}

// Expected single-column foreign keys, including the non-exported device sessions.
const links = {
  users: ['transactions.created_by','audit_log.user_id','building_payments.created_by',
    'building_transfers.created_by','building_transfers.accepted_by','building_adjustments.created_by',
    'building_payment_reversals.created_by','building_imports.created_by','news_posts.created_by',
    'news_posts.updated_by','building_debts.created_by','building_debt_deductions.created_by',
    'remembered_sessions.user_id','transaction_requests.user_id'],
  payers: ['transactions.payer_id','building_departments.payer_id'],
  building_departments: ['building_subscriptions.department','building_periods.department',
    'building_transfers.department','building_imports.department'],
  building_families: ['building_subscriptions.family_id','building_charges.family_id'],
  building_periods: ['building_charges.period_id'],
  building_charges: ['building_payments.charge_id','building_adjustments.charge_id','building_external_fills.charge_id'],
  transactions: ['building_transfers.transaction_id','transaction_origins.transaction_id','transaction_requests.transaction_id'],
  building_payments: ['building_payment_reversals.payment_id'],
  building_transfers: ['building_transfer_decisions.transfer_id'],
  audit_log: ['audit_scopes.audit_id'],
  news_posts: ['news_images.post_id'],
  building_debts: ['building_debt_deductions.debt_id'],
};

// Reuse the restore rules for a check on an existing database. Earlier backups
// can only be tested against the tables and allocation fields they contain.
async function financialViolations(c, {v4=true,v8=true,v10=true} = {}) {
  const findings = [];
  async function count(label, sql) {
    const [[{bad}]] = await c.query('SELECT COUNT(*) AS bad FROM (' + sql + ') AS issues');
    if (Number(bad)) findings.push({label,bad:Number(bad)});
  }
  if (v4) await count('transfer_links',`SELECT b.id FROM building_transfers b LEFT JOIN transactions t ON b.transaction_id=t.id
    WHERE (b.status='accepted' AND (t.id IS NULL OR t.type<>'income' OR t.status<>'active' OR t.amount<>b.amount))
       OR (b.status<>'accepted' AND t.id IS NOT NULL)`);
  if (v8) await count('debt_balance',`SELECT d.id FROM building_debts d JOIN building_debt_deductions x ON x.debt_id=d.id
    GROUP BY d.id,d.amount,d.paid_on HAVING SUM(x.amount)>d.amount OR MIN(x.deducted_on)<d.paid_on`);
  if (!v10) return findings;
  await count('external_fill_sequence',`SELECT x.charge_id FROM building_external_fills x JOIN building_charges c ON c.id=x.charge_id
    JOIN building_periods p ON p.id=c.period_id GROUP BY x.charge_id
    HAVING MIN(p.department)<>'water_external' OR MIN(c.current_reading) IS NULL OR MIN(c.previous_reading) IS NULL
       OR MIN(x.fill_no)<>2 OR MAX(x.fill_no)<>COUNT(*)+1 OR MIN(x.previous_reading)<0
       OR MIN(x.current_reading-x.previous_reading)<0 OR MAX(x.current_reading)>10000000000`);
  await count('invalid_payment','SELECT id FROM building_payments WHERE amount<=0 OR applied_amount<0');
  await count('invalid_reading',`SELECT id FROM building_charges WHERE previous_reading<0 OR current_reading>10000000000
    OR current_reading<previous_reading OR (current_reading IS NOT NULL AND previous_reading IS NULL)`);
  await count('invalid_period',`SELECT id FROM building_periods WHERE rate<=0 OR
    (department='services' AND (DAYOFMONTH(starts)<>1 OR ends<>LAST_DAY(starts))) OR
    (department<>'services' AND DATEDIFF(ends,starts)<>7)`);
  // Rebuild the chronological balances exactly as the statements do, including
  // prior debts, reversed receipts, adjustments, and multiple external fills.
  const {ledger} = require('./ledger');
  const {departments} = require('./accounting');
  const q = {all:async (sql,args) => (await c.execute(sql,args))[0]};
  for (const department of departments) {
    try { await ledger(q,department); }
    catch (error) {
      if (!(error instanceof RangeError)) throw error;
      findings.push({label:'invalid_balance_'+department,bad:1});
    }
  }
  return findings;
}

async function inspect(c) {
  const {missing,disabled} = await checkState(c);
  const [engines] = await c.query('SELECT TABLE_NAME AS tbl, ENGINE AS engine FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE()');
  const expected = [...tables,'remembered_sessions'];
  const invalid = expected.filter(t => !engines.some(r => r.tbl === t && r.engine === 'InnoDB'));
  if (invalid.length) throw Error('Missing table or unexpected engine: ' + invalid.join(', '));
  const [keys] = await c.query(`SELECT k.TABLE_NAME AS tbl,k.COLUMN_NAME AS col,
      k.REFERENCED_TABLE_NAME AS parent_table,k.REFERENCED_COLUMN_NAME AS parent_col,
      r.DELETE_RULE AS on_delete,r.UPDATE_RULE AS on_update
    FROM information_schema.KEY_COLUMN_USAGE k
    JOIN information_schema.REFERENTIAL_CONSTRAINTS r
      ON k.CONSTRAINT_SCHEMA=r.CONSTRAINT_SCHEMA AND k.TABLE_NAME=r.TABLE_NAME
      AND k.CONSTRAINT_NAME=r.CONSTRAINT_NAME
    WHERE k.TABLE_SCHEMA=DATABASE() AND k.REFERENCED_TABLE_SCHEMA=DATABASE()`);
  const badLinks = [], probes = [];
  for (const [parent, children] of Object.entries(links)) {
    const pk = parent === 'building_departments' ? 'code' : 'id';
    for (const child of children) {
      const [t,k] = child.split('.');
      const cascade = ['remembered_sessions','building_external_fills'].includes(t);
      const restrict = value => ['RESTRICT','NO ACTION'].includes(value);
      if (!keys.some(r => r.tbl===t && r.col===k && r.parent_table===parent && r.parent_col===pk &&
          restrict(r.on_update) && (cascade ? r.on_delete==='CASCADE' : restrict(r.on_delete))))
        badLinks.push(child);
      probes.push(`SELECT '${child}' AS label,COUNT(*) AS bad FROM ${t} a LEFT JOIN ${parent} b
        ON a.${k}=b.${pk} WHERE a.${k} IS NOT NULL AND b.${pk} IS NULL`);
    }
  }
  const relations = probes.length;
  for (const [t,expr] of Object.entries(rules))
    probes.push(`SELECT '${t}' AS label, COUNT(*) AS bad FROM ${t} WHERE (${expr}) IS NOT TRUE`);
  probes.push(`SELECT 'missing_subscription' AS label, COUNT(*) AS bad FROM building_charges c
    JOIN building_periods p ON p.id=c.period_id LEFT JOIN building_subscriptions s
      ON s.family_id=c.family_id AND s.department=p.department WHERE s.family_id IS NULL`);
  const [violations] = await c.query('SELECT * FROM ('+probes.join(' UNION ALL ')+') findings WHERE bad>0');
  violations.push(...await financialViolations(c));
  const [cols] = await c.query(`SELECT TABLE_NAME AS tbl, COLUMN_NAME AS col, COLLATION_NAME AS sorting,
      COLUMN_TYPE AS type_name, IS_NULLABLE AS nullable, COLUMN_DEFAULT AS default_value,
      EXTRA AS extra_info, COLUMN_COMMENT AS col_comment
    FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE()
      AND ((TABLE_NAME='transactions' AND COLUMN_NAME='category') OR
           (TABLE_NAME='transaction_origins' AND COLUMN_NAME='original_category'))`);
  const collation = [];
  for (const [table,field] of categoryColumns) {
    const row = cols.find(r => r.tbl === table && r.col === field);
    if (!row || row.type_name !== 'varchar(40)' || row.nullable !== 'NO' ||
        !row.sorting?.startsWith('utf8mb4_') || row.extra_info || row.col_comment || row.default_value !== null)
      throw Error('Unexpected column definition: ' + table + '.' + field);
    if (row.sorting !== 'utf8mb4_unicode_ci') collation.push(table);
  }
  // Signals for review only. A retired trial receipt can leave an intentional audit
  // event, and equal deductions on one day may have different purposes.
  const [[review]] = await c.query(`SELECT
    (SELECT COUNT(*) FROM (SELECT debt_id,deducted_on,category,amount
      FROM building_debt_deductions GROUP BY debt_id,deducted_on,category,amount
      HAVING COUNT(*)>1) similar) AS similarDeductions,
    (SELECT COUNT(*) FROM audit_log WHERE action='building_payment') AS paymentEvents,
    (SELECT COUNT(*) FROM building_payments) AS receipts,
    (SELECT COALESCE(SUM(x.amount),0) FROM building_payments x LEFT JOIN building_payment_reversals r
      ON r.payment_id=x.id WHERE r.payment_id IS NULL) AS received,
    (SELECT COALESCE(SUM(COALESCE(x.applied_amount,x.amount)),0) FROM building_payments x
      LEFT JOIN building_payment_reversals r ON r.payment_id=x.id WHERE r.payment_id IS NULL) AS credited`);
  const ok = ![missing,disabled,badLinks,violations,collation].some(a => a.length);
  return {ok, tables:expected.length, checks:Object.keys(rules).length-missing.length,
    relations,missing,disabled,badLinks,violations,collation,review};
}

// Run only on an explicitly selected, backed-up, offline target. DDL is not transactional.
async function repair(c, verifyData) {
  const plan = await inspect(c);
  if (plan.disabled.length || plan.badLinks.length || plan.violations.length)
    throw Error('Repair blocked by disabled checks, bad links or invalid rows');
  await verifyData();
  for (const t of plan.missing)
    await c.query(`ALTER TABLE ${t} ADD CONSTRAINT af_check_${t} CHECK (${rules[t]})`);
  for (const [t,k] of categoryColumns) {
    if (plan.collation.includes(t))
      await c.query(`ALTER TABLE ${t} MODIFY COLUMN ${k} VARCHAR(40) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL`);
  }
  const after = await inspect(c);
  if (!after.ok) throw Error('Post-repair verification failed');
  await verifyData();
  return after;
}
module.exports = {assertChecks,inspect,repair,financialViolations};
