const { createHash } = require('node:crypto');
const { validDate, validAmount, validId } = require('./validation');
const { cents, decimal, uuid } = require('./accounting');

// These credits belong to the person who paid for building work. No entry here
// posts to the cash book, utility sheets, or public and financial dashboards.
module.exports = function ({ admin, adminOnly, route, db, HttpError }) {
  const fail = (status, message) => { throw new HttpError(status, message); };
  const clean = (v, limit, optional = false) => {
    if (optional && v == null) return '';
    if (typeof v !== 'string' || (!optional && !v.trim()) || v.trim().length > limit)
      fail(400, 'تحقّق من الاسم والسبب.');
    return v.trim();
  };
  function common(body) {
    if (!validAmount(body.amount) || !validDate(body.date) || !uuid(body.request_id))
      fail(400, 'تحقّق من التاريخ والمبلغ.');
    return {amount:decimal(cents(body.amount)), request_id:body.request_id};
  }
  async function write(user, fn) {
    return db.write(async q => {
      const actor = await q.get(
        "SELECT id FROM users WHERE id=? AND active=1 AND session_version=? AND role='admin' FOR UPDATE",
        [user.id,user.session_version]
      );
      if (!actor) fail(403,'تغيّرت صلاحية الحساب.');
      return fn(q);
    });
  }
  // A retry may acknowledge the same write but cannot use its key for a different amount or account.
  function replay(existing, fields) {
    if (!existing) return;
    if (Object.keys(fields).some(k => existing[k] !== fields[k]))
      fail(409,'تغيّرت تفاصيل الطلب. راجع السجل قبل تكراره.');
    return existing.id;
  }
  // The confirmation covers the actual entries, not just the current balance.
  // Replacing one deduction with another of equal value must invalidate it too.
  function version(record, deductions) {
    const snapshot = [record.id,record.name,record.amount,record.reason,record.paid_on,
      deductions.map(x => [x.id,x.category,x.amount,x.reason,x.deducted_on])];
    return createHash('sha256').update(JSON.stringify(snapshot)).digest('hex');
  }
  // Keep only the retired request key in the private audit trail. A delayed retry
  // of the original POST must never recreate an entry after an intentional delete.
  async function rejectDeleted(q, action, key) {
    if (await q.get('SELECT id FROM audit_log WHERE action=? AND details=? LIMIT 1',[action,key]))
      fail(409,'حُذفت هذه العملية سابقًا. حدّث الصفحة لعرض الرصيد الحالي.');
  }
  route(admin, 'get', '/debts', adminOnly, async (req,res) => {
    const debts = await db.transaction(async q => {
      const records = await q.all(
        'SELECT d.id,d.name,d.amount,d.reason,d.paid_on,u.name AS author FROM building_debts d ' +
        'JOIN users u ON u.id=d.created_by ORDER BY d.id DESC'
      );
      const history = await q.all(
        'SELECT x.id,x.debt_id,x.category,x.reason,x.amount,x.deducted_on,u.name AS author ' +
        'FROM building_debt_deductions x JOIN users u ON u.id=x.created_by ORDER BY x.id DESC'
      );
      const byId = new Map(records.map(d => [d.id, {...d, deductions:[], remaining:d.amount}]));
      for (const entry of history) {
        const record = byId.get(entry.debt_id);
        record.deductions.push(entry);
        record.remaining = decimal(cents(record.remaining) - cents(entry.amount));
      }
      return [...byId.values()].map(d => ({...d,version:version(d,d.deductions)}));
    });
    res.json({debts});
  });

  route(admin, 'post', '/debts', adminOnly, async (req,res) => {
    const b = req.body || {};
    const fields = {...common(b), name:clean(b.name,120), reason:clean(b.reason,300),
      paid_on:b.date, created_by:req.user.id};
    const id = await write(req.user, async q => {
      const persisted = replay(await q.get('SELECT * FROM building_debts WHERE request_id=?',[fields.request_id]),fields);
      if (persisted) return persisted;
      await rejectDeleted(q,'debt_deleted',fields.request_id);
      const result = await q.run('INSERT INTO building_debts(amount,request_id,name,reason,paid_on,created_by) VALUES(?,?,?,?,?,?)',
        [fields.amount,fields.request_id,fields.name,fields.reason,fields.paid_on,fields.created_by]);
      return result.insertId;
    });
    res.status(201).json({id});
  });

  route(admin, 'post', '/debts/:id/deductions', adminOnly, async (req,res) => {
    const b = req.body || {};
    if (!validId(req.params.id) || !['water','services'].includes(b.category))
      fail(400,'اختر المديونية ونوع الخصم.');
    const fields = {...common(b), debt_id:Number(req.params.id), category:b.category, reason:clean(b.reason,300,true),
      deducted_on:b.date, created_by:req.user.id};
    const id = await write(req.user, async q => {
      // Every deduction locks its parent before calculating the current balance.
      const record = await q.get('SELECT amount,paid_on FROM building_debts WHERE id=? FOR UPDATE',[fields.debt_id]);
      if (!record) fail(404,'المديونية غير موجودة.');
      const saved = await q.get('SELECT * FROM building_debt_deductions WHERE request_id=?',[fields.request_id]);
      const persisted = replay(saved,fields);
      if (persisted) return persisted;
      await rejectDeleted(q,'deduction_deleted',fields.request_id);
      if (fields.deducted_on < record.paid_on) fail(400,'تاريخ الخصم يسبق تاريخ الدفع.');
      const {spent} = await q.get('SELECT COALESCE(SUM(amount),0) AS spent FROM building_debt_deductions WHERE debt_id=?',
        [fields.debt_id]);
      const remaining = cents(record.amount) - cents(spent);
      if (decimal(remaining) !== b.expected_remaining) fail(409,'تغيّر الرصيد. حدّث الصفحة وراجع الخصومات.');
      if (cents(fields.amount) > remaining) fail(400,'المبلغ أكبر من الرصيد المتبقي.');
      // A second identical amount can be intentional. Confirm the latest matching
      // record while holding the same parent lock used for balance validation.
      const similar = await q.get(
        'SELECT id FROM building_debt_deductions WHERE debt_id=? AND deducted_on=? AND category=? AND amount=? ORDER BY id DESC LIMIT 1',
        [fields.debt_id,fields.deducted_on,fields.category,fields.amount]
      );
      if (similar && b.confirm_similar_id !== similar.id)
        fail(409,'يوجد خصم مماثل في اليوم نفسه. راجع سجل الخصومات قبل التأكيد.');
      const result = await q.run(
        'INSERT INTO building_debt_deductions(amount,request_id,debt_id,category,reason,deducted_on,created_by) VALUES(?,?,?,?,?,?,?)',
        [fields.amount,fields.request_id,fields.debt_id,fields.category,fields.reason,fields.deducted_on,fields.created_by]
      );
      return result.insertId;
    });
    res.status(201).json({id});
  });

  async function remove(req,res) {
    const { id, deductionId } = req.params;
    const single = deductionId !== undefined;
    if (!validId(id) || (single && !validId(deductionId))) fail(400,'رقم السجل غير صحيح.');
    const {confirm,version:expected} = req.body || {};
    if (confirm !== true || typeof expected !== 'string' || !/^[a-f0-9]{64}$/.test(expected))
      fail(400,'أكّد الحذف أولًا.');
    await write(req.user,async q => {
      // Use the same parent lock as the deduction writer, even for a single undo.
      const record = await q.get('SELECT * FROM building_debts WHERE id=? FOR UPDATE',[id]);
      if (!record) fail(404,'المديونية غير موجودة.');
      const history = await q.all(
        'SELECT * FROM building_debt_deductions WHERE debt_id=? ORDER BY id DESC FOR UPDATE',[id]);
      const target = single ? history.find(x => x.id === Number(deductionId)) : record;
      if (!target) fail(404,'الخصم غير موجود في هذه المديونية.');
      if (expected !== version(record,history))
        fail(409,'تغيّر سجل الخصومات. راجع الرصيد الجديد قبل الحذف.');
      if (single) {
        await q.run('DELETE FROM building_debt_deductions WHERE id=? AND debt_id=?',[target.id,record.id]);
      } else {
        await q.run('DELETE FROM building_debt_deductions WHERE debt_id=?',[record.id]);
        await q.run('DELETE FROM building_debts WHERE id=?',[record.id]);
      }
      await q.run('INSERT INTO audit_log(user_id,action,details) VALUES(?,?,?)',
        [req.user.id,single ? 'deduction_deleted' : 'debt_deleted',target.request_id]);
    });
    res.json({ok:true});
  }
  route(admin,'delete','/debts/:id/deductions/:deductionId',adminOnly,remove);
  route(admin,'delete','/debts/:id',adminOnly,remove);
};
