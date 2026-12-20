const express = require('express');
const db = require('./db');
const { validDate, validId, validAmount } = require('./validation');
const {
  departments,
  labels,
  allowed,
  manager,
  uuid,
  cents,
  decimal,
  signedAmount,
  validReading,
  serviceAmount,
  waterAmount,
  validPeriod,
  periodEnd,
} = require('./accounting');
const { listPeriods, ledger, families, cash, statement, touchesHandover } = require('./ledger');
const {loadExtras,externalBill,updateExtras} = require('./external-fills');
const { phase } = require('./collection-phase');
const { subscribe, populate, directory, trim, location } = require('./subscriptions');

module.exports = function ({ auth, safe, HttpError, log }) {
  const router = express.Router();
  const fail = (status, msg) => {
    throw new HttpError(status, msg);
  };
  const route = (method, url, fn) => router[method](url, safe(fn));
  const check = (u, d) => {
    if (!allowed(u, d)) fail(403, 'غير مصرح لهذا القسم');
    return d;
  };
  const checkId = (id) => {
    if (!validId(id)) fail(400, 'معرّف غير صحيح');
    return Number(id);
  };
  const managers = (u) => {
    if (!manager(u)) fail(403, 'للمدير والمسؤول المالي فقط');
  };
  const reason = (v) => {
    const s = trim(v);
    if (s.length < 3 || s.length > 200) fail(400, 'اكتب السبب من 3 إلى 200 حرف');
    return s;
  };
  router.use(safe(auth));
  router.use((req, res, next) =>
    manager(req.user) || departments.includes(req.user.role)
      ? next()
      : res.status(403).json({ error: 'غير مصرح' })
  );

  // Every write in a department takes the same InnoDB lock, including prices and payment decisions.
  async function lock(q, d, u) {
    check(u, d);
    const row = await q.get('SELECT * FROM building_departments WHERE code=? FOR UPDATE', [d]);
    if (!row) fail(404, 'القسم غير موجود');
    return row;
  }
  // Shared internal families always use the same lock order across both sections.
  async function lockFamily(q, d, user, shared) {
    check(user, d);
    const scope = shared && d !== 'water_external' ? ['services', 'water_internal'] : [d];
    for (const code of scope) await lock(q, code, user);
    return scope;
  }
  async function period(q, id, u, write = false) {
    const record = await q.get('SELECT * FROM building_periods WHERE id=?', [checkId(id)]);
    if (!record) fail(404, 'الفترة غير موجودة');
    check(u, record.department);
    if (!write) return record;
    await lock(q, record.department, u);
    const current = await q.get('SELECT * FROM building_periods WHERE id=? FOR UPDATE', [record.id]);
    if (!current) fail(404, 'تم حذف الكشف. حدّث الصفحة.');
    return current;
  }
  function editable(p, u) {
    if (p.status !== 'open' && u.role !== 'admin') fail(403, 'تعديل الفترة المغلقة للمدير فقط');
  }
  async function charge(q, req) {
    const p = await period(q, req.params.id, req.user, true);
    editable(p, req.user);
    const c = await q.get('SELECT * FROM building_charges WHERE id=? AND period_id=? FOR UPDATE', [
      checkId(req.params.charge),
      p.id,
    ]);
    if (!c) fail(404, 'السجل غير موجود');
    return { p, c };
  }
  async function verify(q, d, family) {
    try {
      return await ledger(q, d, family);
    } catch (err) {
      if (err instanceof RangeError)
        fail(409, 'التعديل يجعل الدفعات تتجاوز المستحق في هذه الفترة أو فترة لاحقة');
      throw err;
    }
  }
  function amount(prev, value, rate) {
    if (!validReading(value) || value < Number(prev)) fail(400, 'القراءة الحالية أقل من السابقة أو غير صحيحة');
    try {
      return waterAmount(prev, value, rate);
    } catch {
      fail(400, 'قيمة الاستهلاك خارج النطاق');
    }
  }
  function externalPrice(row, extras) {
    try { return externalBill(row,extras).amount; }
    catch (error) {
      if (error instanceof RangeError) fail(400,'تحقق من القراءات ومجموع التعبئات.');
      throw error;
    }
  }
  async function changeReading(q, p, c, b, u) {
    if (typeof b.note !== 'string' || b.note.length > 300) fail(400, 'الملاحظة غير صحيحة');
    const external = p.department === 'water_external';
    if (!external && (b.extra_readings !== undefined || b.expected_fills !== undefined))
      fail(400,'التعبئات الإضافية متاحة للمياه الخارجية فقط.');
    let extras;
    let total = c.amount, previous = c.previous_reading, current = c.current_reading;
    if (p.department !== 'services') {
      current = b.current_reading;
      const noteOnly = current === null && c.current_reading === null;
      if (external && !noteOnly) {
        if (!validReading(b.previous_reading)) fail(400, 'أدخل القراءة السابقة لهذا الأسبوع.');
        previous = b.previous_reading;
      } else if (b.previous_reading != null &&
          !(external && noteOnly && previous !== null && b.previous_reading === Number(previous))) {
        fail(400, 'أدخل القراءتين معًا للمياه الخارجية فقط.');
      }
      const changed = !noteOnly && (current === null || c.current_reading === null ||
        Number(c.current_reading) !== current || Number(c.previous_reading) !== Number(previous));
      // Note edits never reprice historical receipts.
      if (changed || (c.correctingOpening && !noteOnly))
        total = amount(previous, current, p.rate);
      if (external) {
        extras = await updateExtras(q,{...c,rate:p.rate},b,fail);
        if (!noteOnly)
          total = externalPrice({...c,previous_reading:previous,current_reading:current,rate:p.rate},extras);
      }
      if (changed && !external) {
        const next = await q.get(
          `SELECT c.*,p.rate FROM building_charges c JOIN building_periods p ON p.id=c.period_id
     WHERE c.family_id=? AND p.department=? AND p.starts>? ORDER BY p.starts LIMIT 1 FOR UPDATE`,
          [c.family_id, p.department, p.starts]
        );
        if (next) {
          if (next.current_reading !== null && current > Number(next.current_reading))
            fail(409, 'القراءة تتجاوز قراءة الفترة التالية');
          const newTotal =
            next.current_reading === null ? '0.00' : amount(current, Number(next.current_reading), next.rate);
          await q.run('UPDATE building_charges SET previous_reading=?,amount=? WHERE id=?', [
            current,
            newTotal,
            next.id,
          ]);
        }
      }
    }
    await q.run('UPDATE building_charges SET previous_reading=?,current_reading=?,amount=?,note=? WHERE id=?', [
      previous,
      current,
      total,
      b.note.trim(),
      c.id,
    ]);
    const rows = await verify(q, p.department, c.family_id);
    await log(
      u.id,
      'building_reading',
      'تحديث السجل #' +
        c.id +
        ' من ' +
        (external ? (c.previous_reading ?? '—') + ' / ' : '') + (c.current_reading ?? '—') +
        ' إلى ' +
        (external ? (previous ?? '—') + ' / ' : '') + (current ?? '—') +
        '، المبلغ ' +
        c.amount +
        ' ← ' +
        total + (external && current !== null ? '، عدد التعبئات ' + (1 + extras.length) : ''),
      q, [p.department]
    );
    // Return the same verified ledger row as GET /period, without reloading the entire sheet.
    return rows.find(row => row.id === c.id);
  }

  route('get', '/departments', async (req, res) =>
    res.json({ departments: departments.filter((d) => allowed(req.user, d)) })
  );
  route('get', '/finance', async (req, res) => {
    managers(req.user);
    res.json(
      await db.transaction(async (q) => {
        const sections = [];
        for (const d of departments) {
          const accounts = await families(q, d);
          const payer = await q.get(
            'SELECT p.id,p.name FROM building_departments b LEFT JOIN payers p ON p.id=b.payer_id WHERE b.code=?',
            [d]
          );
          sections.push({
            department: d,
            payer,
            active: accounts.filter((f) => f.active).length,
            outstanding: accounts.reduce((n, f) => n + cents(f.remaining), 0) / 100,
            ...(await cash(q, d)),
          });
        }
        return { sections };
      })
    );
  });
  route('patch', '/:department/payer', async (req, res) => {
    if (req.user.role !== 'admin') fail(403, 'ربط المسؤول للمدير فقط');
    const d = req.params.department,
      id = checkId(req.body?.payer_id);
    await db.write(async (q) => {
      await lock(q, d, req.user);
      if (
        !(await q.get("SELECT id FROM payers WHERE id=? AND COALESCE(account_code,'') <> 'karim_review'", [id]))
      )
        fail(404, 'المسؤول غير موجود');
      await q.run('UPDATE building_departments SET payer_id=? WHERE code=?', [id, d]);
      await log(req.user.id, 'building_payer', 'ربط ' + labels[d] + ' بمسؤول الدفع #' + id, q, [d]);
    });
    res.json({ ok: true });
  });
  route('get', '/:department/families', async (req, res) => {
    const d = check(req.user, req.params.department);
    res.json(
      await db.transaction(async (q) => ({ families: await families(q, d), directory: await directory(q, d) }))
    );
  });
  route('post', '/:department/families', async (req, res) => {
    const d = req.params.department;
    const id = await db.write(async (q) => {
      await lock(q, d, req.user);
      const b = req.body || {};
      if (b.family_id !== undefined) {
        const f = await q.get(
          'SELECT name,reference_code FROM building_families WHERE id=? AND location=? AND active=1 FOR UPDATE',
          [checkId(b.family_id), location(d)]
        );
        if (!f) fail(404, 'العائلة غير متاحة لهذا القسم');
        Object.assign(b, f);
      }
      const family = await subscribe(q, d, b, fail);
      await log(req.user.id, 'building_family', 'إضافة اشتراك #' + family + ' في ' + labels[d], q, [d]);
      return family;
    });
    res.status(201).json({ id });
  });
  route('patch', '/:department/families/:id', async (req, res) => {
    const d = req.params.department,
      id = checkId(req.params.id),
      b = req.body || {};
    await db.write(async (q) => {
      const identity = b.name !== undefined || b.reference_code !== undefined;
      await lockFamily(q, d, req.user, identity && manager(req.user));
      const f = await q.get(
        `SELECT s.*,f.name,f.reference_code FROM building_subscriptions s
         JOIN building_families f ON f.id=s.family_id WHERE s.family_id=? AND s.department=? FOR UPDATE`,
        [id, d]
      );
      if (!f) fail(404, 'الاشتراك غير موجود');
      if (b.expected && ['name','reference_code','opening_due','initial_reading','active'].some(k => f[k] !== b.expected[k]))
        fail(409, 'تغيّرت بيانات العائلة. حدّث الجدول وحاول مرة أخرى.');
      const updates = [];
      // Allow a simultaneous correction of the starting and ending meter readings.
      let current;
      if (b.current !== undefined) {
        const x = b.current || {};
        const row = await q.get(
          `SELECT c.*,p.status,p.rate,p.department,p.starts FROM building_charges c
           JOIN building_periods p ON p.id=c.period_id
           WHERE c.id=? AND c.family_id=? AND p.department=? FOR UPDATE`, [checkId(x.id),id,d]
        );
        if (!row) fail(404, 'السجل غير موجود');
        editable(row, req.user);
        if (x.expected_reading !== row.current_reading || x.expected_note !== row.note ||
            x.expected_previous !== row.previous_reading || x.expected_rate !== row.rate)
          fail(409, 'تغيّر الكشف. حدّث الجدول وحاول مرة أخرى.');
        current = row;
      }
      if (b.active !== undefined) {
        if (typeof b.active !== 'boolean') fail(400, 'حالة غير صحيحة');
        await q.run('UPDATE building_subscriptions SET active=? WHERE family_id=? AND department=?', [
          Number(b.active),
          id,
          d,
        ]);
        updates.push(b.active ? 'تفعيل' : 'إيقاف');
      }
      if (identity) {
        if (!manager(req.user) && await q.get(
          'SELECT family_id FROM building_subscriptions WHERE family_id=? AND department<>? LIMIT 1', [id,d]
        )) fail(403, 'الاسم مشترك بين قسمين. يمكن للمدير أو المالي تعديله.');
        const name = trim(b.name),
          ref = trim(b.reference_code);
        if (!name || name.length > 120 || typeof b.reference_code !== 'string' || ref.length > 60)
          fail(400, 'بيانات العائلة غير صحيحة');
        try {
          await q.run('UPDATE building_families SET name=?,reference_code=? WHERE id=?', [name, ref, id]);
        } catch (e) {
          if (e.code === 'ER_DUP_ENTRY') fail(409, 'توجد عائلة بهذا الاسم.');
          throw e;
        }
        await q.run(
          "UPDATE building_charges c JOIN building_periods p ON p.id=c.period_id SET c.family_name=? WHERE c.family_id=? AND p.status='open'",
          [name, id]
        );
        updates.push('تغيير الاسم من ' + f.name + ' إلى ' + name);
      }
      if (b.initial_reading !== undefined || b.opening_due !== undefined) {
        const reading = b.initial_reading ?? Number(f.initial_reading),
          due = b.opening_due ?? Number(f.opening_due);
        if (!validReading(reading) || (d === 'services' && reading !== 0) || !(due === 0 || validAmount(due)))
          fail(400, 'رصيد أو قراءة غير صحيحة');
        const first = await q.get(
          `SELECT c.*,p.status,p.rate FROM building_charges c JOIN building_periods p ON p.id=c.period_id
          WHERE c.family_id=? AND p.department=? ORDER BY p.starts LIMIT 1 FOR UPDATE`,
          [id, d]
        );
        if (first) editable(first, req.user);
        if (d === 'water_external' && reading !== Number(f.initial_reading))
          fail(400, 'عدّل القراءة السابقة من كشف الأسبوع.');
        if (first && d === 'water_internal' && reading !== Number(f.initial_reading)) {
          const updatingFirst = current?.id === first.id;
          if (updatingFirst) {
            current.previous_reading = reading;
            current.correctingOpening = true;
          }
          const total = updatingFirst || first.current_reading === null
            ? '0.00'
            : amount(reading, Number(first.current_reading), first.rate);
          await q.run('UPDATE building_charges SET previous_reading=?,amount=? WHERE id=?', [
            reading,
            total,
            first.id,
          ]);
        }
        await q.run(
          'UPDATE building_subscriptions SET initial_reading=?,opening_due=? WHERE family_id=? AND department=?',
          [reading, due, id, d]
        );
        if (!current) await verify(q, d, id);
        updates.push(
          'تعديل القراءة الافتتاحية من ' +
            f.initial_reading +
            ' إلى ' +
            reading +
            ' والمستحق من ' +
            f.opening_due +
            ' إلى ' +
            due
        );
      }
      if (current) {
        await changeReading(q, {
          id: current.period_id, status: current.status, department: d, rate: current.rate, starts: current.starts,
        }, current, b.current, req.user);
        updates.push('تعديل بيانات الكشف');
      }
      if (!updates.length) fail(400, 'لا توجد بيانات');
      await log(req.user.id, 'building_family', labels[d] + ' #' + id + ' ' + updates.join('، '), q, [d]);
    });
    res.json({ ok: true });
  });
  require('./family-removal').registerFamilyRemoval({ route, db, check, checkId, fail, lockFamily, log });
  require('./period-removal').registerPeriodRemoval({ route, db, checkId, fail, lock, lockFamily, log });
  route('get', '/:department/families/:id/statement', async (req, res) => {
    const d = check(req.user, req.params.department);
    const data = await db.transaction((q) => statement(q, d, checkId(req.params.id)));
    if (!data) fail(404, 'الاشتراك غير موجود');
    res.json(data);
  });
  // Creation and reopening share the same chronological and single-open-sheet rule.
  function checkStart(periods, d, starts, reopeningId) {
    const active = periods.filter(p => p.id !== reopeningId && !p.empty_closed);
    if (active.some(p => p.status === 'open'))
      fail(409, d === 'services' ? 'أغلق الشهر المفتوح أولًا' : 'أغلق الأسبوع المفتوح أولًا');
    const last = active[0];
    if (last && (starts < last.ends || (d === 'services' && starts === last.ends)))
      fail(409, 'يوجد كشف فيه عائلات مسجّلة. اختر فترة بعد آخر كشف.');
  }
  route('get', '/:department/periods', async (req, res) => {
    const d = check(req.user, req.params.department);
    res.json(await db.transaction(async q => {
      const list = await listPeriods(q, d);
      return {
        periods: list.filter(p => !p.empty_closed),
        emptyPeriods: list.filter(p => p.empty_closed),
        ...(req.user.role === 'admin' ? await phase(q, d) : {}),
      };
    }));
  });
  route('post', '/:department/periods', async (req, res) => {
    const d = check(req.user, req.params.department),
      b = req.body || {},
      rate = b.rate ?? (d === 'services' ? 50 : null);
    const unit = d === 'services' ? 'month' : (b.unit ?? 'm3');
    if (d !== 'services' && !['kg', 'm3'].includes(unit)) fail(400, 'اختر الكيلو أو الكوب');
    if (b.past !== undefined && typeof b.past !== 'boolean') fail(400, 'خيار الفترة غير صحيح');
    const ends = periodEnd(d, b.starts);
    if (!validPeriod(d, b.starts, ends, rate) || (b.ends !== undefined && b.ends !== ends))
      fail(400, d === 'services' ? 'حدد شهرًا كاملًا وسعرًا صحيحًا' : 'حدد سبعة أيام وسعرًا صحيحًا');
    if (b.past) {
      const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Gaza' });
      if (d === 'services' ? ends >= today : ends > today)
        fail(400, d === 'services' ? 'اختر شهرًا انتهى بالفعل' : 'اختر أسبوعًا انتهى بالفعل');
    }
    const id = await db.write(async (q) => {
      await lock(q, d, req.user);
      const list = await listPeriods(q, d);
      checkStart(list, d, b.starts);
      const placeholder = list.find(p => p.starts === b.starts);
      if (placeholder || b.reuse_empty_id !== undefined) {
        // A prior empty date still owns its unique key. Recheck its identity and
        // emptiness after locking. Never merge, delete or replace a populated sheet.
        if (!placeholder?.empty_closed || placeholder.id !== b.reuse_empty_id || placeholder.ends !== ends)
          fail(409, 'تغيّر الكشف أو يوجد كشف فارغ بهذا التاريخ. حدّث الصفحة وأكّد استخدامه.');
        await q.run("UPDATE building_periods SET status='open',rate=?,unit=? WHERE id=?",
          [rate,unit,placeholder.id]);
        await populate(q, { id: placeholder.id, department: d, starts: b.starts, rate });
        await log(req.user.id, 'building_period',
          'بدء كشف فارغ سابق #' + placeholder.id + ' ' + labels[d] + ' ' + b.starts +
          '، السعر من ' + placeholder.rate + ' إلى ' + rate, q, [d]);
        return placeholder.id;
      }
      const p = await q.run(
        'INSERT INTO building_periods(department,starts,ends,rate,unit) VALUES(?,?,?,?,?)',
        [d, b.starts, ends, rate, unit]
      );
      await populate(q, { id: p.insertId, department: d, starts: b.starts, rate });
      await log(
        req.user.id,
        'building_period',
        'إنشاء فترة ' + labels[d] + ' ' + b.starts + ' بسعر ' + rate,
        q, [d]
      );
      return p.insertId;
    });
    res.status(201).json({ id });
  });
  route('get', '/period/:id', async (req, res) => {
    res.json(
      await db.transaction(async (q) => {
        const p = await period(q, req.params.id, req.user);
        return { period: p, rows: (await ledger(q, p.department)).filter((r) => r.period_id === p.id) };
      })
    );
  });
  route('patch', '/period/:id/rate', async (req, res) => {
    const { rate, expected_rate } = req.body || {};
    if (!validAmount(rate) || !validAmount(expected_rate)) fail(400, 'أدخل سعرًا صحيحًا');
    await db.write(async (q) => {
      const p = await period(q, req.params.id, req.user, true);
      if (p.status !== 'open') fail(409, 'السعر خاص بالفترة المفتوحة فقط');
      if (cents(p.rate) !== cents(expected_rate)) fail(409, 'تغيّر السعر، حدّث الكشف أولًا');
      const unit = req.body.unit ?? p.unit;
      if (p.department === 'services' ? unit !== 'month' : !['m3', 'kg'].includes(unit))
        fail(400, 'وحدة غير صحيحة');
      if (cents(p.rate) === cents(rate) && p.unit === unit) return;
      const rows = await q.all('SELECT * FROM building_charges WHERE period_id=? FOR UPDATE', [p.id]);
      const extras = p.department === 'water_external' ? await loadExtras(q,{period:p.id}) : null;
      for (const c of rows) {
        // A paused services subscription has a zero base amount, even if it carries a debt.
        if (p.department === 'services' ? !(c.chargeable ?? cents(c.amount)) : c.current_reading === null) continue;
        if (cents(rate) === cents(p.rate)) continue;
        const price =
          p.department === 'services'
            ? serviceAmount(rate)
            : extras ? externalPrice({...c,rate},extras.get(c.id))
            : amount(c.previous_reading, Number(c.current_reading), rate);
        await q.run('UPDATE building_charges SET amount=? WHERE id=?', [price, c.id]);
      }
      await q.run('UPDATE building_periods SET rate=?,unit=? WHERE id=?', [rate, unit, p.id]);
      await verify(q, p.department, null);
      await log(
        req.user.id,
        'building_rate',
        'تحديث سعر ' +
          labels[p.department] +
          ' ' +
          p.starts +
          ' من ' +
          p.rate +
          ' ' +
          p.unit +
          ' إلى ' +
          rate +
          ' ' +
          unit,
        q, [p.department]
      );
    });
    res.json({ ok: true });
  });
  route('patch', '/period/:id/charge/:charge', async (req, res) => {
    const row = await db.write(async (q) => {
      const { p, c } = await charge(q, req);
      const b = req.body || {};
      if ((Object.hasOwn(b, 'expected_previous') && b.expected_previous !== c.previous_reading) ||
          (Object.hasOwn(b, 'expected_rate') && b.expected_rate !== p.rate))
        fail(409, 'تغيّرت القراءة السابقة أو السعر. حدّث الكشف أولًا.');
      if (Object.hasOwn(b, 'expected_reading') && b.expected_reading !== c.current_reading)
        fail(409, 'تغيّرت القراءة، حدّث الكشف أولًا');
      if (Object.hasOwn(b, 'expected_note') && b.expected_note !== c.note)
        fail(409, 'تغيّرت الملاحظة، حدّث الكشف أولًا');
      return changeReading(q, p, c, b, req.user);
    });
    res.json({ ok: true, row });
  });
  route('post', '/period/:id/charge/:charge/payment', async (req, res) => {
    const b = req.body || {};
    const allocation = b.allocation ?? 'oldest';
    if (!validAmount(b.amount) || !uuid(b.request_id) || !['current', 'full', 'oldest'].includes(allocation))
      fail(400, 'دفعة غير صحيحة');
    await db.write(async (q) => {
      const { p, c } = await charge(q, req);
      const prior = await q.get('SELECT * FROM building_payments WHERE request_id=?', [b.request_id]);
      if (prior) {
        if (
          prior.created_by !== req.user.id ||
          prior.charge_id !== c.id ||
          prior.allocation !== allocation ||
          cents(prior.amount) !== cents(b.amount)
        )
          fail(409, 'معرف مكرر');
        return;
      }
      const row = (await ledger(q, p.department, c.family_id)).find((r) => r.id === c.id);
      if (
        (allocation === 'current' && cents(b.amount) !== cents(row.current_remaining)) ||
        (allocation === 'full' && cents(b.amount) !== cents(row.remaining)) ||
        (b.expected_remaining !== undefined && b.expected_remaining !== row.remaining) ||
        (b.expected_previous !== undefined && b.expected_previous !== row.previous_remaining)
      )
        fail(409, 'تغيّر المستحق، حدّث الكشف وراجع المبلغ');
      const applied = serviceAmount(b.amount);
      if (!cents(applied)) fail(400,'الدفعة بعد التقريب أقل من شيكل.');
      if (cents(b.amount) > cents(row.remaining) || cents(applied) > cents(row.remaining)) fail(400, 'الدفعة أكبر من إجمالي المستحق');
      const pay = await q.run(
        'INSERT INTO building_payments(charge_id,amount,request_id,created_by,allocation,applied_amount) VALUES(?,?,?,?,?,?)',
        [c.id, decimal(cents(b.amount)), b.request_id, req.user.id, allocation, applied]
      );
      await verify(q, p.department, c.family_id);
      await log(
        req.user.id,
        'building_payment',
        'دفعة #' +
          pay.insertId +
          ' بقيمة ' +
          b.amount +
          ' ₪ للسجل #' +
          c.id +
          ' في ' +
          labels[p.department] +
          (allocation === 'current'
            ? ' للفترة الحالية فقط'
            : allocation === 'full'
              ? ' سداد كامل'
              : ' الأقدم أولًا'),
        q, [p.department]
      );
    });
    res.json({ ok: true });
  });
  route('post', '/period/:id/charge/:charge/unpaid', async (req, res) => {
    const b = req.body || {};
    if (b.confirm !== true || !validId(b.last_payment_id)) fail(400, 'أكّد إلغاء دفعات الكشف.');
    await db.write(async q => {
      const { p, c } = await charge(q, req);
      const payments = await q.all(
        `SELECT x.id,COALESCE(x.applied_amount,x.amount) AS amount FROM building_payments x
         LEFT JOIN building_payment_reversals r ON x.id=r.payment_id
         WHERE x.charge_id=? AND r.payment_id IS NULL ORDER BY x.id`, [c.id]
      );
      const paid = payments.reduce((total, x) => total + cents(x.amount), 0);
      if (!payments.length || payments.at(-1).id !== Number(b.last_payment_id) || decimal(paid) !== b.expected_paid)
        fail(409, 'تغيّرت الدفعات. حدّث الكشف وراجع المبلغ.');
      if (await touchesHandover(q, p.department, payments[0].id))
        fail(409, 'المبلغ محجوز أو مسلّم للصندوق. لا يمكن إلغاء الدفعة.');
      for (const x of payments)
        await q.run('INSERT INTO building_payment_reversals(payment_id,reason,created_by) VALUES(?,?,?)',
          [x.id, 'اختيار لم يدفع في جدول التحصيل', req.user.id]);
      await verify(q, p.department, c.family_id);
      await log(req.user.id, 'building_reversal',
        'إلغاء ' + payments.length + ' دفعة بقيمة ' + decimal(paid) + ' ₪ للسجل #' + c.id +
        ' في ' + labels[p.department] + ' — ' + payments.map(x => x.id).join(','), q, [p.department]);
    });
    res.json({ ok:true });
  });
  route('post', '/period/:id/charge/:charge/adjustment', async (req, res) => {
    managers(req.user);
    const b = req.body || {},
      note = reason(b.reason);
    if (!signedAmount(b.amount) || !uuid(b.request_id)) fail(400, 'قيمة تسوية غير صحيحة');
    await db.write(async (q) => {
      const { p, c } = await charge(q, req);
      const old = await q.get('SELECT * FROM building_adjustments WHERE request_id=?', [b.request_id]);
      if (old) {
        if (
          old.created_by !== req.user.id ||
          old.charge_id !== c.id ||
          cents(old.amount) !== cents(b.amount) ||
          old.reason !== note
        )
          fail(409, 'معرف مكرر');
        return;
      }
      await q.run(
        'INSERT INTO building_adjustments(charge_id,amount,reason,request_id,created_by) VALUES(?,?,?,?,?)',
        [c.id, decimal(cents(b.amount)), note, b.request_id, req.user.id]
      );
      await verify(q, p.department, c.family_id);
      await log(
        req.user.id,
        'building_adjustment',
        'تسوية السجل #' + c.id + ' بقيمة ' + b.amount + ' ₪ — ' + note,
        q, [p.department]
      );
    });
    res.json({ ok: true });
  });
  route('post', '/period/:id/charge/:charge/payment/:payment/reverse', async (req, res) => {
    managers(req.user);
    const id = checkId(req.params.payment),
      note = reason(req.body?.reason);
    await db.write(async (q) => {
      const { p, c } = await charge(q, req);
      const x = await q.get('SELECT * FROM building_payments WHERE charge_id=? AND id=?', [c.id, id]);
      if (!x) fail(404, 'لم يتم العثور على الدفعة');
      const old = await q.get('SELECT * FROM building_payment_reversals WHERE payment_id=?', [id]);
      if (old) {
        if (old.reason !== note || old.created_by !== req.user.id) fail(409, 'الدفعة معكوسة مسبقًا');
        return;
      }
      if (await touchesHandover(q, p.department, x.id))
        fail(409, 'المبلغ محجوز أو مسلّم ولا يمكن عكسه');
      await q.run('INSERT INTO building_payment_reversals(payment_id,reason,created_by) VALUES(?,?,?)', [
        id,
        note,
        req.user.id,
      ]);
      await log(
        req.user.id,
        'building_reversal',
        'عكس الدفعة #' + id + ' بقيمة ' + x.amount + ' ₪ — ' + note,
        q, [p.department]
      );
    });
    res.json({ ok: true });
  });
  route('post', '/period/:id/status', async (req, res) => {
    const status = req.body?.status;
    if (!['open', 'closed'].includes(status)) fail(400, 'حالة غير صحيحة');
    await db.write(async (q) => {
      const p = await period(q, req.params.id, req.user, true);
      if (status === 'open') {
        if (req.user.role !== 'admin') fail(403, 'إعادة الفتح للمدير فقط');
        const list = await listPeriods(q, p.department);
        checkStart(list, p.department, p.starts, p.id);
        if (list.find(r => r.id === p.id)?.empty_closed) await populate(q, p);
      } else if (
        p.department !== 'services' &&
        (await q.get('SELECT id FROM building_charges WHERE period_id=? AND current_reading IS NULL LIMIT 1', [
          p.id,
        ]))
      )
        fail(409, 'أكمل جميع القراءات');
      if (status === p.status) return;
      await q.run('UPDATE building_periods SET status=? WHERE id=?', [status, p.id]);
      await log(
        req.user.id,
        'building_period',
        (status === 'open' ? 'إعادة فتح' : 'إغلاق') + ' الفترة #' + p.id,
        q, [p.department]
      );
    });
    res.json({ ok: true });
  });
  route('get', '/:department/transfers', async (req, res) => {
    const d = check(req.user, req.params.department);
    res.json(await db.transaction((q) => cash(q, d)));
  });
  // Past receipts are retained for reconciliation. No collection endpoint can post to cash.
  route('post', '/:department/transfers', async (req) => {
    check(req.user, req.params.department);
    fail(410, 'توقّف تسليم الأموال. يسجّل المالي حركة مستقلة عند الاستلام.');
  });
  route('post', '/transfer/:id/decision', async (req) => {
    managers(req.user);
    fail(410, 'توقّف تسليم الأموال. لا يمكن اعتماد طلبات التسليم.');
  });
  require('./building-excel')({ route, check, checkId, fail, period });
  require('./reports').register({ route, check, fail, period });
  return router;
};
