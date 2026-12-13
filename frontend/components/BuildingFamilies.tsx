import { useEffect, useState } from 'react';
import type { Department } from '@/lib/types';
import { base, path, type Family, type Person, type Statement, type Run } from '@/lib/operations';
import { money, fmtDate, fmtDateTime } from '@/lib/format';
import { api } from '@/lib/api';
import { Totals } from './BuildingSummary';

type Props = {
  department: Department;
  families: Family[];
  directory: Person[];
  admin: boolean;
  manager: boolean;
  busy: boolean;
  run: Run;
};
export default function BuildingFamilies({
  department: d,
  families,
  directory,
  admin,
  manager,
  busy,
  run,
}: Props) {
  const services = d === 'services',
    url = base + '/' + d + '/families';
  const [existing, setExisting] = useState(''),
    [search, setSearch] = useState(''),
    [account, setAccount] = useState<number | null>(null);
  const [edit, setEdit] = useState<Family | null>(null);
  const [statement, setStatement] = useState<Statement | null>(null),
    [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    setError('');
    setStatement(null);
    if (account)
      api<Statement>(url + '/' + account + '/statement')
        .then((data) => {
          if (active) setStatement(data);
        })
        .catch((e) => {
          if (active) setError(e.message);
        });
    return () => {
      active = false;
    };
  }, [account, families, url]);
  return (
    <div className="building-block">
      <section className="card">
        <h3>إضافة اشتراك</h3>
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            const form = e.currentTarget;
            const data = new FormData(form);
            const body = {
              ...(existing
                ? { family_id: Number(existing) }
                : { name: data.get('name'), reference_code: data.get('ref') }),
              initial_reading: Number(data.get('initial') || 0),
              opening_due: Number(data.get('opening')),
              active: !data.has('excluded'),
            };
            if (await run(() => api(url, { body }), 'تمت إضافة الاشتراك')) {
              form.reset();
              setExisting('');
              setSearch('');
            }
          }}
        >
          {d !== 'water_external' && (
            <label>
              من عائلات العمارة
              <select className="input" value={existing} onChange={(e) => setExisting(e.target.value)}>
                <option value="">إضافة عائلة جديدة</option>
                {directory.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.name} {f.reference_code}
                  </option>
                ))}
              </select>
            </label>
          )}
          <div className="fgrid">
            {!existing && (
              <>
                <label>
                  اسم العائلة
                  <input className="input" name="name" maxLength={120} required />
                </label>
                <label>
                  رقم الشقة أو المرجع
                  <input name="ref" className="input" maxLength={60} />
                </label>
              </>
            )}
            {!services && (
              <label>
                القراءة الأولية
                <input
                  className="input"
                  name="initial"
                  type="number"
                  min="0"
                  max="10000000000"
                  step=".001"
                  defaultValue="0"
                  required
                />
              </label>
            )}
            <label>
              الرصيد السابق
              <input
                className="input"
                name="opening"
                type="number"
                min="0"
                step=".01"
                max="10000000"
                defaultValue="0"
                required
              />
            </label>
          </div>
          <label className="check">
            <input name="excluded" type="checkbox" /> استثناء من الاشتراك مع الاحتفاظ بالرصيد
          </label>
          <button className="btn gold" disabled={busy}>
            إضافة اشتراك
          </button>
        </form>
      </section>
      <section className="card">
        <h3>الاشتراكات ({families.length})</h3>
        <p className="muted">يبدأ الإيقاف والتفعيل من الفترة التالية. تبقى المستحقات السابقة قابلة للسداد.</p>
        <label>
          بحث بالاسم أو المرجع
          <input className="input" type="search" value={search} onChange={(e) => setSearch(e.target.value)} />
        </label>
        {families
          .filter((f) => (f.name + ' ' + f.reference_code).includes(search.trim()))
          .map((f) => (
            <article className="family" key={f.id}>
              <div className="head">
                <strong>
                  {f.name} {f.reference_code}
                </strong>
                <span className="tag">{f.active ? 'نشط' : 'مستثنى'}</span>
              </div>
              <p>
                المتبقي <bdi>{money(Number(f.remaining))}</bdi>
              </p>
              <div className="actions">
                <button
                  className="btn sm gold"
                  disabled={busy}
                  onClick={() => setAccount(account === f.id ? null : f.id)}
                >
                  {account === f.id ? 'إخفاء الكشف' : 'كشف الحساب'}
                </button>
                <button
                  className="btn sm ghost"
                  disabled={busy}
                  onClick={() =>
                    void run(() => api(url + '/' + f.id, { method: 'PATCH', body: { active: !f.active } }))
                  }
                >
                  {f.active ? 'إيقاف الاشتراك' : 'تفعيل الاشتراك'}
                </button>
                {manager && (
                  <button className="btn sm ghost" disabled={busy} onClick={() => setEdit(f)}>
                    تعديل البيانات
                  </button>
                )}
              </div>
              {edit?.id === f.id && (
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    if (
                      await run(() =>
                        api(url + '/' + f.id, {
                          method: 'PATCH',
                          body: {
                            name: edit.name,
                            reference_code: edit.reference_code,
                            ...(Number(edit.initial_reading) !== Number(f.initial_reading)
                              ? { initial_reading: Number(edit.initial_reading) }
                              : {}),
                            ...(Number(edit.opening_due) !== Number(f.opening_due)
                              ? { opening_due: Number(edit.opening_due) }
                              : {}),
                          },
                        })
                      )
                    )
                      setEdit(null);
                  }}
                >
                  <p className="muted">التعديل يشمل الأقسام المشتركة ويحفظ اسم العائلة في الفترات المغلقة.</p>
                  <div className="fgrid">
                    <label>
                      الاسم
                      <input
                        className="input"
                        required
                        value={edit.name}
                        maxLength={120}
                        onChange={(e) => setEdit({ ...edit, name: e.target.value })}
                      />
                    </label>
                    <label>
                      المرجع
                      <input
                        className="input"
                        value={edit.reference_code}
                        maxLength={60}
                        onChange={(e) => setEdit({ ...edit, reference_code: e.target.value })}
                      />
                    </label>
                    {!services && (
                      <label>
                        تصحيح القراءة الأولية
                        <input
                          className="input"
                          required
                          type="number"
                          min="0"
                          max="10000000000"
                          step=".001"
                          value={edit.initial_reading}
                          onChange={(e) => setEdit({ ...edit, initial_reading: e.target.value })}
                        />
                      </label>
                    )}
                    <label>
                      تصحيح الرصيد الافتتاحي
                      <input
                        className="input"
                        required
                        type="number"
                        min="0"
                        max="10000000"
                        step=".01"
                        value={edit.opening_due}
                        onChange={(e) => setEdit({ ...edit, opening_due: e.target.value })}
                      />
                    </label>
                  </div>
                  <p className="muted">تتطلب الأرصدة والقراءات الافتتاحية صلاحية المدير بعد إغلاق أول فترة.</p>
                  <div className="actions">
                    <button disabled={busy} className="btn gold">
                      حفظ التعديل
                    </button>
                    <button type="button" className="btn ghost" onClick={() => setEdit(null)}>
                      تراجع
                    </button>
                  </div>
                </form>
              )}
              {account === f.id &&
                (error ? (
                  <p role="alert">{error}</p>
                ) : statement?.family.id === f.id ? (
                  <div className="statement">
                    <div className="head">
                      <h4>كشف حساب {f.name}</h4>
                      <a
                        className="btn sm ghost"
                        download
                        href={base + '/' + d + '/excel/statement?family=' + f.id}
                      >
                        تنزيل كشف Excel
                      </a>
                    </div>
                    <Totals
                      items={[
                        ['الافتتاحي', Number(f.opening_due)],
                        ['الفواتير', Number(statement.amount)],
                        ['التسويات', Number(statement.adjustment)],
                        ['المدفوع', Number(statement.paid)],
                        ['المتبقي', Number(statement.remaining)],
                      ]}
                    />
                    <table className="tbl">
                      <thead>
                        <tr>
                          <th>الفترة</th>
                          <th>السابق</th>
                          <th>الحالي</th>
                          <th>التسوية</th>
                          <th>المدفوع</th>
                          <th>المتبقي</th>
                        </tr>
                      </thead>
                      <tbody>
                        {statement.rows.map((r) => (
                          <tr key={r.id}>
                            <td data-label="الفترة">{fmtDate(r.starts)}</td>
                            <td data-label="السابق">{r.previous_due}</td>
                            <td data-label="الحالي">{r.amount}</td>
                            <td data-label="التسوية">{r.adjustment}</td>
                            <td data-label="المدفوع">{r.paid}</td>
                            <td data-label="المتبقي">{r.remaining}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    <h4>سجل الدفعات</h4>
                    {!statement.payments.length && <p className="muted">لا توجد دفعات.</p>}
                    {statement.payments.map((p) => {
                      const c = statement.rows.find((r) => r.id === p.charge_id);
                      return (
                        <div key={p.id} className="st">
                          <span>
                            #{p.id} · {fmtDateTime(p.created_at)} · {p.author} ·{' '}
                            <bdi>{money(Number(p.amount))}</bdi>
                            {p.allocation === 'current' && ' · للفترة الحالية فقط'}
                            {p.allocation === 'full' && ' · سداد كامل'}
                          </span>
                          {p.reversal ? (
                            <span className="exp">
                              عكسها {p.reversed_by} — {p.reversal}
                            </span>
                          ) : (
                            manager &&
                            c &&
                            (admin || c.status === 'open') && (
                              <button
                                className="btn sm ghost"
                                disabled={busy}
                                onClick={() => {
                                  const reason = prompt('سبب عكس الدفعة رقم ' + p.id + ' دون حذفها');
                                  if (reason)
                                    void run(
                                      () => api(path(c) + '/payment/' + p.id + '/reverse', { body: { reason } }),
                                      'تم عكس الدفعة'
                                    );
                                }}
                              >
                                عكس الدفعة
                              </button>
                            )
                          )}
                        </div>
                      );
                    })}
                    {statement.adjustments.length > 0 && <h4>سجل التسويات</h4>}
                    {statement.adjustments.map((a) => (
                      <p key={a.id}>
                        {fmtDate(a.starts)} · {a.author} · {a.reason} · <bdi>{money(Number(a.amount))}</bdi>
                      </p>
                    ))}
                  </div>
                ) : (
                  <p>جارٍ تحميل الكشف…</p>
                ))}
            </article>
          ))}
        {!families.length && <p className="muted">أضف أول عائلة لبدء التحصيل.</p>}
      </section>
    </div>
  );
}
