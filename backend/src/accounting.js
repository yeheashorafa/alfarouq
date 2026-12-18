const { validAmount, validDate } = require('./validation');

const departments = ['water_internal', 'water_external', 'services'];
const labels = { water_internal: 'المياه الداخلية', water_external: 'المياه الخارجية', services: 'الخدمات' };
const manager = (u) => ['admin', 'finance'].includes(u.role);
const allowed = (u, d) => departments.includes(d) && (manager(u) || u.role === d);
const uuid = (v) =>
  typeof v === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(v);
function scaled(v, scale) {
  const n = Math.round(Number(v ?? 0) * scale);
  if (!Number.isSafeInteger(n)) throw new RangeError('Amount out of range');
  return n;
}
const cents = (v) => scaled(v, 100);
const units = (v) => scaled(v, 1000);
const decimal = (v) => (v / 100).toFixed(2);
const validReading = (v) =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1e10 && Number(v.toFixed(3)) === v;
const signedAmount = (v) => typeof v === 'number' && validAmount(Math.abs(v));
// CEIL the final charge in shekels. Keep meter ticks and tariff cents exact.
const whole = value => Math.ceil(value / 100) * 100;
const serviceAmount = rate => decimal(whole(cents(rate)));
function waterAmount(previous, current, rate) {
  return waterTotal(units(current) - units(previous),rate);
}
// Add all meter ticks on the bill before applying the ceiling.
function waterTotal(delta, rate) {
  if (!Number.isSafeInteger(delta) || delta < 0) throw new RangeError('Reading decreased');
  const amount = ((BigInt(delta) * BigInt(cents(rate)) + 99999n) / 100000n) * 100n;
  if (amount > 99999999999999n) throw new RangeError('DECIMAL(14,2) overflow');
  return decimal(Number(amount));
}
// V8 already rounded some rows down to an integer. Recover the exact basis
// from the tariff and meter readings without rewriting historical inputs.
function billAmount(r) {
  if (r.department === 'services') {
    return (r.chargeable ?? cents(r.amount)) ? serviceAmount(r.rate) : '0.00';
  }
  if (r.current_reading === null || r.previous_reading === null) return serviceAmount(r.amount);
  return waterAmount(r.previous_reading, r.current_reading, r.rate);
}
// Readings are measured seven days apart. A service bill covers a calendar month.
function periodEnd(d, starts) {
  if (!departments.includes(d) || !validDate(starts)) return null;
  const end = new Date(starts);
  if (d === 'services') {
    if (!starts.endsWith('-01')) return null;
    end.setUTCMonth(end.getUTCMonth() + 1, 0);
  } else {
    end.setUTCDate(end.getUTCDate() + 7);
  }
  return end.getUTCFullYear() <= 9999 ? end.toISOString().slice(0, 10) : null;
}
function validPeriod(d, starts, ends, rate) {
  return validDate(ends) && validAmount(rate) && periodEnd(d, starts) === ends;
}

// Walk each subscription exactly once. Opening debt is a seed, never a recurring charge.
// Only explicit current-period payments bypass old debt. Reversals are excluded in ledger().
function balances(entries) {
  const byFamily = new Map();
  return entries.map((row) => {
    const previous = byFamily.get(row.family_id) ?? cents(row.opening_due);
    const paid = cents(row.paid),
      change = cents(row.adjustment);
    const due = previous + cents(row.amount) + change;
    const remaining = due - paid;
    if (remaining < 0) throw new RangeError('Overpaid period');
    const priorNet = Math.max(0, previous + Math.min(0, change));
    const paidOnPrior = Math.min(paid - cents(row.current_only), priorNet);
    const priorLeft = priorNet - paidOnPrior;
    if (paidOnPrior < 0 || priorLeft > remaining) throw new RangeError('Current charge overpaid');
    byFamily.set(row.family_id, remaining);
    const consumption =
      row.current_reading === null
        ? null
        : row.consumption ?? ((units(row.current_reading) - units(row.previous_reading)) / 1000).toFixed(3);
    return {
      ...row,
      previous_due: decimal(previous),
      total_due: decimal(due),
      remaining: decimal(remaining),
      previous_paid: decimal(paidOnPrior),
      previous_remaining: decimal(priorLeft),
      current_remaining: decimal(remaining - priorLeft),
      consumption,
      payment_status: remaining === 0 ? 'paid' : paid > 0 ? 'partial' : 'unpaid',
    };
  });
}
module.exports = {
  departments,
  labels,
  manager,
  allowed,
  uuid,
  cents,
  units,
  decimal,
  validReading,
  signedAmount,
  whole,
  serviceAmount,
  billAmount,
  waterAmount,
  waterTotal,
  periodEnd,
  validPeriod,
  balances,
};
