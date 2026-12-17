const { departments, cents, whole, decimal, billAmount, balances } = require('./accounting');
const { ledger, chargeRows } = require('./ledger');

// Apply the same ceiling to each receipt as the live payment endpoint. Cap
// the credits at the bill and attach any legacy settlement difference to the last receipt.
function split(receipts, target) {
  let remaining = target;
  return receipts.map(({id,amount}, i) => {
    const credit = i === receipts.length - 1 ? remaining : Math.min(remaining,whole(cents(amount)));
    remaining -= credit;
    return {id, amount:decimal(credit)};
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
const roundedSum = receipts => receipts.reduce((total,x) => total + whole(cents(x.amount)),0);

function credits(previous, past, current, payments) {
  const direct = payments.filter(p => p.allocation === 'current');
  const other = payments.filter(p => p.allocation !== 'current');
  const paidBefore = cents(previous.previous_paid);
  const pastPaidOff = paidBefore > 0 && !cents(previous.previous_remaining);
  const currentPaidOff = cents(previous.paid) > paidBefore && !cents(previous.current_remaining);
  const directTotal = roundedSum(direct);
  const otherTotal = roundedSum(other);
  const pastCredit = pastPaidOff ? past : Math.min(past,otherTotal);
  const remainingReceipts = directTotal + Math.max(0,otherTotal - pastCredit);
  const currentCredit = currentPaidOff ? current :
    Math.min(current,Math.max(whole(cents(previous.paid) - paidBefore),remainingReceipts));
  const directCredit = other.length ? Math.min(currentCredit,directTotal) : currentCredit;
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
      const waived = !cents(old[i].total_due) && (cents(old[i].adjustment) < 0 || cents(r.adjustment) < 0);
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
