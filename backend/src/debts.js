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
  // Replacing one deduction or increase with another of equal value must invalidate it too.
  function version(record, deductions, increases) {
    const snapshot = [record.id,record.name,record.amount,record.reason,record.paid_on,
      deductions.map(x => [x.id,x.category,x.amount,x.reason,x.deducted_on]),
      increases.map(x => [x.id,x.amount,x.date,x.reason])];
    return createHash('sha256').update(JSON.stringify(snapshot)).digest('hex');
  }
  // Parent building_debts FOR UPDATE serializes writes on each debt. Avoid FOR UPDATE on
  // audit_log (unindexed action), which would lock the table and block unrelated writes.
  // Because no non-locking SELECT runs before the parent lock, this read is fresh even
  // under REPEATABLE READ.
  async function loadIncreases(q, { debtId, withAuthor = false } = {}) {
    const rows = await q.all(
      withAuthor
        ? "SELECT a.id,a.user_id,a.details,u.name AS author FROM audit_log a JOIN users u ON u.id=a.user_id WHERE a.action='debt_increased' ORDER BY a.id DESC"
        : "SELECT a.id,a.user_id,a.details FROM audit_log a WHERE a.action='debt_increased' ORDER BY a.id DESC"
    );
    const items = [];
    for (const row of rows) {
      const d = JSON.parse(row.details);
      if (debtId !== undefined && d.debt_id !== debtId) continue;
      items.push({
        id: row.id, debt_id: d.debt_id, request_id: d.request_id,
        amount: d.amount, date: d.date, reason: d.reason, created_by: row.user_id,
        ...(withAuthor ? { author: row.author } : {}),
      });
    }
    return items;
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
      const increases = await loadIncreases(q, { withAuthor: true });
      const byId = new Map(records.map(d => [d.id, {
        ...d, original_amount:d.amount, deductions:[], increases:[], remaining:d.amount
      }]));
      for (const entry of history) {
        const record = byId.get(entry.debt_id);
        if (!record) continue;
        record.deductions.push(entry);
        record.remaining = decimal(cents(record.remaining) - cents(entry.amount));
      }
      for (const entry of increases) {
        const record = byId.get(entry.debt_id);
        if (!record) continue;
        const { id, debt_id, amount, date, reason, author } = entry;
        record.increases.push({ id, debt_id, amount, date, reason, author });
        record.original_amount = decimal(cents(record.original_amount) - cents(amount));
      }
      return [...byId.values()].map(d => ({...d,version:version(d,d.deductions,d.increases)}));
    });
    res.json({debts});
  });

  route(admin, 'post', '/debts', adminOnly, async (req,res) => {
    const b = req.body || {};
    const fields = {...common(b), name:clean(b.name,120), reason:clean(b.reason,300),
      paid_on:b.date, created_by:req.user.id};
    const id = await write(req.user, async q => {
      const existing = await q.get('SELECT * FROM building_debts WHERE request_id=? FOR UPDATE',[fields.request_id]);
      if (existing) {
        const added = (await loadIncreases(q, { debtId: existing.id }))
          .reduce((sum,x) => sum + cents(x.amount), 0);
        return replay({...existing, amount:decimal(cents(existing.amount) - added)}, fields);
      }
      await rejectDeleted(q,'debt_deleted',fields.request_id);
      const result = await q.run('INSERT INTO building_debts(amount,request_id,name,reason,paid_on,created_by) VALUES(?,?,?,?,?,?)',
        [fields.amount,fields.request_id,fields.name,fields.reason,fields.paid_on,fields.created_by]);
      return result.insertId;
    });
    res.status(201).json({id});
  });

  route(admin, 'post', '/debts/:id/increases', adminOnly, async (req,res) => {
    const b = req.body || {};
    if (!validId(req.params.id)) fail(400,'رقم السجل غير صحيح.');
    const fields = {...common(b), debt_id:Number(req.params.id), reason:clean(b.reason,300),
      date:b.date, created_by:req.user.id};
    const id = await write(req.user, async q => {
      // Lock the parent debt before checking balance, total bounds or similar increases.
      const record = await q.get('SELECT amount,paid_on FROM building_debts WHERE id=? FOR UPDATE',[fields.debt_id]);
      if (!record) fail(404,'المديونية غير موجودة.');
      const allIncreases = await loadIncreases(q);
      const persisted = replay(allIncreases.find(x => x.request_id === fields.request_id), fields);
      if (persisted) return persisted;
      await rejectDeleted(q,'increase_deleted',fields.request_id);
      if (fields.date < record.paid_on) fail(400,'تاريخ الزيادة يسبق تاريخ الدفع.');
      const {spent} = await q.get('SELECT COALESCE(SUM(amount),0) AS spent FROM building_debt_deductions WHERE debt_id=?',
        [fields.debt_id]);
      const remaining = cents(record.amount) - cents(spent);
      if (decimal(remaining) !== b.expected_remaining) fail(409,'تغيّر الرصيد. حدّث الصفحة وراجع السجل.');
      const total = decimal(cents(record.amount) + cents(fields.amount));
      if (!validAmount(total)) fail(400,'المبلغ الإجمالي يتجاوز الحد الأقصى المسموح به.');
      const similar = allIncreases.find(x =>
        x.debt_id === fields.debt_id && x.date === fields.date && x.amount === fields.amount
      );
      if (similar && b.confirm_similar_id !== similar.id)
        fail(409,'توجد زيادة مماثلة في اليوم نفسه. راجع سجل الزيادات قبل التأكيد.');
      await q.run('UPDATE building_debts SET amount=? WHERE id=?',[total,fields.debt_id]);
      const details = JSON.stringify({
        debt_id:fields.debt_id, request_id:fields.request_id,
        amount:fields.amount, date:fields.date, reason:fields.reason,
      });
      const result = await q.run(
        "INSERT INTO audit_log(user_id,action,details) VALUES(?,'debt_increased',?)",
        [fields.created_by,details]
      );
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
    const { id, deductionId, increaseId } = req.params;
    const singleDeduction = deductionId !== undefined;
    const singleIncrease = increaseId !== undefined;
    if (!validId(id) || (singleDeduction && !validId(deductionId)) || (singleIncrease && !validId(increaseId)))
      fail(400,'رقم السجل غير صحيح.');
    const {confirm,version:expected} = req.body || {};
    if (confirm !== true || typeof expected !== 'string' || !/^[a-f0-9]{64}$/.test(expected))
      fail(400,'أكّد الحذف أولًا.');
    await write(req.user,async q => {
      // Use the same parent lock as the deduction/increase writer, even for a single undo.
      const record = await q.get('SELECT * FROM building_debts WHERE id=? FOR UPDATE',[id]);
      if (!record) fail(404,'المديونية غير موجودة.');
      const history = await q.all(
        'SELECT * FROM building_debt_deductions WHERE debt_id=? ORDER BY id DESC FOR UPDATE',[id]);
      const increases = await loadIncreases(q, { debtId: record.id });
      const target = singleDeduction
        ? history.find(x => x.id === Number(deductionId))
        : singleIncrease
          ? increases.find(x => x.id === Number(increaseId))
          : record;
      if (!target) fail(404, singleIncrease ? 'الزيادة غير موجودة في هذه المديونية.' : 'الخصم غير موجود في هذه المديونية.');
      if (expected !== version(record,history,increases))
        fail(409,'تغيّر سجل الخصومات. راجع الرصيد الجديد قبل الحذف.');
      if (singleDeduction) {
        await q.run('DELETE FROM building_debt_deductions WHERE id=? AND debt_id=?',[target.id,record.id]);
      } else if (singleIncrease) {
        const spent = history.reduce((sum,x) => sum + cents(x.amount), 0);
        const nextTotal = cents(record.amount) - cents(target.amount);
        if (nextTotal <= 0 || nextTotal - spent < 0)
          fail(409,'لا يمكن حذف الزيادة لأن الخصومات تتجاوز الرصيد المتبقي بعد الحذف.');
        await q.run('UPDATE building_debts SET amount=? WHERE id=?',[decimal(nextTotal),record.id]);
        await q.run("DELETE FROM audit_log WHERE id=? AND action='debt_increased'",[target.id]);
      } else {
        for (const inc of increases)
          await q.run("DELETE FROM audit_log WHERE id=? AND action='debt_increased'",[inc.id]);
        await q.run('DELETE FROM building_debt_deductions WHERE debt_id=?',[record.id]);
        await q.run('DELETE FROM building_debts WHERE id=?',[record.id]);
      }
      const action = singleDeduction ? 'deduction_deleted' : singleIncrease ? 'increase_deleted' : 'debt_deleted';
      await q.run('INSERT INTO audit_log(user_id,action,details) VALUES(?,?,?)',
        [req.user.id,action,target.request_id]);
    });
    res.json({ok:true});
  }
  route(admin,'delete','/debts/:id/deductions/:deductionId',adminOnly,remove);
  route(admin,'delete','/debts/:id/increases/:increaseId',adminOnly,remove);
  route(admin,'delete','/debts/:id',adminOnly,remove);
};
