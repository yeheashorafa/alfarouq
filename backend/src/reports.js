const db = require('./db');
const { ledger } = require('./ledger');
const { departments, labels, cents, units } = require('./accounting');
const { validId, validDate } = require('./validation');
const { sheetsWorkbook, mime } = require('./xlsx');

function send(res, format, reports, fail) {
  if (format === 'json') return res.json({ reports });
  if (format !== 'xlsx') fail(400, 'صيغة غير مدعومة');
  const sheets = reports.map((r) => ({
    title: r.title,
    header: 2,
    rows: [[r.title], [r.subtitle], r.headers, ...r.rows, [], ...r.totals],
  }));
  res.attachment('alfarouq-report.xlsx').type(mime).send(sheetsWorkbook(sheets));
}
const sum = (items, field) => items.reduce((v, r) => v + cents(r[field]), 0) / 100;
const reading = (value) => (value == null ? null : Number(value));
function collection(p, payer, rows) {
  const water = p.department !== 'services';
  const unit = water ? (p.unit === 'kg' ? 'الكيلو' : 'الكوب') : 'الخدمات';
  const missing = (r) => water && r.current_reading === null;
  const status = (r) =>
    missing(r)
      ? 'بانتظار القراءة'
      : !cents(r.remaining)
        ? cents(r.paid)
          ? 'دفع'
          : 'لا مستحق'
        : !cents(r.current_remaining) && cents(r.paid)
          ? 'باقي دين سابق'
          : cents(r.paid)
            ? 'دفع جزئي'
            : 'لم يدفع';
  return {
    title: labels[p.department],
    subtitle: [
      payer || 'غير مربوط',
      p.starts + ' — ' + p.ends,
      'سعر ' + unit + ' ' + p.rate + ' ₪',
      p.status === 'open' ? 'مفتوحة' : 'مغلقة',
    ].join('   •   '),
    headers: [
      'اسم العائلة',
      'المرجع',
      ...(water ? ['السابقة', 'الحالية', 'الاستهلاك'] : []),
      'السعر',
      'المبلغ',
      'دين سابق',
      'تسوية',
      'المدفوع',
      'باقي سابق',
      'باقي حالي',
      'المتبقي',
      'الحالة',
      'ملاحظات',
    ],
    rows: rows.map((r) => [
      r.family_name,
      r.reference_code,
      ...(water ? [r.previous_reading, r.current_reading, r.consumption].map(reading) : []),
      Number(p.rate),
      missing(r) ? null : Number(r.amount),
      Number(r.previous_due),
      Number(r.adjustment),
      Number(r.paid),
      Number(r.previous_remaining),
      Number(r.current_remaining),
      Number(r.remaining),
      status(r),
      r.note,
    ]),
    totals: [
      ['العائلات', rows.length],
      ...(water
        ? [
            ['الاستهلاك', rows.reduce((n, r) => n + units(r.consumption), 0) / 1000],
            ['قراءات ناقصة', rows.filter(missing).length],
          ]
        : []),
      ['السابق', sum(rows, 'previous_due')],
      ['الفترة', sum(rows, 'amount')],
      ['التسويات', sum(rows, 'adjustment')],
      ['المحصّل', sum(rows, 'paid')],
      ['المتبقي', sum(rows, 'remaining')],
    ],
  };
}

function register({ route, check, fail, period }) {
  route('get', '/reports/collection', async (req, res) => {
    const keys = Object.keys(req.query).filter((k) => k !== 'format');
    if (!keys.length || keys.some((k) => !departments.includes(k))) fail(400, 'اختر قسمًا وفترة');
    const reports = await db.transaction(async (q) => {
      const result = [];
      for (const d of keys) {
        check(req.user, d);
        const p = await period(q, req.query[d], req.user);
        if (p.department !== d) fail(403, 'الفترة لا تتبع القسم');
        const payer = await q.get(
          'SELECT p.name FROM building_departments d LEFT JOIN payers p ON p.id=d.payer_id WHERE d.code=?',
          [d]
        );
        const rows = (await ledger(q, d)).filter((r) => r.period_id === p.id);
        result.push(collection(p, payer.name, rows));
      }
      return result;
    });
    send(res, req.query.format, reports, fail);
  });
}

async function financial(req, res, fail) {
  const { from, to, payer, format } = req.query;
  if (!validDate(from) || !validDate(to) || from > to || (payer !== undefined && !validId(payer)))
    fail(400, 'تحقق من الفترة والمسؤول');
  const report = await db.transaction(async (q) => {
    const person = payer && (await q.get('SELECT name FROM payers WHERE id=?', [Number(payer)]));
    if (payer && !person) fail(404, 'المسؤول غير موجود');
    const list = await q.all(
      "SELECT t.id,t.date,t.amount,t.category,t.note,t.type,p.name FROM transactions t JOIN payers p ON p.id=t.payer_id WHERE t.status='active' AND t.date BETWEEN ? AND ?" +
        (payer ? ' AND t.payer_id=?' : '') +
        ' ORDER BY t.date,t.id',
      payer ? [from, to, Number(payer)] : [from, to]
    );
    const received = sum(
      list.filter((t) => t.type === 'income'),
      'amount'
    );
    const spent = sum(
      list.filter((t) => t.type === 'expense'),
      'amount'
    );
    return {
      title: 'حركات الصندوق',
      subtitle: [person?.name || 'كل مسؤولي الدفع', from + ' — ' + to, 'الحركات الفعّالة بالشيكل'].join(
        '   •   '
      ),
      headers: ['مسؤول الدفع', 'التاريخ', 'رقم الحركة', 'البند', 'المستلم', 'المصروف', 'الملاحظات'],
      rows: list.map((t) => [
        t.name,
        t.date,
        t.id,
        t.category,
        t.type === 'income' ? Number(t.amount) : null,
        t.type === 'expense' ? Number(t.amount) : null,
        t.note,
      ]),
      totals: [
        ['الحركات', list.length],
        ['المستلم', received],
        ['المصروف', spent],
        ['الصافي', (cents(received) - cents(spent)) / 100],
      ],
    };
  });
  send(res, format, [report], fail);
}
module.exports = { register, financial };
