const {createHash} = require('node:crypto');
const {units, cents, validReading, waterTotal, billAmount} = require('./accounting');

// Load all additional pairs for a sheet or family in a single query.
async function loadExtras(q, {family, period} = {}) {
  const filters = [], args = [];
  if (family != null) { filters.push('c.family_id=?'); args.push(family); }
  if (period != null) { filters.push('c.period_id=?'); args.push(period); }
  const rows = await q.all(
    'SELECT x.charge_id,x.previous_reading,x.current_reading FROM building_external_fills x ' +
    'JOIN building_charges c ON c.id=x.charge_id ' +
    (filters.length ? 'WHERE ' + filters.join(' AND ') + ' ' : '') +
    'ORDER BY x.charge_id,x.fill_no',args);
  const map = new Map();
  for (const {charge_id,...pair} of rows) {
    if (!map.has(charge_id)) map.set(charge_id,[]);
    map.get(charge_id).push(pair);
  }
  return map;
}

function version(row, extras) {
  const pairs = [row,...extras].map(x => [x.previous_reading,x.current_reading]);
  return createHash('sha256').update(JSON.stringify([row.id,row.rate,pairs])).digest('hex');
}

function externalBill(row, extras = []) {
  const fill_version = version(row,extras);
  if (row.current_reading == null || row.previous_reading == null) {
    if (extras.length) throw new RangeError('Missing first reading');
    return {fills:[],fill_version,amount:billAmount(row)};
  }
  let total = 0;
  const fills = [row,...extras].map(({previous_reading,current_reading}) => {
    const delta = units(current_reading) - units(previous_reading);
    if (delta < 0) throw new RangeError('Reading decreased');
    total += delta;
    // 3 meter decimals and 2 tariff decimals. Never round an intermediate fill.
    const raw = (BigInt(delta) * BigInt(cents(row.rate))).toString().padStart(6,'0');
    const amount = raw.slice(0,-5) + '.' + raw.slice(-5);
    return {previous_reading,current_reading,consumption:(delta/1000).toFixed(3),amount};
  });
  return {fills,fill_version,consumption:(total/1000).toFixed(3),amount:waterTotal(total,row.rate)};
}

// Called with department and charge locks held. Reject stale editors and replace
// the entire list atomically, together with the first pair and the verified bill.
async function updateExtras(q, row, body, fail) {
  const saved = await q.all(
    'SELECT previous_reading,current_reading FROM building_external_fills WHERE charge_id=? ORDER BY fill_no FOR UPDATE',
    [row.id]);
  if ((saved.length || body.extra_readings !== undefined || body.expected_fills !== undefined) &&
      version(row,saved) !== body.expected_fills)
    fail(409,'تغيّرت التعبئات أو السعر. حدّث الكشف قبل الحفظ.');
  if (body.extra_readings === undefined) return saved;
  const pairs = body.extra_readings;
  if (!Array.isArray(pairs) || (pairs.length && body.current_reading == null))
    fail(400,'أدخل قراءتي التعبئة الأولى.');
  for (const [i,pair] of pairs.entries()) {
    if (!validReading(pair?.previous_reading) || !validReading(pair?.current_reading) ||
        pair.current_reading < pair.previous_reading)
      fail(400,'تحقق من القراءتين في التعبئة رقم ' + (i+2) + '.');
  }
  if (pairs.length === saved.length && pairs.every((pair,i) =>
    pair.previous_reading === Number(saved[i].previous_reading) &&
    pair.current_reading === Number(saved[i].current_reading))) return saved;
  await q.run('DELETE FROM building_external_fills WHERE charge_id=?',[row.id]);
  if (pairs.length) {
    const params = pairs.flatMap((x,i)=>[row.id,i+2,x.previous_reading,x.current_reading]);
    await q.run('INSERT INTO building_external_fills(charge_id,fill_no,previous_reading,current_reading) VALUES ' +
      pairs.map(()=>'(?,?,?,?)').join(','),params);
  }
  return pairs;
}

module.exports = {loadExtras,externalBill,updateExtras};
