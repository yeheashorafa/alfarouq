const express = require('express');
const { createHash } = require('node:crypto');
const db = require('./db');
const { mime, readSheet, download } = require('./xlsx');
const { families, ledger, statement, cash } = require('./ledger');
const { familyData, subscribe, location } = require('./subscriptions');
const { labels, validReading, cents, waterAmount } = require('./accounting');
const familyHeaders = ['اسم العائلة', 'المرجع', 'القراءة الأولية', 'الرصيد السابق', 'نشط'];
const readingHeaders = ['رقم السجل', 'اسم العائلة', 'المرجع', 'القراءة السابقة', 'القراءة الحالية', 'ملاحظات'];
const status = {
  unpaid: 'غير مسدد',
  partial: 'جزئي',
  paid: 'مسدد',
  accepted: 'مستلم',
  pending: 'بانتظار الاستلام',
  rejected: 'مرفوض',
};
function report(rows) {
  return [
    [
      'الفترة',
      'النهاية',
      'اسم العائلة',
      'المرجع',
      'التعرفة',
      'السابقة',
      'الحالية',
      'الاستهلاك',
      'المستحق السابق',
      'المستحق الحالي',
      'التسويات',
      'الإجمالي',
      'المدفوع',
      'المتبقي',
      'الحالة',
      'ملاحظات',
    ],
    ...rows.map((c) => [
      c.starts,
      c.ends,
      c.family_name,
      c.reference_code,
      Number(c.rate),
      ...[
        c.previous_reading,
        c.current_reading,
        c.consumption,
        c.previous_due,
        c.amount,
        c.adjustment,
        c.total_due,
        c.paid,
        c.remaining,
      ].map((n) => (n === null ? null : Number(n))),
      status[c.payment_status],
      c.note,
    ]),
  ];
}
module.exports = function ({
  router,
  safe,
  route,
  check,
  checkId,
  managers,
  lock,
  fail,
  log,
  period,
  changeReading,
}) {
  async function selected(q, req, d) {
    const p = await period(q, req.query.period, req.user);
    if (p.department !== d) fail(403, 'الفترة لا تتبع هذا القسم');
    return p;
  }
  route('get', '/:department/excel/:kind', async (req, res) => {
    const d = check(req.user, req.params.department),
      kind = req.params.kind;
    const result = await db.transaction(async (q) => {
      if (kind === 'template') return ['families-template', 'العائلات', [familyHeaders]];
      if (kind === 'families') {
        const data = await families(q, d);
        return [
          'families',
          'الاشتراكات',
          [
            familyHeaders,
            ...data.map((f) => [
              f.name,
              f.reference_code,
              Number(f.initial_reading),
              Number(f.opening_due),
              f.active,
            ]),
          ],
        ];
      }
      if (kind === 'balances') {
        const data = await families(q, d);
        return [
          'balances',
          'الأرصدة الحالية',
          [
            ['العائلة', 'المرجع', 'الافتتاحي', 'المتبقي', 'الاشتراك'],
            ...data.map((f) => [
              f.name,
              f.reference_code,
              Number(f.opening_due),
              Number(f.remaining),
              f.active ? 'نشط' : 'متوقف',
            ]),
          ],
        ];
      }
      if (kind === 'transfers') {
        const { transfers } = await cash(q, d);
        return [
          'transfers',
          'التسليمات',
          [
            ['الرقم', 'المرسل', 'المبلغ', 'الحالة', 'متخذ القرار', 'التاريخ', 'رقم الحركة', 'الملاحظة'],
            ...transfers.map((t) => [
              t.id,
              t.sender,
              Number(t.amount),
              status[t.status],
              t.receiver,
              t.decision_date,
              t.transaction_id,
              t.note,
            ]),
          ],
        ];
      }
      if (kind === 'statement') {
        const data = await statement(q, d, checkId(req.query.family));
        if (!data) fail(404, 'الاشتراك غير موجود');
        return [
          'statement-' + data.family.id,
          'كشف عائلة',
          [
            ...report(data.rows),
            [],
            ['الرصيد الافتتاحي', Number(data.family.opening_due)],
            ['المتبقي', Number(data.remaining)],
            [],
            ['رقم الدفعة', 'الفترة', 'المبلغ', 'المحصّل', 'وقت التحصيل UTC', 'سبب العكس'],
            ...data.payments.map((p) => [
              p.id,
              p.starts,
              Number(p.amount),
              p.author,
              p.created_at.toISOString(),
              p.reversal,
            ]),
            [],
            ['رقم التسوية', 'الفترة', 'المبلغ', 'المسؤول', 'السبب'],
            ...data.adjustments.map((a) => [a.id, a.starts, Number(a.amount), a.author, a.reason]),
          ],
        ];
      }
      if (kind !== 'period' && kind !== 'readings') fail(404, 'نوع الملف غير معروف');
      const p = await selected(q, req, d);
      const rows = (await ledger(q, d)).filter((r) => r.period_id === p.id);
      if (kind === 'readings') {
        if (d === 'services' || p.status !== 'open') fail(400, 'اختر أسبوع مياه مفتوحًا');
        return [
          'readings-' + p.starts,
          'القراءات',
          [
            readingHeaders,
            ...rows
              .filter((r) => r.current_reading === null)
              .map((r) => [r.id, r.family_name, r.reference_code, Number(r.previous_reading), null, r.note]),
          ],
        ];
      }
      return [p.starts, labels[d], report(rows)];
    });
    download(res, d + '-' + result[0], result[1], result[2]);
  });

  // Preview and commit parse the same bytes. Under the section lock recheck all
  // preconditions and the file digest before any write. Duplicate batches are idempotent.
  router.post(
    '/:department/import/:kind',
    safe(async (req, res, next) => {
      managers(req.user);
      check(req.user, req.params.department);
      if (!req.is(mime)) fail(415, 'ارفع ملف Excel بصيغة xlsx');
      next();
    }),
    express.raw({ type: mime, limit: '1mb' }),
    safe(async (req, res) => {
      const d = req.params.department,
        kind = req.params.kind,
        readings = kind === 'readings';
      if (!readings && kind !== 'families') fail(400, 'نوع الاستيراد غير صحيح');
      if (readings && d === 'services') fail(400, 'لا توجد قراءات للخدمات');
      const headers = readings ? readingHeaders : familyHeaders;
      let sheet;
      try {
        sheet = readSheet(req.body);
      } catch {
        fail(400, 'ملف غير صالح. استخدم قالبًا واحدًا دون صيغ وبحد أقصى 500 صف');
      }
      const title = sheet.shift()?.values;
      if (!title || title.length !== headers.length || !headers.every((h, i) => title[i] === h) || !sheet.length)
        fail(400, 'ملف فارغ أو عناوين لا تطابق القالب');
      const digest = createHash('sha256')
        .update(JSON.stringify([d, kind, readings ? req.query.period : null, sheet.map((r) => r.values)]))
        .digest('hex');
      const commit = req.query.confirm !== undefined;
      if (commit && req.query.confirm !== digest) fail(409, 'تغير الملف، كرر المعاينة');
      const result = await db.write(async (q) => {
        await lock(q, d, req.user);
        const old = await q.get('SELECT id,row_count FROM building_imports WHERE department=? AND digest=?', [
          d,
          digest,
        ]);
        if (old) return { digest, count: old.row_count, replayed: true };
        const p = readings ? await selected(q, req, d) : null;
        if (p && p.status !== 'open') fail(409, 'الاستيراد لفترة مفتوحة فقط');
        const stored = p ? (await ledger(q, d)).filter((c) => c.period_id === p.id) : [];
        const seen = new Set(),
          values = [],
          preview = [];
        for (const { line, values: v } of sheet) {
          const bad = (code, msg) => fail(code, 'الصف ' + line + ' — ' + msg);
          const value = (i, optional = false) => {
            if (!v[i] && optional) return 0;
            if (!v[i] || !/^\d+(\.\d+)?$/.test(v[i])) bad(400, 'قيمة رقمية غير صحيحة');
            return Number(v[i]);
          };
          if (v.length > headers.length) bad(400, 'أعمدة إضافية');
          if (readings) {
            const c = stored.find((row) => row.id === value(0));
            if (
              !c ||
              c.family_name !== v[1] ||
              c.reference_code !== (v[2] || '') ||
              Number(c.previous_reading) !== value(3)
            )
              bad(409, 'السجل لا يطابق بيانات الفترة');
            if (!v[4]) continue;
            if (c.current_reading !== null || seen.has(c.id)) bad(409, 'القراءة مسجلة مسبقًا');
            const current = value(4),
              note = v[5] || '';
            if (!validReading(current) || current < Number(c.previous_reading) || note.length > 300)
              bad(400, 'قراءة أو ملاحظة غير صحيحة');
            let total;
            try {
              total = waterAmount(c.previous_reading, current, p.rate);
            } catch {
              bad(400, 'قيمة الاستهلاك خارج النطاق');
            }
            if (cents(total) + cents(c.previous_due) + cents(c.adjustment) < cents(c.paid))
              bad(409, 'المدفوع يتجاوز المستحق');
            seen.add(c.id);
            values.push({ c, b: { current_reading: current, note } });
            preview.push({ name: c.family_name, ref: c.reference_code, reading: current, amount: total });
          } else {
            if (v[4] && !['0', '1'].includes(v[4])) bad(400, 'نشط يقبل 0 أو 1');
            const f = familyData(
              {
                name: v[0],
                reference_code: v[1] || '',
                initial_reading: value(2, true),
                opening_due: value(3, true),
                active: v[4] !== '0',
              },
              d,
              bad
            );
            const key = JSON.stringify([f.name, f.reference_code]).toLowerCase();
            if (
              seen.has(key) ||
              (await q.get(
                `SELECT f.id FROM building_families f JOIN building_subscriptions s ON f.id=s.family_id
       WHERE s.department=? AND f.location=? AND f.name=? AND f.reference_code=?`,
                [d, location(d), f.name, f.reference_code]
              ))
            )
              bad(409, 'اشتراك مكرر');
            seen.add(key);
            values.push(f);
            preview.push({
              name: f.name,
              ref: f.reference_code,
              reading: f.initial_reading,
              amount: f.opening_due,
              active: f.active,
            });
          }
        }
        if (!values.length) fail(400, 'لا توجد قراءات جديدة');
        if (!commit) return { digest, count: values.length, preview };
        for (const v of values) {
          if (readings) await changeReading(q, p, v.c, v.b, req.user);
          else await subscribe(q, d, v, fail);
        }
        await q.run('INSERT INTO building_imports(department,digest,row_count,created_by) VALUES(?,?,?,?)', [
          d,
          digest,
          values.length,
          req.user.id,
        ]);
        await log(
          req.user.id,
          'building_import',
          'استيراد ' + values.length + ' ' + (readings ? 'قراءة' : 'اشتراك') + ' في ' + labels[d],
          q
        );
        return { digest, count: values.length, imported: true };
      });
      res.json(result);
    })
  );
};
