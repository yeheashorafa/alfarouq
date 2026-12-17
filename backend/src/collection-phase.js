const phaseKey = department => 'collection_phase_' + department;

async function inTrial(q, d) {
  const row = await q.get('SELECT value FROM settings WHERE `key`=?', [phaseKey(d)]);
  // Unknown values must never authorize destructive cleanup.
  return row?.value === 'trial';
}

// The caller holds the department lock. There is no API to change live back to trial.
async function finishTrial(q, d) {
  return q.run("UPDATE settings SET value='live' WHERE `key`=? AND value='trial'", [phaseKey(d)]);
}
module.exports = {phaseKey,inTrial,finishTrial};
