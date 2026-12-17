const { validAmount } = require('./validation');
const { validReading, cents, serviceAmount } = require('./accounting');
const { families } = require('./ledger');
const location = (d) => (d === 'water_external' ? 'external' : 'internal');
const trim = (v) => (typeof v === 'string' ? v.trim() : '');

function familyData(b, d, fail) {
  const name = trim(b.name),
    ref = trim(b.reference_code ?? '');
  const initial = b.initial_reading ?? 0,
    opening = b.opening_due ?? 0,
    active = b.active ?? true;
  if (
    !name ||
    name.length > 120 ||
    ref.length > 60 ||
    typeof (b.reference_code ?? '') !== 'string' ||
    !validReading(initial) ||
    (d === 'services' && initial !== 0) ||
    !(opening === 0 || validAmount(opening)) ||
    typeof active !== 'boolean'
  )
    fail(400, 'بيانات العائلة أو الرصيد أو القراءة غير صحيحة');
  return { name, reference_code: ref, initial_reading: initial, opening_due: opening, active };
}
async function addCharge(q, p, f) {
  const services = p.department === 'services';
  const external = p.department === 'water_external';
  const prev = services || external
    ? null
    : await q.get(
        `SELECT c.current_reading FROM building_charges c JOIN building_periods p ON p.id=c.period_id
   WHERE c.family_id=? AND p.department=? AND p.starts<? AND c.current_reading IS NOT NULL ORDER BY p.starts DESC LIMIT 1`,
        [f.id, p.department, p.starts]
      );
  // Only internal meters carry forward. A paused row is debt-only and needs no input.
  const reading = services ? null : external ? (f.active ? null : 0) : (prev?.current_reading ?? f.initial_reading);
  // Paused accounts with arrears can still settle, with zero new charges or consumption.
  await q.run(
    'INSERT INTO building_charges(period_id,family_id,family_name,previous_reading,current_reading,amount,chargeable) VALUES(?,?,?,?,?,?,?)',
    [p.id, f.id, f.name, reading, f.active ? null : reading, services && f.active ? serviceAmount(p.rate) : 0, Number(f.active)]
  );
}
async function subscribe(q, d, b, fail) {
  const f = familyData(b, d, fail);
  const result = await q.run(
    'INSERT INTO building_families(name,location,reference_code) VALUES(?,?,?) ON DUPLICATE KEY UPDATE id=LAST_INSERT_ID(id)',
    [f.name, location(d), f.reference_code]
  );
  const id = result.insertId;
  if (await q.get('SELECT family_id FROM building_subscriptions WHERE family_id=? AND department=?', [id, d]))
    fail(409, 'الاشتراك موجود مسبقًا');
  await q.run(
    'INSERT INTO building_subscriptions(family_id,department,initial_reading,opening_due,active) VALUES(?,?,?,?,?)',
    [id, d, f.initial_reading, f.opening_due, Number(f.active)]
  );
  const p = await q.get("SELECT * FROM building_periods WHERE department=? AND status='open'", [d]);
  if (p && (f.active || cents(f.opening_due))) await addCharge(q, p, { ...f, id });
  return id;
}
async function populate(q, p) {
  for (const f of await families(q, p.department)) {
    if (f.active || cents(f.remaining) > 0) await addCharge(q, p, f);
  }
}
async function directory(q, d) {
  return q.all(
    `SELECT f.id,f.name,f.reference_code FROM building_families f
 LEFT JOIN building_subscriptions s ON s.family_id=f.id AND s.department=?
 WHERE f.location=? AND f.active=1 AND s.family_id IS NULL ORDER BY f.name,f.id`,
    [d, location(d)]
  );
}
module.exports = { familyData, subscribe, populate, directory, location, trim };
