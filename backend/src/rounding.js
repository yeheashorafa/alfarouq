const { departments, cents, whole, decimal, billAmount, balances } = require('./accounting');
const { ledger, chargeRows } = require('./ledger');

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

// Reconstruct the settled/unsettled state as it appeared immediately before
// migration 9. Do not run the old migration on databases that skipped v8.
function beforeCeiling(rows, fromNearest) {
  if (!fromNearest) return balances(rows);
  const nearest = value => Math.sign(value) * Math.floor((Math.abs(value) + 50) / 100) * 100;
  return balances(rows.map(r => ({
    ...r, amount:decimal(nearest(cents(r.amount))),
    opening_due:decimal(nearest(cents(r.opening_due))),
    adjustment:decimal(nearest(cents(r.adjustment)) + cents(r.rounding_delta)),
  })));
}

const sum = receipts => receipts.reduce((total,x) => total + cents(x.amount),0);

function credits(previous, past, current, payments) {
  const direct = payments.filter(p => p.allocation === 'current');
  const other = payments.filter(p => p.allocation !== 'current');
  const paidBefore = cents(previous.previous_paid);
  const pastPaidOff = paidBefore > 0 && !cents(previous.previous_remaining);
  const currentPaidOff = cents(previous.paid) > paidBefore && !cents(previous.current_remaining);
  const pastCredit = pastPaidOff ? past : Math.min(past,whole(sum(other)));
  const remainingReceipts = Math.max(0,whole(sum(payments)) - pastCredit);
  const currentCredit = currentPaidOff ? current :
    Math.min(current,Math.max(whole(sum(direct)),remainingReceipts));
  const directCredit = other.length ? Math.min(currentCredit,whole(sum(direct))) : currentCredit;
  return [
    ...split(direct,directCredit),
    ...split(other,pastCredit + currentCredit - directCredit),
  ];
}

// Keep original receipts and transfers untouched. Only the statement credits
// and the offset for historical waivers change, under the migration transaction.
async function upgrade(q, {fromNearest}) {
  for (const d of departments) {
    const rows = await chargeRows(q,d);
    const old = beforeCeiling(rows,fromNearest);
    const roll = new Map();
    for (const [i,r] of rows.entries()) {
      const prior = roll.get(r.family_id) ?? whole(cents(r.opening_due));
      const fee = cents(billAmount(r));
      const adjustment = whole(cents(r.adjustment));
      // A positive fee previously rounded to zero is not a waiver.
      const waived = !cents(old[i].total_due) && cents(old[i].adjustment) < 0;
      const due = waived ? 0 : Math.max(0,prior + fee + adjustment);
      const delta = due - (prior + fee + adjustment);
      if (delta !== cents(r.rounding_delta))
        await q.run('UPDATE building_charges SET rounding_delta=? WHERE id=?',[decimal(delta),r.id]);
      const past = Math.max(0,prior + Math.min(0,adjustment + delta));
      let applied = 0;
      if (r.last_payment_id !== null) {
        const payments = await q.all(
          'SELECT x.id,x.amount,x.allocation,x.applied_amount FROM building_payments x ' +
          'LEFT JOIN building_payment_reversals v ON v.payment_id=x.id ' +
          'WHERE x.charge_id=? AND v.payment_id IS NULL ORDER BY x.id',[r.id]);
        const projected = credits(old[i],past,due - past,payments);
        const existing = new Map(payments.map(p=>[p.id,p.applied_amount]));
        for (const item of projected) {
          if (existing.get(item.id) !== item.amount)
            await q.run('UPDATE building_payments SET applied_amount=? WHERE id=?',[item.amount,item.id]);
        }
        applied = sum(projected);
      }
      roll.set(r.family_id,due - applied);
    }
    await ledger(q,d);
  }
}
module.exports = {upgrade};
