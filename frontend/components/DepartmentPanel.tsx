'use client';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import { today, money, fmtDate } from '@/lib/format';
import { departmentLabels } from '@/lib/building';
import { useAuth } from '@/components/auth';
import type { Department } from '@/lib/types';
import {
  base,
  endDate,
  shiftDate,
  statuses,
  sum,
  path,
  type Period,
  type Charge,
  type Family,
  type Person,
  type Funds,
  type Run,
} from '@/lib/operations';
import { CashTotals, Handover, Totals } from './BuildingSummary';
import BuildingFamilies from './BuildingFamilies';
import BuildingExcel from './BuildingExcel';
import { ArrowRight, NotebookTabs, Users, Wallet, Sheet } from 'lucide-react';

const tabs = [
  ['الكشف والتحصيل', NotebookTabs],
  ['العائلات', Users],
  ['التسليمات', Wallet],
  ['ملفات Excel', Sheet],
] as const;
type Bundle = {
  families: Family[];
  directory: Person[];
  periods: Period[];
  funds: Funds;
  detail?: { period: Period; rows: Charge[] };
};
type Post = (url: string, body: Record<string, unknown>, message: string) => Promise<boolean>;

export default function DepartmentPanel({ department: d }: { department: Department }) {
  const { user } = useAuth(),
    services = d === 'services',
    admin = user?.role === 'admin',
    manager = admin || user?.role === 'finance';
  const [tab, setTab] = useState(0),
    [data, setData] = useState<Bundle | null>(null),
    [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(''),
    [error, setError] = useState('');
  const pending = useRef(false),
    keys = useRef(new Map<string, string>()),
    selection = useRef<number | undefined>(undefined),
    seq = useRef(0);
  const url = base + '/' + d;
  const load = useCallback(async () => {
    const version = ++seq.current;
    const [family, { periods }, funds] = await Promise.all([
      api<{ families: Family[]; directory: Person[] }>(url + '/families'),
      api<{ periods: Period[] }>(url + '/periods'),
      api<Funds>(url + '/transfers'),
    ]);
    const id = periods.some((p) => p.id === selection.current) ? selection.current : periods[0]?.id;
    const detail = id ? await api<NonNullable<Bundle['detail']>>(base + '/period/' + id) : undefined;
    if (version === seq.current) {
      selection.current = id;
      setData({ ...family, periods, funds, detail });
    }
  }, [url]);
  useEffect(() => {
    void load().catch((e) => setError(e.message));
    return () => {
      seq.current++;
    };
  }, [load]);
  const run: Run = async (fn, message = 'تم الحفظ بنجاح') => {
    if (pending.current) return false;
    pending.current = true;
    setBusy(true);
    setMsg('');
    setError('');
    let saved = false;
    try {
      await fn();
      saved = true;
      await load();
      setMsg(message);
      return true;
    } catch (e) {
      setError((saved ? 'تعذّر تحديث العرض، حدّث البيانات قبل تكرار العملية. ' : '') + (e as Error).message);
      return saved;
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };
  const post: Post = async (endpoint, body, message) => {
    const key = JSON.stringify([endpoint, body]);
    if (!keys.current.has(key)) keys.current.set(key, crypto.randomUUID());
    const result = await run(
      () => api(endpoint, { body: { ...body, request_id: keys.current.get(key) } }),
      message
    );
    if (result) keys.current.delete(key);
    return result;
  };
  const detail = data?.detail,
    period = detail?.period,
    last = data?.periods[0];
  return (
    <div className="building">
      <div className="head top">
        <div>
          {manager && (
            <Link className="back-link" href="/admin/building">
              <ArrowRight size={15} /> جميع الأقسام
            </Link>
          )}
          <h2>{departmentLabels[d]}</h2>
        </div>
        <button className="btn ghost" disabled={busy} onClick={() => void run(async () => {}, 'تم التحديث')}>
          تحديث
        </button>
      </div>
      <div className="building-tabs">
        {tabs.map(([label, Icon], i) => (
          <button
            key={label}
            aria-pressed={tab === i}
            disabled={busy}
            onClick={() => {
              setTab(i);
              setMsg('');
              setError('');
            }}
          >
            <Icon size={18} aria-hidden />
            {label}
          </button>
        ))}
      </div>
      <div className="building-notice">
        {error && (
          <div role="alert" className="alert err">
            {error}
          </div>
        )}
        {msg && (
          <div className="alert ok" role="status">
            {msg}
          </div>
        )}
      </div>
      {!data && !error && <p role="status">جارٍ التحميل…</p>}
      {data && (
        <>
          {(tab === 0 || tab === 3) && data.periods.length > 0 && (
            <div className="period-picker">
              <label>
                الفترة
                <select
                  className="input"
                  aria-label="الفترة"
                  disabled={busy}
                  value={period?.id || ''}
                  onChange={(e) => {
                    selection.current = Number(e.target.value);
                    void run(async () => {}, '');
                  }}
                >
                  {data.periods.map((p) => (
                    <option key={p.id} value={p.id}>
                      {fmtDate(p.starts)} — {fmtDate(p.ends)} · {p.status === 'open' ? 'مفتوحة' : 'مغلقة'}
                    </option>
                  ))}
                </select>
              </label>
              {period && (
                <a className="btn ghost" href={url + '/excel/period?period=' + period.id} download>
                  تنزيل كشف الفترة
                </a>
              )}
            </div>
          )}
          {tab === 0 && (
            <>
              {last?.status !== 'open' && (
                <NewPeriod
                  key={'new-'+(last?.id || 0)}
                  services={services}
                  last={last}
                  busy={busy}
                  submit={(body) =>
                    run(async () => {
                      const p = await api<{ id: number }>(url + '/periods', { body });
                      selection.current = p.id;
                    }, 'تم إنشاء الفترة')
                  }
                />
              )}
              {detail && (
                <PeriodPanel
                  key={'detail-'+detail.period.id}
                  {...detail}
                  services={services}
                  manager={manager}
                  admin={admin}
                  last={last?.id === detail.period.id}
                  busy={busy}
                  run={run}
                  post={post}
                />
              )}
              {!detail && (
                <p className="card empty">أضف العائلات يدويًا أو من ملف Excel، ثم أنشئ أول فترة لبدء التحصيل.</p>
              )}
            </>
          )}
          {tab === 1 && (
            <BuildingFamilies
              department={d}
              families={data.families}
              directory={data.directory}
              admin={admin}
              manager={manager}
              busy={busy}
              run={run}
            />
          )}
          {tab === 2 && (
            <>
              <CashTotals funds={data.funds} />
              <section className="card">
                <h3>تسليم الأموال</h3>
                <p className="muted">يُحجز المبلغ عند الإرسال ويُضاف للصندوق بعد تأكيد الاستلام.</p>
                <form
                  className="period-picker"
                  onSubmit={async (e) => {
                    e.preventDefault();
                    const form = e.currentTarget;
                    const amount = Number(new FormData(form).get('amount'));
                    if (await post(url + '/transfers', { amount }, 'تم إرسال طلب التسليم')) form.reset();
                  }}
                >
                  <label>
                    مبلغ التسليم
                    <input
                      className="input"
                      name="amount"
                      type="number"
                      min=".01"
                      max={Math.min(1e7, data.funds.available)}
                      step=".01"
                      required
                    />
                  </label>
                  <button className="btn gold" disabled={busy || data.funds.available <= 0}>
                    إرسال طلب تسليم
                  </button>
                </form>
              </section>
              <section className="card">
                <h3>سجل التسليمات</h3>
                {!data.funds.transfers.length && <p className="muted">لا توجد تسليمات بعد.</p>}
                {data.funds.transfers.map((t) => (
                  <Handover key={t.id} t={t} manager={manager} busy={busy} run={run} />
                ))}
              </section>
            </>
          )}
          {tab === 3 && (
            <BuildingExcel
              key={period?.id || 0}
              department={d}
              period={period}
              manager={manager}
              busy={busy}
              run={run}
            />
          )}
        </>
      )}
    </div>
  );
}

function NewPeriod({
  services,
  last,
  busy,
  submit,
}: {
  services: boolean;
  last?: Period;
  busy: boolean;
  submit: (body: object) => Promise<boolean>;
}) {
  const date = last ? (services ? shiftDate(last.ends, 1) : last.ends) : today();
  const [start, setStart] = useState(services ? date.slice(0, 7) + '-01' : date);
  const [rate, setRate] = useState(last?.rate ?? (services ? '50' : ''));
  const end = start ? endDate(start, services) : '';
  return (
    <section className="card">
      <h3>إنشاء {services ? 'شهر' : 'أسبوع'} جديد</h3>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit({ starts: start, ends: end, rate: Number(rate) });
        }}
      >
        <div className="fgrid">
          <label>
            بداية الفترة
            <input
              className="input"
              type={services ? 'month' : 'date'}
              value={services ? start.slice(0, 7) : start}
              required
              onChange={(e) => setStart(e.target.value + (services && e.target.value ? '-01' : ''))}
            />
          </label>
          <label>
            {services ? 'الاشتراك الشهري' : 'سعر وحدة المياه'} (₪)
            <input
              className="input"
              type="number"
              min=".01"
              max="10000000"
              step=".01"
              required
              value={rate}
              onChange={(e) => setRate(e.target.value)}
            />
          </label>
        </div>
        <div className="head">
          <span className="muted">{end && <>حتى {fmtDate(end)} · السعر خاص بهذه الفترة</>}</span>
          <button className="btn gold" disabled={busy || !start}>
            إنشاء الفترة
          </button>
        </div>
      </form>
    </section>
  );
}
type PanelProps = {
  period: Period;
  rows: Charge[];
  services: boolean;
  manager: boolean;
  admin: boolean;
  last: boolean;
  busy: boolean;
  run: Run;
  post: Post;
};
function PeriodPanel({ period: p, rows, services, manager, admin, last, busy, run, post }: PanelProps) {
  const [search, setSearch] = useState(''),
    [filter, setFilter] = useState(''),
    [correct, setCorrect] = useState(false);
  const open = p.status === 'open';
  const visible = rows.filter(
    (r) =>
      (r.family_name + ' ' + r.reference_code).includes(search.trim()) &&
      (!filter || (filter === 'missing' ? r.current_reading === null : r.payment_status === filter))
  );
  return (
    <>
      <section className="card">
        <div className="head">
          <h3>
            كشف {services ? 'الشهر' : 'الأسبوع'} · {fmtDate(p.starts)}
          </h3>
          <span className="tag">
            {open ? 'مفتوحة' : 'مغلقة'} · {money(Number(p.rate))}
          </span>
        </div>
        <Totals
          items={[
            ['المستحق السابق', sum(rows, 'previous_due')],
            ['المستحق الحالي', sum(rows, 'amount')],
            ['التسويات', sum(rows, 'adjustment')],
            ['المدفوع', sum(rows, 'paid')],
            ['المتبقي', sum(rows, 'remaining')],
          ]}
        />
        <div className="fgrid">
          <label>
            بحث عن عائلة
            <input className="input" type="search" value={search} onChange={(e) => setSearch(e.target.value)} />
          </label>
          <label>
            حالة السداد
            <select className="input" value={filter} onChange={(e) => setFilter(e.target.value)}>
              <option value="">كل العائلات ({rows.length})</option>
              {Object.entries(statuses).map(([k, label]) => (
                <option key={k} value={k}>
                  {label}
                </option>
              ))}
              {!services && <option value="missing">بانتظار القراءة</option>}
            </select>
          </label>
        </div>
        {!open && admin && (
          <label className="check">
            <input type="checkbox" checked={correct} onChange={(e) => setCorrect(e.target.checked)} />
            تصحيح إداري للفترة المغلقة مع إعادة حساب الترحيل
          </label>
        )}
      </section>
      <div className="building-grid">
        {visible.map((r) => (
          <ChargeCard
            key={[r.id, r.current_reading, r.note, r.paid, r.adjustment, r.previous_due, p.status].join(':')}
            row={r}
            services={services}
            manager={manager}
            busy={busy}
            editable={open || (admin && correct)}
            run={run}
            post={post}
          />
        ))}
      </div>
      {!visible.length && (
        <p className="card empty">{rows.length ? 'لا توجد نتائج مطابقة.' : 'لا توجد اشتراكات لهذه الفترة.'}</p>
      )}
      {(open || (admin && last)) && (
        <div className="actions">
          <button
            className="btn ghost"
            disabled={busy}
            onClick={async () => {
              if (confirm(open ? 'تأكيد إغلاق الفترة؟' : 'إعادة فتح الفترة؟')) {
                if (
                  await run(() =>
                    api(base + '/period/' + p.id + '/status', { body: { status: open ? 'closed' : 'open' } })
                  )
                )
                  setCorrect(false);
              }
            }}
          >
            {open ? 'حفظ وإغلاق الفترة' : 'إعادة فتح الفترة'}
          </button>
        </div>
      )}
    </>
  );
}

function ChargeCard({
  row: r,
  services,
  manager,
  busy,
  editable,
  run,
  post,
}: {
  row: Charge;
  services: boolean;
  manager: boolean;
  busy: boolean;
  editable: boolean;
  run: Run;
  post: Post;
}) {
  const [current, setCurrent] = useState(r.current_reading ?? ''),
    [note, setNote] = useState(r.note),
    [payment, setPayment] = useState('');
  const remaining = Number(r.remaining),
    waiting = !services && r.current_reading === null;
  const changed = !services && current !== '' && Number(current) !== Number(r.current_reading);
  const pay = (amount: number) => post(path(r) + '/payment', { amount }, 'تم تسجيل الدفعة');
  return (
    <article className="card charge-card">
      <div className="head">
        <h3>
          {r.family_name} {r.reference_code && <small className="muted">· {r.reference_code}</small>}
        </h3>
        <span className={'status ' + (waiting ? 'pending' : r.payment_status)}>
          {waiting ? 'بانتظار القراءة' : statuses[r.payment_status]}
        </span>
      </div>
      {!services && (
        <div className="meter">
          <span>
            السابقة <b>{r.previous_reading}</b>
          </span>
          <span>
            الحالية <b>{r.current_reading ?? '—'}</b>
          </span>
          <span>
            الاستهلاك <b>{r.consumption ?? '—'}</b>
          </span>
        </div>
      )}
      <div className="st">
        <span>السابق</span>
        <bdi>{money(Number(r.previous_due))}</bdi>
      </div>
      <div className="st">
        <span>الحالي</span>
        <bdi>{money(Number(r.amount))}</bdi>
      </div>
      {Number(r.adjustment) !== 0 && (
        <div className="st">
          <span>التسويات</span>
          <bdi>{money(Number(r.adjustment))}</bdi>
        </div>
      )}
      <div className="st">
        <span>المدفوع</span>
        <bdi className="inc">{money(Number(r.paid))}</bdi>
      </div>
      <div className="st">
        <strong>إجمالي المتبقي</strong>
        <bdi className={remaining ? 'exp' : 'inc'}>{money(remaining)}</bdi>
      </div>
      {editable ? (
        <>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void run(() =>
                api(path(r), {
                  method: 'PATCH',
                  body: { current_reading: services ? null : Number(current), note },
                })
              );
            }}
          >
            {!services && (
              <label>
                القراءة الحالية
                <input
                  className="input"
                  type="number"
                  min={Number(r.previous_reading)}
                  max="10000000000"
                  step=".001"
                  required
                  value={current}
                  onChange={(e) => setCurrent(e.target.value)}
                />
              </label>
            )}
            <label>
              ملاحظات
              <input className="input" maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} />
            </label>
            <button className="btn sm ghost" disabled={busy}>
              حفظ السجل
            </button>
          </form>
          {remaining > 0 && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void pay(Number(payment));
              }}
            >
              <label>
                دفعة
                <input
                  className="input"
                  type="number"
                  min=".01"
                  max={Math.min(1e7, remaining)}
                  step=".01"
                  required
                  value={payment}
                  onChange={(e) => setPayment(e.target.value)}
                />
              </label>
              <div className="actions">
                <button className="btn sm gold" disabled={busy || changed}>
                  تسجيل دفعة
                </button>
                <button
                  type="button"
                  className="btn sm ghost"
                  disabled={busy || changed || remaining > 1e7}
                  onClick={() => {
                    if (confirm('تأكيد استلام ' + money(remaining) + ' من ' + r.family_name + '؟'))
                      void pay(remaining);
                  }}
                >
                  دفع كامل المستحق
                </button>
              </div>
              {changed ? (
                <small>احفظ القراءة قبل تسجيل الدفعة.</small>
              ) : (
                waiting && <small>المبلغ المتاح للسداد يشمل المستحق السابق فقط حتى حفظ القراءة.</small>
              )}
            </form>
          )}
          {manager && (
            <details>
              <summary>تسوية أو دعم</summary>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const data = new FormData(e.currentTarget);
                  void post(
                    path(r) + '/adjustment',
                    { amount: Number(data.get('value')) * Number(data.get('sign')), reason: data.get('reason') },
                    'تم تسجيل تسوية غير نقدية'
                  );
                }}
              >
                <label>
                  نوع التسوية
                  <select className="input" name="sign">
                    <option value="-1">تخفيض أو دعم</option>
                    <option value="1">زيادة المستحق</option>
                  </select>
                </label>
                <label>
                  مبلغ التسوية
                  <input
                    className="input"
                    name="value"
                    type="number"
                    required
                    step=".01"
                    min=".01"
                    max="10000000"
                  />
                </label>
                <label>
                  سبب التسوية
                  <input className="input" name="reason" required minLength={3} maxLength={200} />
                </label>
                <button className="btn sm ghost" disabled={busy}>
                  تسجيل تسوية
                </button>
              </form>
            </details>
          )}
        </>
      ) : (
        r.note && <p>{r.note}</p>
      )}
    </article>
  );
}
