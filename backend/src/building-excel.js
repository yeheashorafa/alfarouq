const db = require('./db');
const { download } = require('./xlsx');
const { families, ledger, statement, cash } = require('./ledger');
const { collection, send } = require('./reports');
const familyHeaders = ['اسم العائلة', 'القراءة الأولية', 'الرصيد السابق', 'نشط'];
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
    ...rows.flatMap((c) => [
      ...(c.fills?.length > 1 ? c.fills.map((x,i) => [
        c.starts,c.ends,c.family_name + ' · تعبئة ' + (i+1),Number(c.rate),
        Number(x.previous_reading),Number(x.current_reading),Number(x.consumption),null,Number(x.amount),
      ]) : []),
      [
      c.starts,
      c.ends,
      c.fills?.length > 1 ? 'مجموع ' + c.family_name : c.family_name,
      Number(c.rate),
      ...[
        c.fills?.length > 1 ? null : c.previous_reading,
        c.fills?.length > 1 ? null : c.current_reading,
        c.consumption,
        c.previous_due,
        c.amount,
        c.adjustment,
        c.total_due,
        c.paid,
        c.remaining,
      ].map((n) => (n === null ? null : Number(n))),
      c.department !== 'services' && c.current_reading === null ? 'بانتظار القراءة' : status[c.payment_status],
      c.note,
      ],
    ]),
  ];
}
module.exports = function ({ route, check, checkId, fail, period }) {
  async function selected(q, req, d) {
    const p = await period(q, req.query.period, req.user);
    if (p.department !== d) fail(403, 'الفترة لا تتبع هذا القسم');
    return p;
  }
  route('get', '/:department/excel/:kind', async (req, res) => {
    const d = check(req.user, req.params.department),
      kind = req.params.kind;
    const result = await db.transaction(async (q) => {
      if (kind === 'families') {
        const data = await families(q, d);
        return [
          'families',
          'الاشتراكات',
          [
            familyHeaders,
            ...data.map((f) => [
              f.name,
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
            ['العائلة', 'الافتتاحي', 'المتبقي', 'الاشتراك'],
            ...data.map((f) => [
              f.name,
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
      if (kind !== 'period') fail(404, 'نوع الملف غير معروف');
      const p = await selected(q, req, d);
      const rows = (await ledger(q, d)).filter((r) => r.period_id === p.id);
      const payer = await q.get(
        'SELECT p.name FROM building_departments d LEFT JOIN payers p ON p.id=d.payer_id WHERE d.code=?', [d]
      );
      return collection(p, payer.name, rows);
    });
    if (kind === 'period') return send(res, 'xlsx', [result], fail);
    download(res, d + '-' + result[0], result[1], result[2]);
  });
};
