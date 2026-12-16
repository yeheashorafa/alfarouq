// Classify only the legacy account. Later edits always use the chosen payer ID.
const accounts = {
  karim_services: ['أبو كريم الشرفا خدمات', 'خدمات'],
  karim_water: ['أبو كريم الشرفا مياه', 'مياه'],
  karim_review: ['أبو كريم الشرفا — بحاجة لمراجعة', 'بحاجة لمراجعة'],
};
function normalize(value) {
  return String(value ?? '')
    .normalize('NFKC')
    .replace(/[\u064b-\u065f\u0670ـ]/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}
function classify(category, note, department) {
  if (department === 'services') return 'karim_services';
  if (['water_external', 'water_internal'].includes(department)) return 'karim_water';
  const words = normalize(category + ' ' + (note || ''))
    .split(' ')
    .map((w) => w.replace(/^(?:[وفب]?ال|[وف]?لل)/, ''));
  const water = words.some((w) =>
    /^(مياه|ميه|مي|ماء|مويه|ميا|صهريج|تنكر|تناكر|صهاريج|تحليه|water)$/.test(w.toLowerCase())
  );
  const services = words.some((w) =>
    /^(خدمه|خدمات|نظافه|تنظيف|حارس|حراسه|كهرباء|كهربا|درج|مصعد|اناره|لمبات|بواب|services?)$/.test(
      w.toLowerCase()
    )
  );
  if (water && services) return 'karim_review';
  if (water) return 'karim_water';
  if (services) return 'karim_services';
  return 'karim_review';
}

async function splitAccounts(q) {
  const payers = await q.all('SELECT id,name,account_code FROM payers ORDER BY id FOR UPDATE');
  const old = payers.filter((p) => normalize(p.name) === 'ابو كريم الشرفا' && !p.account_code);
  const ids = {};
  for (const [code, [name, duty]] of Object.entries(accounts)) {
    const found =
      payers.find((p) => p.account_code === code) ||
      payers.find((p) => !p.account_code && normalize(p.name) === normalize(name)) ||
      (code === 'karim_review' && old[0]);
    if (found) {
      await q.run('UPDATE payers SET name=?,duty=?,account_code=? WHERE id=?', [name, duty, code, found.id]);
      ids[code] = found.id;
    } else {
      ids[code] = (
        await q.run('INSERT INTO payers(name,duty,account_code) VALUES(?,?,?)', [name, duty, code])
      ).insertId;
    }
  }
  for (const payer of old) {
    const rows = await q.all(
      'SELECT t.id,t.category,t.note,b.department FROM transactions t LEFT JOIN building_transfers b ON b.transaction_id=t.id WHERE t.payer_id=? FOR UPDATE',
      [payer.id]
    );
    for (const t of rows) {
      const id = ids[classify(t.category, t.note, t.department)];
      if (id !== payer.id) await q.run('UPDATE transactions SET payer_id=? WHERE id=?', [id, t.id]);
    }
    await q.run("UPDATE building_departments SET payer_id=IF(code='services',?,?) WHERE payer_id=?", [
      ids.karim_services,
      ids.karim_water,
      payer.id,
    ]);
    // Any duplicate legacy IDs have now been detached from both referencing tables.
    if (payer.id !== ids.karim_review) await q.run('DELETE FROM payers WHERE id=?', [payer.id]);
  }
}
// Only these official labels may be included in the shared members' statement.
const publicNames = new Map(
  ['أبو آدم الحلاق', 'أبو العز شحادة', 'أبو مصعب صبح'].map((name) => [normalize(name), name])
);
function sharedPayer(code, name) {
  if (code === 'karim_services' || code === 'karim_water') return accounts[code][0];
  if (code === 'karim_review') return 'غير مصنّف';
  return publicNames.get(normalize(name)) || 'مسؤول آخر';
}
module.exports = { normalize, accounts, classify, splitAccounts, sharedPayer };
