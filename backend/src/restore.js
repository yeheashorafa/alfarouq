const { createHash } = require('node:crypto');
const schema = require('./schema');
const checksum = (data) => createHash('sha256').update(JSON.stringify(data)).digest('hex');

// No client supplied SQL, table names or column names. Restoration never replaces a table.
async function restore(connection, snapshot) {
  const { format, data, sha256 } = snapshot || {};
  if (format !== 'alfarouq-mysql-json-v1' || !data || !Array.isArray(data.schema_migrations))
    throw Error('Invalid backup');
  const versions = data.schema_migrations.map((r) => r.version);
  const v4 = versions.includes(4),
    v5 = versions.includes(5),
    v6 = versions.includes(6), v7 = versions.includes(7), v8 = versions.includes(8), v9 = versions.includes(9), v10 = versions.includes(10);
  const expected = [
    ...schema.coreTables,
    ...(v4 ? schema.buildingTables : []),
    ...(v5 ? schema.settlementTables : []),
    ...(v7 ? schema.councilTables : []),
    ...(v8 ? schema.debtTables : []),
    ...(v10 ? schema.fillTables : []),
  ];
  if (
    !versions.includes(1) ||
    !versions.includes(2) ||
    !versions.includes(3) ||
    (v5 && !v4) || (v6 && !v5) || (v7 && !v6) || (v8 && !v7) || (v9 && !v8) || (v10 && !v9) ||
    versions.some((v) => ![1, 2, 3, 4, 5, 6, 7, 8, 9, 10].includes(v)) ||
    Object.keys(data).length !== expected.length ||
    expected.some((t) => !Array.isArray(data[t])) ||
    ((v5 || sha256) && checksum(data) !== sha256) ||
    !data.users.some((u) => u.active === 1 && u.role === 'admin') ||
    !['building', 'share_token', 'opening_balance', 'officer'].every((k) =>
      data.settings.some((s) => s.key === k)
    ) ||
    (v4 &&
      !['services', 'water_external', 'water_internal'].every((d) =>
        data.building_departments.some((r) => r.code === d)
      ))
  ) {
    throw Error('Incomplete or damaged backup');
  }
  const [existing] = await connection.query('SHOW TABLES');
  if (existing.length) throw Error('Restore requires a new empty database');
  await connection.query("SET time_zone = '+00:00'");
  await schema.core(connection);
  if (v4) await schema.building(connection);
  if (v5) await schema.settlements(connection);
  if (v6) await schema.collections(connection);
  if (v7) await schema.council(connection);
  if (v8) await schema.debts(connection);
  if (v10) await schema.fills(connection);
  let count = 0;
  await connection.beginTransaction();
  try {
    for (const table of expected) {
      const [columns] = await connection.query('SHOW COLUMNS FROM ' + table);
      const names = columns.map((c) => c.Field);
      const sql =
        'INSERT INTO ' +
        table +
        ' (' +
        names.map((k) => '`' + k + '`').join(',') +
        ') VALUES (' +
        names.map(() => '?').join(',') +
        ')';
      for (const row of data[table]) {
        if (Object.keys(row).length !== names.length || names.some((k) => !Object.hasOwn(row, k)))
          throw Error('Column mismatch in ' + table);
        const values = columns.map((c) => {
          const v = row[c.Field];
          if (v !== null && !['string', 'number'].includes(typeof v)) throw Error('Invalid field');
          if (v === null || !c.Type.startsWith('timestamp')) return v;
          const stamp = new Date(v);
          if (!Number.isFinite(stamp.getTime())) throw Error('Invalid timestamp in ' + table);
          return stamp;
        });
        await connection.execute(sql, values);
        count++;
      }
      const [[result]] = await connection.query('SELECT COUNT(*) AS n FROM ' + table);
      if (Number(result.n) !== data[table].length) throw Error('Row count mismatch');
    }
    if (v4) {
      const [bad] = await connection.query(
        "SELECT b.id FROM building_transfers b LEFT JOIN transactions t ON b.transaction_id=t.id WHERE (b.status='accepted' AND (t.id IS NULL OR t.type<>'income' OR t.status<>'active' OR t.amount<>b.amount)) OR (b.status<>'accepted' AND t.id IS NOT NULL) LIMIT 1"
      );
      if (bad.length) throw Error('Inconsistent financial links');
    }
    if (v8) {
      const [invalid] = await connection.query(
        'SELECT d.id FROM building_debts d JOIN building_debt_deductions x ON x.debt_id=d.id ' +
        'GROUP BY d.id,d.amount,d.paid_on HAVING SUM(x.amount)>d.amount OR MIN(x.deducted_on)<d.paid_on LIMIT 1'
      );
      if (invalid.length) throw Error('Inconsistent debt balance');
    }
    if (v10) {
      const [invalid] = await connection.query(
        "SELECT x.charge_id FROM building_external_fills x JOIN building_charges c ON c.id=x.charge_id " +
        "JOIN building_periods p ON p.id=c.period_id GROUP BY x.charge_id " +
        "HAVING MIN(p.department)<>'water_external' OR MIN(c.current_reading) IS NULL OR MIN(c.previous_reading) IS NULL " +
        "OR MIN(x.fill_no)<>2 OR MAX(x.fill_no)<>COUNT(*)+1 OR MIN(x.previous_reading)<0 " +
        "OR MIN(x.current_reading-x.previous_reading)<0 OR MAX(x.current_reading)>10000000000 LIMIT 1"
      );
      if (invalid.length) throw Error('Invalid external water fills');
    }
    await connection.commit();
    return { tables: expected.length, rows: count };
  } catch (error) {
    await connection.rollback();
    throw error;
  }
}
module.exports = { restore, checksum };
