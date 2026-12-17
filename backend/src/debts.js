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
      return [...byId.values()];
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
      if (fields.deducted_on < record.paid_on) fail(400,'تاريخ الخصم يسبق تاريخ الدفع.');
      const {spent} = await q.get('SELECT COALESCE(SUM(amount),0) AS spent FROM building_debt_deductions WHERE debt_id=?',
        [fields.debt_id]);
      const remaining = cents(record.amount) - cents(spent);
      if (decimal(remaining) !== b.expected_remaining) fail(409,'تغيّر الرصيد. حدّث الصفحة وراجع الخصومات.');
      if (cents(fields.amount) > remaining) fail(400,'المبلغ أكبر من الرصيد المتبقي.');
      const result = await q.run(
        'INSERT INTO building_debt_deductions(amount,request_id,debt_id,category,reason,deducted_on,created_by) VALUES(?,?,?,?,?,?,?)',
        [fields.amount,fields.request_id,fields.debt_id,fields.category,fields.reason,fields.deducted_on,fields.created_by]
      );
      return result.insertId;
    });
    res.status(201).json({id});
  });
};
