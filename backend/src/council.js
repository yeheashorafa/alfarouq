const { normalize, sharedPayer } = require('./payer-accounts');
const { departments, labels } = require('./accounting');
const { listPeriods, ledger, families } = require('./ledger');
const { validId } = require('./validation');
const officials = {
  water_external: ['أبو آدم الحلاق', 'مياه خارجي'],
  water_internal: ['أبو العز شحادة', 'مياه داخلي'],
  services: ['أبو مصعب صبح', 'خدمات'],
};
const scopes = [...departments, 'finance'];
const lookup = name => departments.find(d => normalize(name) === normalize(officials[d][0]));

async function upgrade(q) {
  // Keep historic transaction IDs, amounts, categories, charges and water histories intact.
  const payers = await q.all('SELECT id,name FROM payers WHERE account_code IS NULL ORDER BY id');
  for (const d of departments) {
    const [name, duty] = officials[d];
    const found = payers.filter(p => lookup(p.name) === d);
    if (!found.length)
      found.push({ id: (await q.run('INSERT INTO payers(name,duty) VALUES(?,?)',[name,duty])).insertId });
    for (const p of found) await q.run('UPDATE payers SET duty=? WHERE id=?', [duty,p.id]);
    await q.run('UPDATE building_departments SET payer_id=? WHERE code=?', [found[0].id,d]);
  }
  const water = await q.all("SELECT id,name,role FROM users WHERE role IN ('water_external','water_internal')");
  for (const u of water) {
    const d = lookup(u.name);
    if (d?.startsWith('water_') && d !== u.role) {
      await q.run('UPDATE users SET role=?,session_version=session_version+1 WHERE id=?',[d,u.id]);
      await q.run("INSERT INTO audit_log(action,details) VALUES('building_payer',?)",
        ['تصحيح قسم ' + u.name + ' إلى ' + labels[d]]);
    }
  }
  await q.run(`INSERT INTO transaction_origins(transaction_id,original_category,author_role)
    SELECT t.id,t.category,u.role FROM transactions t LEFT JOIN users u ON u.id=t.created_by`);
  await q.run(`INSERT INTO audit_scopes(audit_id,scope)
    SELECT a.id,u.role FROM audit_log a JOIN users u ON u.id=a.user_id
    WHERE u.role IN ('water_internal','water_external','services','finance')`);
}

// Capture the role at write time, so a later role change cannot move these events.
async function log(uid, action, details, q, subjects = []) {
  const { insertId } = await q.run('INSERT INTO audit_log(user_id,action,details) VALUES(?,?,?)',[uid,action,details]);
  const actor = await q.get('SELECT role FROM users WHERE id=?',[uid]);
  const tags = new Set([actor?.role]);
  for (const item of subjects) {
    if (typeof item === 'number') {
      const p = await q.get('SELECT name,account_code FROM payers WHERE id=?',[item]);
      if (p) tags.add(p.account_code ? 'finance' : lookup(p.name));
    } else tags.add(item);
  }
  for (const tag of tags)
    if (scopes.includes(tag)) await q.run('INSERT INTO audit_scopes(audit_id,scope) VALUES(?,?)',[insertId,tag]);
}
async function logs(q) {
  const groups = {};
  for (const scope of scopes)
    groups[scope] = await q.all(`SELECT a.id,a.action,a.details,u.name AS author,a.created_at AS at
       FROM audit_scopes s JOIN audit_log a ON a.id=s.audit_id LEFT JOIN users u ON u.id=a.user_id
       WHERE s.scope=? ORDER BY s.audit_id DESC LIMIT 15`,[scope]);
  return groups;
}

function register({ app, route, db, getS, HttpError }) {
  route(app,'get','/api/public/:token/council/:section',async (req,res) => {
    res.set('X-Robots-Tag','noindex');
    const d = req.params.section;
    const data = await db.transaction(async q => {
      if (req.params.token !== await getS('share_token',q) || !scopes.includes(d))
        throw new HttpError(404,'الرابط غير صالح');
      if (d === 'finance') {
        const rows = await q.all(`SELECT t.type,t.amount,t.date,t.category,p.account_code,p.name
          FROM transactions t JOIN transaction_origins o ON o.transaction_id=t.id
          JOIN payers p ON p.id=t.payer_id WHERE t.status='active' AND o.author_role='finance'
          ORDER BY t.date DESC,t.id DESC`);
        return { movements: rows.map(r => ({
          type:r.type,date:r.date,amount:Number(r.amount),payer:sharedPayer(r.account_code,r.name),
          category:['خدمات','مياه'].includes(r.category) ? r.category : 'غير مصنّف',source:'حركة يدوية',
        })) };
      }
      const periods = (await listPeriods(q, d))
        .filter(p => !p.empty_closed)
        .map(({id,starts,ends,rate,unit}) => ({id,starts,ends,rate,unit}));
      const selected = req.query.period;
      const period = selected === undefined ? periods[0] :
        validId(selected) && periods.find(p => p.id === Number(selected));
      if (selected !== undefined && !period) throw new HttpError(404,'الكشف غير موجود');
      // Never serialize raw statements, notes, logins, references or payment identifiers.
      const entries = await ledger(q,d);
      const rows = entries.filter(r => r.period_id === period?.id).map(r => ({
        name:r.family_name,previous:r.previous_reading,reading:r.current_reading,usage:r.consumption,
        ...(r.fills?.length > 1 ? {fills:r.fills.map(x => ({
          previous:x.previous_reading,reading:x.current_reading,usage:x.consumption,amount:x.amount,
        }))} : {}),
        amount:r.amount,previous_due:r.previous_due,adjustment:r.adjustment,paid:r.paid,
        remaining:r.remaining,current_remaining:r.current_remaining,
      }));
      const directory = (await families(q,d,entries)).map(f => ({
        name:f.name,active:!!f.active,remaining:f.remaining,
      }));
      return { periods, period:period || null, rows, families:directory };
    });
    res.json(data);
  });
}
module.exports = { upgrade, log, logs, register };
