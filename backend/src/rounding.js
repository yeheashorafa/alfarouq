const { departments, cents, whole, decimal } = require('./accounting');
const { ledger } = require('./ledger');

// Split an already rounded credit among its original receipts. Rounding the running
// totals avoids turning two half-shekel instalments into two whole shekels.
function split(receipts, target) {
  let sum = 0, applied = 0;
  return receipts.map(({id,amount}, i) => {
    sum += cents(amount);
    const next = i === receipts.length - 1 ? target : Math.min(target,whole(sum));
    const result = {id, amount:decimal(next - applied)};
    applied = next;
    return result;
  });
}

// Run once, transactionally with migration 8. Retain the original payments for
// reconciliation and handover protection. The sheet uses the applied amounts.
async function upgrade(q) {
  for (const department of departments) {
    const old = await ledger(q, department, null, true);
    const roll = new Map();
    for (const r of old) {
      const prior = roll.get(r.family_id) ?? whole(cents(r.opening_due));
      const fee = whole(cents(r.amount));
      const adjustment = whole(cents(r.adjustment));
      // Independent rounding of a fee, debt and waiver must never reopen a fully waived bill.
      const due = cents(r.total_due) === 0 ? 0 : Math.max(0,prior + fee + adjustment);
      const delta = due - (prior + fee + adjustment);
      if (delta) await q.run('UPDATE building_charges SET rounding_delta=? WHERE id=?',[decimal(delta),r.id]);
      const past = Math.max(0,prior + Math.min(0,adjustment + delta));
      const current = due - past;
      let credited = 0;
      if (cents(r.paid)) {
        const payments = await q.all(
          'SELECT x.id,x.amount,x.allocation FROM building_payments x LEFT JOIN building_payment_reversals v ' +
          'ON x.id=v.payment_id WHERE x.charge_id=? AND v.payment_id IS NULL ORDER BY x.id',[r.id]);
        const direct = payments.filter(p => p.allocation === 'current');
        const other = payments.filter(p => p.allocation !== 'current');
        // A fully settled bill must stay settled, even across multiple old weeks.
        const oldPaid = cents(r.previous_remaining) ? Math.min(past,whole(cents(r.previous_paid))) : past;
        const newPaid = cents(r.current_remaining) ?
          Math.min(current,whole(cents(r.paid) - cents(r.previous_paid))) : current;
        const directCredit = other.length ? Math.min(newPaid,whole(cents(r.current_only))) : newPaid;
        const otherCredit = other.length ? oldPaid + newPaid - directCredit : 0;
        credited = directCredit + otherCredit;
        for (const item of [...split(direct,directCredit), ...split(other,otherCredit)]) {
          await q.run('UPDATE building_payments SET applied_amount=? WHERE id=?',[item.amount,item.id]);
        }
      }
      roll.set(r.family_id,due - credited);
    }
    await ledger(q,department);
  }
}
module.exports = {upgrade};
