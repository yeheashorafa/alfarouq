const { createHash } = require('node:crypto');
const { departments, labels, cents, decimal } = require('./accounting');
const { canCleanTrial, finishTrial } = require('./collection-phase');
const { listPeriods, touchesHandover } = require('./ledger');

function adminDepartment(req, fail) {
  if (req.user.role !== 'admin') fail(403, 'إدارة الحذف للمدير فقط.');
  const d = req.params.department;
  if (!departments.includes(d)) fail(400, 'اختر قسمًا صحيحًا.');
  return d;
}

// Recheck the session after waiting for concurrent section writes.
async function requireCurrentAdmin(q, user, fail) {
  const admin = await q.get(
    "SELECT id FROM users WHERE id=? AND active=1 AND role='admin' AND session_version=? FOR UPDATE",
    [user.id, user.session_version]
  );
  if (!admin) fail(403, 'تغيّرت صلاحية الحساب. سجّل الدخول مجددًا.');
}

// Both preview and deletion use this scope. No implicit bulk action for an invalid ID.
function selection(d, target) {
  return target === 'all'
    ? { where: 'p.department=?', args: [d] }
    : { where: 'p.department=? AND p.id=?', args: [d, target] };
}

async function subscriptions(q, department) {
  return q.all(
    `SELECT f.id,f.name,f.reference_code,s.initial_reading,s.opening_due,s.active,
       EXISTS(SELECT 1 FROM building_subscriptions x WHERE x.family_id=f.id AND x.department<>s.department) AS shared
     FROM building_subscriptions s JOIN building_families f ON f.id=s.family_id
     WHERE s.department=? ORDER BY f.id`,
    [department]
  );
}

async function inspect(q, department, target, fail) {
  const trial = await canCleanTrial(q,department);
  const all = target === 'all';
  const list = await listPeriods(q, department);
  const periods = list.filter(p => all || p.id === target);
  if (!periods.length && !all) fail(404, 'الكشف غير موجود في هذا القسم.');
  const { where, args } = selection(department, target);
  const records = ' JOIN building_periods p ON p.id=c.period_id WHERE ' + where;
  const charges = await q.all('SELECT c.* FROM building_charges c' + records + ' ORDER BY c.id', args);
  const fills = department === 'water_external' ? await q.all(
    'SELECT x.* FROM building_external_fills x JOIN building_charges c ON c.id=x.charge_id' +
      records + ' ORDER BY x.charge_id,x.fill_no',args
  ) : [];
  const adjustments = await q.all(
    'SELECT a.* FROM building_adjustments a JOIN building_charges c ON c.id=a.charge_id' +
      records + ' ORDER BY a.id', args
  );
  const payments = await q.all(
    `SELECT x.id,x.charge_id,x.amount,x.allocation,x.created_by,r.payment_id AS reversed
       FROM building_payments x
       LEFT JOIN building_payment_reversals r ON r.payment_id=x.id
       JOIN building_charges c ON c.id=x.charge_id` + records + ' ORDER BY x.id', args
  );
  const active = payments.filter(p => p.reversed === null);
  const paid = decimal(active.reduce((n, p) => n + cents(p.amount), 0));
  const familyIds = new Set(charges.map(c => c.family_id));
  let families = [];
  if (trial && (all || familyIds.size)) {
    const enrolled = await subscriptions(q,department);
    if (all) {
      families = enrolled;
    } else {
      const others = await q.all(
        `SELECT DISTINCT c.family_id FROM building_charges c JOIN building_periods p ON p.id=c.period_id
         WHERE p.department=? AND p.id<>?`, [department,target]
      );
      const keep = new Set(others.map(c => c.family_id));
      families = enrolled.filter(f => familyIds.has(f.id) && !keep.has(f.id));
    }
  }
  if (!periods.length && !families.length) fail(404, 'لا توجد بيانات لحذفها في هذا القسم.');
  let blocked = '';
  if (active.length && await touchesHandover(q,department,active[0].id))
    blocked = 'لا يمكن الحذف لأن جزءًا من المبلغ محجوز أو مسلّم للصندوق.';
  else if (!trial && charges.length)
    blocked = 'الكشوف محمية. يمكن حذف الكشوف الفارغة فقط.';
  else if (!all && charges.length && list.some(p => p.starts > periods[0].starts && p.has_rows))
    blocked = 'يوجد كشف أحدث فيه بيانات. احذف آخر كشف أولًا أو اختر حذف الكل في هذا القسم.';

  // Bind confirmation to the exact content, including reversals and zero-value edits.
  const version = createHash('sha256')
    .update(JSON.stringify([department,target,trial,periods,charges,fills,adjustments,payments,families,blocked]))
    .digest('hex');
  const preview = {
    department, version, blocked, trial, count:periods.length,
    starts:periods.at(-1)?.starts ?? null, ends:periods[0]?.ends ?? null,
    rows:charges.length, readings:charges.filter(c => c.current_reading !== null).length + fills.length,
    payments:active.length, reversals:payments.length-active.length, adjustments:adjustments.length, paid,
    families:families.length, kept:!all && trial ? familyIds.size-families.length : 0,
    shared:families.filter(f=>f.shared).length,
  };
  return {preview,families};
}

async function erase(q, department, target, families) {
  const {where, args} = selection(department,target);
  const join = ' JOIN building_charges c ON c.id=x.charge_id JOIN building_periods p ON p.id=c.period_id WHERE ' + where;
  await q.run('DELETE r FROM building_payment_reversals r JOIN building_payments x ON x.id=r.payment_id' + join, args);
  await q.run('DELETE x FROM building_payments x' + join, args);
  await q.run('DELETE x FROM building_adjustments x' + join, args);
  await q.run('DELETE c FROM building_charges c JOIN building_periods p ON p.id=c.period_id WHERE ' + where, args);
  const result = await q.run('DELETE p FROM building_periods p WHERE ' + where, args);

  // Only remove identities that lost their final subscription in this operation.
  for (let i=0; i<families.length; i+=250) {
    const ids = families.slice(i,i+250).map(f => f.id);
    const placeholders = ids.map(() => '?').join(',');
    await q.run('DELETE FROM building_subscriptions WHERE department=? AND family_id IN (' + placeholders + ')',
      [department,...ids]);
    await q.run(`DELETE f FROM building_families f
      LEFT JOIN building_subscriptions s ON s.family_id=f.id
      WHERE s.family_id IS NULL AND f.id IN (` + placeholders + ')',ids);
  }
  return result.affectedRows;
}

function registerPeriodRemoval({ route, db, checkId, fail, lock, lockFamily, log }) {
  route('post','/:department/finish-trial',async (req,res) => {
    const d = adminDepartment(req,fail);
    if (req.body?.confirm !== true || req.body.department !== d)
      fail(400,'أكّد بدء العمل الفعلي في هذا القسم.');
    await db.write(async q => {
      await lock(q,d,req.user);
      await requireCurrentAdmin(q,req.user,fail);
      const result = await finishTrial(q,d);
      if (result.affectedRows !== 1) fail(409,'العمل الفعلي بدأ مسبقًا في هذا القسم.');
      await log(req.user.id,'building_period','بدء العمل الفعلي في ' + labels[d] + ' وقفل حذف الكشوف المسجّلة',q,[d]);
    });
    res.json({ok:true});
  });
  const path = '/:department/period-removal/:target';
  function params(req) {
    const department = adminDepartment(req,fail);
    const target = req.params.target === 'all' ? 'all' : checkId(req.params.target);
    return {department,target};
  }
  route('get',path,async (req,res) => {
    const {department,target} = params(req);
    const {preview} = await db.transaction(q => inspect(q,department,target,fail));
    res.json(preview);
  });
  route('delete',path,async (req,res) => {
    const {department,target} = params(req);
    if (req.body?.confirm !== true || typeof req.body.version !== 'string')
      fail(400,'راجع تفاصيل الكشف وأكّد الحذف.');
    await db.write(async q => {
      // Shared identity locks follow the existing order. Only one department is removed.
      await lockFamily(q,department,req.user,true);
      await requireCurrentAdmin(q,req.user,fail);
      const {preview:s, families} = await inspect(q,department,target,fail);
      if (s.blocked) fail(409,s.blocked);
      if (s.version !== req.body.version)
        fail(409,'تغيّرت البيانات. أغلق النافذة وراجع الأرقام الجديدة قبل الحذف.');
      const deleted = await erase(q,department,target,families);
      if (deleted !== s.count) fail(409,'تغيّرت الكشوف. لم يتم الحذف.');
      await log(req.user.id,'building_period',
        'حذف ' + (target === 'all' ? 'كل كشوف ' : 'كشف #' + target + ' في ') + labels[department] +
        (s.starts ? ' من ' + s.starts + ' إلى ' + s.ends : '') + '، الكشوف ' + s.count +
        '، الاشتراكات ' + s.families + '، القراءات ' + s.readings + '، الدفعات ' + s.payments +
        ' بمجموع ' + s.paid + ' ₪، التسويات ' + s.adjustments, q, [department]);
    });
    res.json({ok:true});
  });
}
module.exports = {registerPeriodRemoval};
