const { createHash } = require('node:crypto');
const { labels } = require('./accounting');
const { canCleanTrial } = require('./collection-phase');
const { statement, touchesHandover } = require('./ledger');

// The confirmation must describe exactly the subscriptions and payments being removed.
// Rebuild the preview inside the write transaction after locking each affected section.
async function removalPreview(q, id, scope, primary, user, fail) {
  const snapshots = [];
  const sections = [];
  let blocked = '';
  for (const d of scope) {
    const data = await statement(q, d, id);
    if (!data) {
      if (d === primary) fail(404, 'العائلة غير موجودة في هذا القسم.');
      continue;
    }
    const trial = await canCleanTrial(q, d);
    snapshots.push([d, trial, data]);
    if (!trial && data.rows.length)
      blocked = 'الكشوف محمية. لا يمكن حذف عائلة لها كشف مسجّل. يمكنك إيقاف اشتراكها.';
    if (user.role !== 'admin' && data.rows.some(r => r.status === 'closed'))
      blocked = 'للعائلة كشف مغلق. الحذف متاح للمدير فقط.';
    // Statements list payments newest first. Reversed payments no longer fund a handover.
    const first = data.payments.findLast(payment => payment.reversal === null);
    if (first && await touchesHandover(q, d, first.id))
      blocked = 'لا يمكن الحذف لأن جزءًا من المبلغ محجوز أو مسلّم للصندوق.';
    sections.push({
      department: d, count: data.rows.length, paid: data.paid, remaining: data.remaining,
    });
  }
  const version = createHash('sha256').update(JSON.stringify([primary, scope, snapshots])).digest('hex');
  return { version, sections, blocked };
}

async function removeSubscription(q, id, d) {
  // Respect the foreign keys. Never delete a period, a handover or a cash transaction.
  const filter = ' JOIN building_periods p ON p.id=c.period_id WHERE c.family_id=? AND p.department=?';
  const payments = ' JOIN building_payments x ON x.id=r.payment_id JOIN building_charges c ON c.id=x.charge_id';
  const charge = ' JOIN building_charges c ON c.id=x.charge_id';
  await q.run('DELETE r FROM building_payment_reversals r' + payments + filter, [id, d]);
  await q.run('DELETE x FROM building_payments x' + charge + filter, [id, d]);
  await q.run('DELETE x FROM building_adjustments x' + charge + filter, [id, d]);
  await q.run('DELETE c FROM building_charges c' + filter, [id, d]);
  await q.run('DELETE FROM building_subscriptions WHERE family_id=? AND department=?', [id, d]);
}

function registerFamilyRemoval({ route, db, check, checkId, fail, lockFamily, log }) {
  const path = '/:department/families/:id';
  function params(req) {
    const d = check(req.user, req.params.department);
    const id = checkId(req.params.id);
    const scope = req.query.scope ?? 'section';
    if (!['section', 'all'].includes(scope)) fail(400, 'اختر القسم المطلوب.');
    if (scope === 'all' && req.user.role !== 'admin') fail(403, 'حذف العائلة من كل الأقسام للمدير فقط.');
    return { d, id, all: scope === 'all' };
  }

  route('get', path + '/removal', async (req, res) => {
    const { d, id, all } = params(req);
    const scope = all && d !== 'water_external' ? ['services', 'water_internal'] : [d];
    res.json(await db.transaction(q => removalPreview(q, id, scope, d, req.user, fail)));
  });

  route('delete', path, async (req, res) => {
    const { d, id, all } = params(req);
    if (req.body?.confirm !== true || typeof req.body.version !== 'string') fail(400, 'أكّد الحذف أولًا.');
    await db.write(async q => {
      const scope = await lockFamily(q, d, req.user, all);
      const family = await q.get('SELECT name,reference_code FROM building_families WHERE id=? FOR UPDATE', [id]);
      if (!family) fail(404, 'العائلة غير موجودة.');
      const preview = await removalPreview(q, id, scope, d, req.user, fail);
      if (preview.version !== req.body.version || family.name !== req.body.name ||
          family.reference_code !== req.body.reference_code)
        fail(409, 'تغيّرت بيانات العائلة. حدّث الجدول وراجع تفاصيل الحذف.');
      if (preview.blocked) fail(409, preview.blocked);
      for (const s of preview.sections) await removeSubscription(q, id, s.department);
      if (!(await q.get('SELECT 1 FROM building_subscriptions WHERE family_id=? LIMIT 1', [id])))
        await q.run('DELETE FROM building_families WHERE id=?', [id]);
      const details = preview.sections.map(s =>
        labels[s.department] + '، عدد الكشوف ' + s.count + '، المدفوع ' + s.paid + '، المتبقي ' + s.remaining
      );
      await log(req.user.id, 'building_family',
        'حذف اشتراك العائلة #' + id + ' ' + family.name + ' — ' + details.join(' | '), q, preview.sections.map(s => s.department));
    });
    res.json({ ok: true });
  });
}
module.exports = { registerFamilyRemoval };
