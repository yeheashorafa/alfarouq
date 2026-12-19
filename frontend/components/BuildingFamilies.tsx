import { useEffect, useRef, useState } from 'react';
import type { Department } from '@/lib/types';
import { departmentLabels } from '@/lib/building';
import { base, path, type Charge, type Period, type Family, type Person, type Statement, type Run } from '@/lib/operations';
import { money, fmtDate, fmtDateTime } from '@/lib/format';
import { api } from '@/lib/api';
import { Totals } from './BuildingSummary';

type Props = {
  department: Department;
  families: Family[];
  familyActions: (id: number) => React.ReactNode;
  admin: boolean;
  manager: boolean;
  busy: boolean;
  run: Run;
};
export default function BuildingFamilies({ department: d, families, admin, manager, busy, run, familyActions }: Props) {
  const url = base + '/' + d + '/families';
  const [search, setSearch] = useState(''),
    [account, setAccount] = useState<number | null>(null);
  const [statement, setStatement] = useState<Statement | null>(null),
    [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    setError('');
    setStatement(null);
    if (account && !families.some(f => f.id === account)) {
      setAccount(null);
      return;
    }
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
          بحث بالاسم
          <input className="input" type="search" value={search} onChange={(e) => setSearch(e.target.value)} />
        </label>
        {families
          .filter((f) => f.name.includes(search.trim()))
          .map((f) => (
            <article className="family" key={f.id}>
              <div className="head">
                <strong>
                  {f.name}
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
                {familyActions(f.id)}
              </div>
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
                            <td data-label="السابق">{money(Number(r.previous_due))}</td>
                            <td data-label="الحالي">{money(Number(r.amount))}</td>
                            <td data-label="التسوية">{money(Number(r.adjustment))}</td>
                            <td data-label="المدفوع">{money(Number(r.paid))}</td>
                            <td data-label="المتبقي">{money(Number(r.remaining))}</td>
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
                            {manager && p.received_amount != null && Number(p.received_amount) !== Number(p.amount) &&
                              <small> معتمد في الكشف · المقبوض فعلًا <bdi>{money(Number(p.received_amount))}</bdi></small>}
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
              : { name: fields.get('name') }),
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
                  {f.name}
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
        {department === 'water_internal' && (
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
          <summary>دين سابق أو استثناء</summary>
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

export type FamilyAction = { mode: 'edit' | 'remove'; family: Family };
type DialogProps = FamilyAction & Pick<Props,'department'|'admin'|'manager'|'busy'|'run'> & {
  period?: Period;
  row?: Charge;
  error: string;
  close: () => void;
};

export function FamilyDialog(props: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const { mode, busy, close, error, family } = props;
  useEffect(() => {
    const el = ref.current!;
    el.showModal();
    return () => el.close();
  }, []);
  return (
    <dialog className="pay-dialog add-family family-dialog" ref={ref} aria-labelledby="family-title"
      onCancel={e => { e.preventDefault(); if (!busy) close(); }}>
      <h3 id="family-title">{mode === 'edit' ? 'تعديل بيانات العائلة' : 'هل أنت متأكد من حذف العائلة؟'}</h3>
      <p className="family-caption">{family.name} · {departmentLabels[props.department]}</p>
      {error && <p className="alert err" role="alert">{error}</p>}
      {mode === 'edit' ? <EditFamily {...props} /> : <RemoveFamily {...props} />}
    </dialog>
  );
}

function EditFamily({ family: f, department, busy, run, close, manager, admin, period, row }: DialogProps) {
  const services = department === 'services';
  const external = department === 'water_external';
  const sharedName = f.shared && !manager;
  const locked = f.has_closed && !admin;
  const entry = period?.status === 'open' ? row : undefined;
  const save = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fields = new FormData(e.currentTarget);
    const changes: Record<string, unknown> = {};
    if (!sharedName) {
      const name = String(fields.get('name')).trim();
      const reference_code = f.reference_code;
      if (name !== f.name) Object.assign(changes, { name, reference_code });
    }
    if (!locked) {
      const initial = Number(fields.get('initial'));
      const opening = Number(fields.get('opening'));
      if (department === 'water_internal' && initial !== Number(f.initial_reading)) changes.initial_reading = initial;
      if (opening !== Number(f.opening_due)) changes.opening_due = opening;
    }
    if (fields.has('active') !== !!f.active) changes.active = fields.has('active');
    if (entry && period) {
      const reading = fields.get('reading');
      const value = !services && reading !== '' ? Number(reading) : null;
      const note = String(fields.get('note')).trim();
      const previous = entry.current_reading === null ? null : Number(entry.current_reading);
      const prior = fields.get('previous');
      const start = prior === '' || prior === null ? null : Number(prior);
      const oldStart = entry.previous_reading === null ? null : Number(entry.previous_reading);
      if (value !== previous || note !== entry.note || (external && start !== oldStart)) {
        changes.current = {
          id: entry.id, current_reading: value, note,
          ...(external ? { previous_reading: start, expected_fills: entry.fill_version } : {}),
          expected_reading: entry.current_reading, expected_note: entry.note,
          expected_previous: entry.previous_reading, expected_rate: period.rate,
        };
      }
    }
    if (!Object.keys(changes).length) return close();
    const expected = { name:f.name, reference_code:f.reference_code, initial_reading:f.initial_reading,
      opening_due:f.opening_due, active:f.active };
    if (await run(() => api(base+'/'+department+'/families/'+f.id,
        { method:'PATCH', body:{...changes,expected} }), 'تم حفظ التعديلات')) close();
  };
  return (
    <form onSubmit={save}>
      <div className="family-fields">
        <label>اسم العائلة
          <input className="input" name="name" defaultValue={f.name} maxLength={120} disabled={sharedName} required />
        </label>
      </div>
      {f.shared && <small className="muted">{sharedName ?
        'العائلة مشتركة مع قسم آخر. تعديل الاسم متاح للمدير والمالي.' :
        'تعديل الاسم يشمل الخدمات والمياه الداخلية.'}</small>}
      <div className="family-fields">
        {department === 'water_internal' && <label>أول قراءة للعداد
          <input className="input" name="initial" type="number" inputMode="decimal" min="0" max="10000000000"
            step=".001" required defaultValue={f.initial_reading} disabled={locked}/>
        </label>}
        <label>الدين عند إضافة العائلة (₪)
          <input className="input" name="opening" type="number" inputMode="decimal" min="0" step=".01"
            max="10000000" required defaultValue={f.opening_due} disabled={locked}/>
        </label>
      </div>
      {locked && <small className="muted">أُغلق أول كشف. المدير فقط يقدر يعدّل قيم البداية.</small>}
      {entry && period && <>
        <strong>كشف {fmtDate(period.starts)}</strong>
        {external && (entry.fills?.length ?? 0) > 1 && (
          <small className="muted">هذه قراءتا التعبئة الأولى. لتعديل بقية التعبئات افتح جدول الأسبوع.</small>
        )}
        {external && <label>القراءة السابقة
          <input className="input" name="previous" type="number" inputMode="decimal" min="0" step=".001"
            max="10000000000" defaultValue={entry.previous_reading ?? ''} required={entry.current_reading !== null}/>
        </label>}
        {!services && <label>القراءة الحالية
          <input className="input" name="reading" type="number" inputMode="decimal" min="0" step=".001"
            max="10000000000" defaultValue={entry.current_reading ?? ''} required={entry.current_reading !== null}/>
        </label>}
        <label>ملاحظات<input className="input" name="note" defaultValue={entry.note} maxLength={300}/></label>
      </>}
      <label className="check">
        <input type="checkbox" name="active" defaultChecked={!!f.active}/>
        احتساب الرسوم في الكشوف القادمة
      </label>
      <div className="actions">
        <button className="btn gold" disabled={busy}>حفظ التعديل</button>
        <button className="btn ghost" disabled={busy} type="button" onClick={close}>إلغاء</button>
      </div>
    </form>
  );
}

type RemovalPreview = {
  version: string;
  sections: { department: Department; count: number; paid: string; remaining: string }[];
  blocked: string;
};
function RemoveFamily({ family, department, busy, run, close, admin }: DialogProps) {
  const [all, setAll] = useState(false);
  const [preview, setPreview] = useState<RemovalPreview | null>(null);
  const [problem, setProblem] = useState('');
  const url = base + '/' + department + '/families/' + family.id;
  const scope = '?scope=' + (all ? 'all' : 'section');
  useEffect(() => {
    let live = true;
    api<RemovalPreview>(url + '/removal' + scope)
      .then(data => { if (live) setPreview(data); })
      .catch(e => { if (live) setProblem(e.message); });
    return () => { live = false; };
  }, [url, scope]);
  const remove = async () => {
    if (!preview || preview.blocked || busy) return;
    const body = { confirm: true, version: preview.version, name: family.name, reference_code: family.reference_code };
    if (await run(() => api(url + scope, { method: 'DELETE', body }),
        all ? 'تم حذف العائلة من كل الأقسام' : 'تم حذف العائلة من ' + departmentLabels[department])) close();
  };
  return (
    <div className="removal">
      {family.shared && admin && (
        <label className="check">
          <input type="checkbox" checked={all} disabled={busy} onChange={e => {
            setPreview(null); setProblem(''); setAll(e.target.checked);
          }}/>
          حذف من الخدمات والمياه الداخلية معًا
        </label>
      )}
      {family.shared && !all && <p>سيبقى اشتراك العائلة في القسم الآخر.</p>}
      {problem ? <p className="alert err" role="alert">{problem}</p> : !preview ? <p>جارٍ التحقق من الحساب…</p> : (
        <>
          {preview.sections.map(s => (
            <section key={s.department}>
              <strong>{departmentLabels[s.department]}</strong>
              <div className="st"><span>عدد الكشوف</span><bdi>{s.count}</bdi></div>
              <div className="st"><span>المدفوع</span><bdi>{money(Number(s.paid))}</bdi></div>
              <div className="st"><span>المتبقي</span><bdi>{money(Number(s.remaining))}</bdi></div>
            </section>
          ))}
          {preview.blocked ? <p className="alert err" role="alert">{preview.blocked}</p> :
            <p className="exp">سيُحذف الاشتراك وبياناته ودفعاته من الأقسام الموضّحة أعلاه. لا يمكن التراجع عن الحذف.</p>}
        </>
      )}
      <div className="actions">
        <button type="button" className="btn ghost" onClick={close} disabled={busy}>إلغاء</button>
        <button type="button" className="btn confirm-remove" disabled={busy || !preview || !!preview.blocked}
          onClick={remove}>نعم، احذف العائلة</button>
      </div>
    </div>
  );
}
