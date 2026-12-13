import { useEffect, useRef, useState } from 'react';
import type { Department } from '@/lib/types';
import { base, path, type Family, type Person, type Statement, type Run } from '@/lib/operations';
import { money, fmtDate, fmtDateTime } from '@/lib/format';
import { api } from '@/lib/api';
import { Totals } from './BuildingSummary';

type Props = {
  department: Department;
  families: Family[];
  admin: boolean;
  manager: boolean;
  busy: boolean;
  run: Run;
};
export default function BuildingFamilies({ department: d, families, admin, manager, busy, run }: Props) {
  const services = d === 'services',
    url = base + '/' + d + '/families';
  const [search, setSearch] = useState(''),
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
        <h3>العائلات ({families.length})</h3>
        <p className="muted">أي تغيير في الاشتراك يبدأ من الكشف القادم. يمكن تسديد الديون القديمة في أي وقت.</p>
        <label>
          بحث بالاسم أو رقم الشقة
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
                          lang="en"
                          min="0"
                          max="10000000000"
                          step=".001"
                          value={edit.initial_reading}
                          onChange={(e) => setEdit({ ...edit, initial_reading: e.target.value })}
                        />
                      </label>
                    )}
                    <label>
                      تصحيح الدين السابق
                      <input
                        className="input"
                        required
                        type="number"
                        lang="en"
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
                              ألغاها {p.reversed_by} — {p.reversal}
                            </span>
                          ) : (
                            manager &&
                            c &&
                            (admin || c.status === 'open') && (
                              <button
                                className="btn sm ghost"
                                disabled={busy}
                                onClick={() => {
                                  const reason = prompt('سبب إلغاء الدفعة رقم ' + p.id);
                                  if (reason)
                                    void run(
                                      () =>
                                        api(path(c) + '/payment/' + p.id + '/reverse', { body: { reason } }),
                                      'تم إلغاء الدفعة'
                                    );
                                }}
                              >
                                إلغاء الدفعة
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

export function AddFamily({
  department,
  directory,
  busy,
  run,
  error,
  close,
}: Pick<Props, 'department' | 'busy' | 'run'> & { directory: Person[]; error: string; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [existing, choose] = useState('');
  const [attempted, attempt] = useState(false);
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  return (
    <dialog
      className="pay-dialog add-family"
      aria-labelledby="add-title"
      ref={dialog}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
    >
      <h3 id="add-title">إضافة عائلة</h3>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          attempt(true);
          const fields = new FormData(e.currentTarget);
          const body = {
            ...(existing
              ? { family_id: Number(existing) }
              : { name: fields.get('name'), reference_code: fields.get('ref') || '' }),
            initial_reading: Number(fields.get('initial') || 0),
            opening_due: Number(fields.get('opening') || 0),
            active: !fields.has('excluded'),
          };
          if (await run(() => api(base + '/' + department + '/families', { body }), 'تمت إضافة العائلة'))
            close();
        }}
      >
        {attempted && error && (
          <p className="alert err" role="alert">
            {error}
          </p>
        )}
        {department !== 'water_external' && !!directory.length && (
          <label>
            من عائلات العمارة
            <select className="input" value={existing} onChange={(e) => choose(e.target.value)}>
              <option value="">كتابة اسم جديد</option>
              {directory.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name} {f.reference_code}
                </option>
              ))}
            </select>
          </label>
        )}
        {!existing && (
          <label>
            اسم العائلة
            <input className="input" name="name" maxLength={120} required pattern=".*\S.*" />
          </label>
        )}
        {department !== 'services' && (
          <label>
            قراءة العداد السابقة
            <input
              className="input"
              name="initial"
              type="number"
              lang="en"
              inputMode="decimal"
              min="0"
              max="10000000000"
              step=".001"
              defaultValue="0"
              required
            />
          </label>
        )}
        <details>
          <summary>{existing ? 'دين سابق أو استثناء' : 'رقم الشقة أو دين سابق'}</summary>
          {!existing && (
            <label>
              رقم الشقة أو المرجع
              <input name="ref" className="input" maxLength={60} />
            </label>
          )}
          <label>
            الدين السابق (₪)
            <input
              className="input"
              name="opening"
              type="number"
              lang="en"
              inputMode="decimal"
              min="0"
              step=".01"
              max="10000000"
              defaultValue="0"
            />
          </label>
          <label className="check">
            <input name="excluded" type="checkbox" />
            لا تحسب رسومًا جديدة لهذه العائلة
          </label>
        </details>
        <div className="actions">
          <button className="btn gold" disabled={busy}>
            حفظ العائلة
          </button>
          <button className="btn ghost" disabled={busy} type="button" onClick={close}>
            إلغاء
          </button>
        </div>
      </form>
    </dialog>
  );
}
