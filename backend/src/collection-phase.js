const phaseKey = department => 'collection_phase_' + department;

// Keep the explicit, irreversible live switch separate from the safety interlock.
// Count reversed receipts too. An "unpaid" correction must never unlock cleanup.
async function phase(q, d) {
  const row = await q.get('SELECT value FROM settings WHERE `key`=?', [phaseKey(d)]);
  const trial = row?.value === 'trial';
  const paymentProtection = trial && d === 'services' && Boolean(await q.get(
    'SELECT 1 FROM building_payments x JOIN building_charges c ON c.id=x.charge_id ' +
    'JOIN building_periods p ON p.id=c.period_id WHERE p.department=? LIMIT 1', [d]
  ));
  return {trial, paymentProtection};
}

// Missing or unrecognized settings fail closed as well.
async function canCleanTrial(q, d) {
  const state = await phase(q,d);
  return state.trial && !state.paymentProtection;
}

// The caller holds the department lock. There is no API to change live back to trial.
async function finishTrial(q, d) {
  return q.run("UPDATE settings SET value='live' WHERE `key`=? AND value='trial'", [phaseKey(d)]);
}
module.exports = {phaseKey,phase,canCleanTrial,finishTrial};
