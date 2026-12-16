import { useState } from 'react';
import type { Movement } from '@/lib/types';
import { fmtDate, money } from '@/lib/format';

const defaults = {
  type: '',
  payer: '',
  category: '',
  source: '',
  from: '',
  to: '',
  min: '',
  max: '',
  search: '',
  sort: 'date-desc',
};
const pageSize = 8;

export default function PublicMovements({ rows }: { rows: Movement[] }) {
  const [f, set] = useState(defaults);
  const payers = [...new Set(rows.map((r) => r.payer).filter(Boolean))].sort((a, b) =>
    a.localeCompare(b, 'ar')
  );
  const [page, go] = useState(0);
  const bind = (key: keyof typeof defaults) => ({
    value: f[key],
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
      set({ ...f, [key]: e.target.value });
      go(0);
    },
  });
  const invalid = (f.from && f.to && f.from > f.to) || (f.min && f.max && Number(f.min) > Number(f.max));
  const filtered = rows.filter(
    (r) =>
      !invalid &&
      (!f.type || r.type === f.type) &&
      (!f.payer || r.payer === f.payer) &&
      (!f.category || r.category === f.category) &&
      (!f.source || r.source === f.source) &&
      (!f.from || r.date >= f.from) &&
      (!f.to || r.date <= f.to) &&
      (!f.min || r.amount >= Number(f.min)) &&
      (!f.max || r.amount <= Number(f.max)) &&
      [
        r.payer || '',
        r.note || '',
        r.category,
        r.source,
        r.date,
        fmtDate(r.date),
        String(r.amount),
        r.type === 'income' ? 'مدخول' : 'مصروف',
      ].some((value) => value.includes(f.search.trim()))
  );
  if (f.sort === 'date-asc') filtered.reverse();
  if (f.sort.startsWith('amount'))
    filtered.sort((a, b) => (f.sort === 'amount-asc' ? a.amount - b.amount : b.amount - a.amount));
  const pages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const current = Math.min(page, pages - 1);
  const total = (type: string) =>
    filtered.reduce((n, r) => n + (r.type === type ? Math.round(r.amount * 100) : 0), 0);
  const income = total('income'),
    expense = total('expense');
  return (
    <section className="card movements" aria-labelledby="recent-title">
      <div className="head">
        <h3 id="recent-title">آخر الحركات</h3>
        <button
          className="btn ghost sm"
          onClick={() => {
            set(defaults);
            go(0);
          }}
        >
          مسح الفلاتر
        </button>
      </div>
      <div className="movement-main">
        <label>
          مسؤول الدفع
          <select className="input" aria-label="مسؤول الدفع" {...bind('payer')}>
            <option value="">كل المسؤولين</option>
            {payers.map((name) => (
              <option key={name}>{name}</option>
            ))}
            {f.payer && !payers.includes(f.payer) && <option>{f.payer}</option>}
          </select>
        </label>
        <label>
          نوع الحركة
          <select className="input" {...bind('type')}>
            <option value="">كل الحركات</option>
            <option value="income">مدخول</option>
            <option value="expense">مصروف</option>
          </select>
        </label>
        <label>
          بحث في الحركات
          <input
            type="search"
            placeholder="المسؤول، البند، التاريخ أو المبلغ"
            className="input"
            {...bind('search')}
          />
        </label>
      </div>
      <details>
        <summary>البند والمصدر والتاريخ والمبلغ والترتيب</summary>
        <div className="fgrid">
          {(['category', 'source'] as const).map((key) => (
            <label key={key}>
              {key === 'category' ? 'البند' : 'المصدر'}
              <select className="input" {...bind(key)}>
                <option value="">الكل</option>
                {[...new Set(rows.map((r) => r[key]))].sort().map((value) => (
                  <option key={value}>{value}</option>
                ))}
              </select>
            </label>
          ))}
          <label>
            من تاريخ
            <input className="input" type="date" {...bind('from')} />
          </label>
          <label>
            إلى تاريخ
            <input className="input" type="date" {...bind('to')} />
          </label>
          <label>
            أقل مبلغ
            <input className="input" min="0" step=".01" type="number" {...bind('min')} />
          </label>
          <label>
            أعلى مبلغ
            <input className="input" min="0" step=".01" type="number" {...bind('max')} />
          </label>
          <label>
            الترتيب
            <select className="input" {...bind('sort')}>
              <option value="date-desc">الأحدث أولًا</option>
              <option value="date-asc">الأقدم أولًا</option>
              <option value="amount-desc">الأعلى مبلغًا</option>
              <option value="amount-asc">الأقل مبلغًا</option>
            </select>
          </label>
        </div>
      </details>
      {invalid ? (
        <p role="alert" className="alert err">
          راجع ترتيب التاريخ أو حدود المبلغ.
        </p>
      ) : (
        <>
          <div className="movement-totals" role="status">
            <strong>{filtered.length} حركة</strong>
            <span className="inc">مدخولات {money(income / 100)}</span>
            <span className="exp">مصروفات {money(expense / 100)}</span>
            <strong>الصافي {money((income - expense) / 100)}</strong>
          </div>
          {!filtered.length ? (
            <p className="empty">لا توجد حركات مطابقة.</p>
          ) : (
            <table className="movement-table" aria-label="الحركات المالية">
              <thead>
                <tr>
                  {['التاريخ', 'مسؤول الدفع', 'النوع', 'البند', 'المصدر', 'المبلغ'].map((label) => (
                    <th key={label} scope="col">
                      {label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {filtered.slice(current * pageSize, (current + 1) * pageSize).map((r, i) => (
                  <tr key={i}>
                    <td data-label="التاريخ">{fmtDate(r.date)}</td>
                    <td data-label="مسؤول الدفع">{r.payer || '—'}</td>
                    <td data-label="النوع">
                      <span className={'chip ' + (r.type === 'income' ? 'i' : 'e')}>
                        {r.type === 'income' ? 'مدخول' : 'مصروف'}
                      </span>
                    </td>
                    <td data-label="البند">
                      {r.category}
                      {r.note && <small className="movement-note">{r.note}</small>}
                    </td>
                    <td data-label="المصدر">{r.source}</td>
                    <td data-label="المبلغ">
                      <bdi className={r.type === 'income' ? 'inc' : 'exp'}>{money(r.amount)}</bdi>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {pages > 1 && (
            <div className="head pager">
              <button className="btn sm ghost" disabled={!current} onClick={() => go(current - 1)}>
                السابق
              </button>
              <span>
                صفحة {current + 1} من {pages}
              </span>
              <button className="btn sm ghost" disabled={current + 1 === pages} onClick={() => go(current + 1)}>
                التالي
              </button>
            </div>
          )}
        </>
      )}
    </section>
  );
}
