const { balances, cents, decimal, serviceAmount, billAmount } = require('./accounting');

const {loadExtras, externalBill} = require('./external-fills');

// A closed sheet with no family rows has no readings, charges or payments.
// An open sheet always counts, even before the first family has been added.
async function listPeriods(q, department) {
  const periods = await q.all(
    `SELECT p.id,p.department,p.starts,p.ends,p.rate,p.unit,p.status,
      EXISTS(SELECT 1 FROM building_charges c WHERE c.period_id=p.id) AS has_rows
     FROM building_periods p WHERE p.department=? ORDER BY p.starts DESC`,
    [department]
  );
  return periods.map(p => ({ ...p, empty_closed: Number(p.status === 'closed' && !p.has_rows) }));
}

// A single chronological query also retains charges from suspended subscriptions.
async function chargeRows(q, department, familyId = null) {
  return q.all(
    `SELECT c.*,p.starts,p.ends,p.rate,p.unit,p.status,p.department,s.opening_due,f.reference_code,
   (SELECT MAX(x.id) FROM building_payments x LEFT JOIN building_payment_reversals r ON r.payment_id=x.id
     WHERE x.charge_id=c.id AND r.payment_id IS NULL) AS last_payment_id,
   COALESCE((SELECT SUM(COALESCE(x.applied_amount,x.amount)) FROM building_payments x LEFT JOIN building_payment_reversals r ON r.payment_id=x.id
     WHERE x.charge_id=c.id AND r.payment_id IS NULL),0) AS paid,
   COALESCE((SELECT SUM(COALESCE(x.applied_amount,x.amount)) FROM building_payments x LEFT JOIN building_payment_reversals r ON r.payment_id=x.id
     WHERE x.charge_id=c.id AND r.payment_id IS NULL AND x.allocation='current'),0) AS current_only,
   COALESCE((SELECT SUM(a.amount) FROM building_adjustments a WHERE a.charge_id=c.id),0) AS adjustment
   FROM building_periods p JOIN building_charges c ON c.period_id=p.id
   JOIN building_subscriptions s ON s.family_id=c.family_id AND s.department=p.department
   JOIN building_families f ON f.id=c.family_id
   WHERE p.department=?` +
      (familyId === null ? '' : ' AND c.family_id=?') +
      ' ORDER BY p.starts,c.family_name,c.id',
    familyId === null ? [department] : [department, familyId]
  );
}

async function ledger(q, department, familyId = null) {
  const rows = await chargeRows(q,department,familyId);
  const extras = department === 'water_external' ? await loadExtras(q,{family:familyId}) : null;
  return balances(rows.map(r => ({
    ...r,
    ...(extras ? externalBill(r,extras.get(r.id)) : {amount:billAmount(r)}),
    opening_due: serviceAmount(r.opening_due),
    adjustment: decimal(cents(serviceAmount(r.adjustment)) + cents(r.rounding_delta)),
  })));
}
async function families(q, d, records) {
  const entries = records ?? await ledger(q, d);
  const latest = new Map(entries.map((c) => [c.family_id, c]));
  const result = await q.all(
    `SELECT f.id,f.name,f.location,f.reference_code,s.active,s.initial_reading,s.opening_due,
 EXISTS(SELECT 1 FROM building_subscriptions other WHERE other.family_id=f.id AND other.department<>s.department) AS shared
 FROM building_families f JOIN building_subscriptions s ON s.family_id=f.id WHERE s.department=? ORDER BY f.name,f.id`,
    [d]
  );
  const closed = new Set(entries.filter(row => row.status === 'closed').map(row => row.family_id));
  return result.map((r) => ({
    ...r, shared: Boolean(r.shared), has_closed: closed.has(r.id),
    remaining: latest.get(r.id)?.remaining ?? serviceAmount(r.opening_due),
  }));
}
async function cash(q, d) {
  const collected = await q.get(
    `SELECT COALESCE(SUM(x.amount),0) AS n FROM building_payments x JOIN building_charges c ON c.id=x.charge_id
 JOIN building_periods p ON p.id=c.period_id LEFT JOIN building_payment_reversals r ON r.payment_id=x.id
 WHERE p.department=? AND r.payment_id IS NULL`,
    [d]
  );
  const transfers = await q.all(
    `SELECT t.id,t.department,t.amount,t.status,t.transaction_id,t.created_at,u.name AS sender,
 v.name AS receiver,COALESCE(b.decision_date,x.date) AS decision_date,b.note
 FROM building_transfers t LEFT JOIN building_transfer_decisions b ON b.transfer_id=t.id
 JOIN users u ON u.id=t.created_by LEFT JOIN users v ON v.id=t.accepted_by LEFT JOIN transactions x ON x.id=t.transaction_id
 WHERE t.department=? ORDER BY t.id DESC`,
    [d]
  );
  const total = (status) => transfers.filter((t) => t.status === status).reduce((n, t) => n + cents(t.amount), 0);
  const pending = total('pending'),
    accepted = total('accepted');
  return {
    collected: Number(collected.n),
    pending: pending / 100,
    accepted: accepted / 100,
    available: (cents(collected.n) - pending - accepted) / 100,
    transfers,
  };
}
// Handovers are pooled per department. Reserve active receipts oldest first.
// With department writes serialized, payment IDs give a stable order even when
// two receipts have the same timestamp. A later receipt cannot free an older one.
async function touchesHandover(q, department, firstPaymentId) {
  const row = await q.get(
    `SELECT
       (SELECT COALESCE(SUM(t.amount),0) FROM building_transfers t
        WHERE t.department=? AND t.status IN ('pending','accepted')) AS committed,
       COALESCE(SUM(x.amount),0) AS earlier
     FROM building_payments x
     JOIN building_charges c ON c.id=x.charge_id
     JOIN building_periods p ON p.id=c.period_id
     LEFT JOIN building_payment_reversals r ON r.payment_id=x.id
     WHERE p.department=? AND r.payment_id IS NULL AND x.id<?`,
    [department, department, firstPaymentId]
  );
  // If even one cent of the earliest affected receipt is committed, block the entire action.
  return cents(row.earlier) < cents(row.committed);
}

async function statement(q, d, id) {
  const family = await q.get(
    `SELECT f.id,f.name,f.reference_code,s.active,s.initial_reading,s.opening_due FROM building_families f
 JOIN building_subscriptions s ON s.family_id=f.id WHERE s.department=? AND f.id=?`,
    [d, id]
  );
  if (!family) return null;
  const rows = await ledger(q, d, id);
  const payments = await q.all(
    `SELECT x.id,x.charge_id,p.starts,x.amount AS received_amount,COALESCE(x.applied_amount,CEIL(x.amount)) AS amount,x.allocation,x.created_at,u.name AS author,r.reason AS reversal,r.created_at AS reversed_at,v.name AS reversed_by
 FROM building_payments x JOIN building_charges c ON c.id=x.charge_id JOIN building_periods p ON p.id=c.period_id JOIN users u ON u.id=x.created_by
 LEFT JOIN building_payment_reversals r ON r.payment_id=x.id LEFT JOIN users v ON v.id=r.created_by
 WHERE p.department=? AND c.family_id=? ORDER BY x.id DESC`,
    [d, id]
  );
  const adjustments = await q.all(
    `SELECT a.id,a.charge_id,p.starts,a.amount,a.reason,a.created_at,u.name AS author
 FROM building_adjustments a JOIN building_charges c ON c.id=a.charge_id JOIN building_periods p ON p.id=c.period_id
 JOIN users u ON u.id=a.created_by WHERE p.department=? AND c.family_id=? ORDER BY a.id DESC`,
    [d, id]
  );
  const sum = (key) => decimal(rows.reduce((sum, r) => sum + cents(r[key]), 0));
  return {
    family,
    rows,
    payments,
    adjustments,
    remaining: rows.at(-1)?.remaining ?? serviceAmount(family.opening_due),
    amount: sum('amount'),
    paid: sum('paid'),
    adjustment: sum('adjustment'),
  };
}
module.exports = { listPeriods, chargeRows, ledger, families, cash, statement, touchesHandover };
