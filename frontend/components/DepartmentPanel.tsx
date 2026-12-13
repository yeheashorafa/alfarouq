'use client';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import { today, fmtDate, monthName } from '@/lib/format';
import { departmentLabels } from '@/lib/building';
import { useAuth } from '@/components/auth';
import type { Department } from '@/lib/types';
import {
  base,
  endDate,
  shiftDate,
  type Period,
  type Charge,
  type Family,
  type Person,
  type Funds,
  type Run,
} from '@/lib/operations';
import { CashTotals, Handover } from './BuildingSummary';
import BuildingFamilies, { AddFamily, FamilyDialog, type FamilyAction } from './BuildingFamilies';
import { ReportExports } from './ReportExports';
import { PeriodPanel, PriceFields, SheetHeader, SheetStats } from './CollectionTable';
import { ArrowRight, Plus, RotateCw, Droplets, Building2, ChevronDown } from 'lucide-react';

type Bundle = {
  families: Family[];
  directory: Person[];
  periods: Period[];
  funds: Funds;
  detail?: { period: Period; rows: Charge[] };
};
export type Post = (url: string, body: Record<string, unknown>, message: string) => Promise<boolean>;

export default function DepartmentPanel({ department: d }: { department: Department }) {
  const { user } = useAuth(),
    services = d === 'services',
    admin = user?.role === 'admin',
    manager = admin || user?.role === 'finance';
  const [panel, setPanel] = useState<'sheet' | 'families' | 'cash'>('sheet'),
    [adding, setAdding] = useState(false),
    [data, setData] = useState<Bundle | null>(null),
    [busy, setBusy] = useState(false);
  const [task, setTask] = useState<FamilyAction | null>(null);
  const [msg, setMsg] = useState(''),
    [error, setError] = useState('');
  const [hasDraft, setDraft] = useState(false);
  const mayLeave = () => !hasDraft || confirm('هناك تغييرات غير محفوظة. هل تريد تركها؟');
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
  const monthOrWeek = services ? 'الشهر' : 'الأسبوع';
  const go = (next: typeof panel) => {
    if (busy || !mayLeave()) return;
    setPanel(next);
    setMsg('');
    setError('');
  };
  function familyActions(id: number) {
    const family = data?.families.find(f => f.id === id);
    if (!family) return null;
    const start = (mode: FamilyAction['mode']) => {
      setMsg('');
      setError('');
      setTask({ mode, family });
    };
    return (
      <div className="actions family-actions">
        <button type="button" className="btn sm ghost" disabled={busy || hasDraft}
          onClick={() => start('edit')}>تعديل البيانات</button>
        <button type="button" className="btn sm ghost remove-family" disabled={busy || hasDraft}
          onClick={() => start('remove')}>حذف العائلة</button>
      </div>
    );
  }
  const add = (
    <button
      type="button"
      className="btn gold sm add-trigger"
      disabled={busy || hasDraft}
      onClick={() => {
        setError('');
        setMsg('');
        setAdding(true);
      }}
    >
      <Plus size={17} aria-hidden />
      إضافة عائلة
    </button>
  );
  const picker = period && data && (
    <label className="sheet-date">
      {monthOrWeek}
      <select
        className="input"
        aria-label="الفترة"
        disabled={busy}
        value={period.id}
        onChange={(e) => {
          if (!mayLeave()) return;
          selection.current = Number(e.target.value);
          void run(async () => {}, '');
        }}
      >
        {data.periods.map((p) => (
          <option key={p.id} value={p.id}>
            {services
              ? monthName(p.starts) + ' ' + p.starts.slice(0, 4)
              : fmtDate(p.starts) + ' – ' + fmtDate(p.ends)}
            {p.status === 'closed' ? ' · مغلق' : ''}
          </option>
        ))}
      </select>
    </label>
  );
  return (
    <div className="building sheet-page">
      {manager && (
        <Link className="back-link" href="/admin/building">
          <ArrowRight size={15} /> جميع الأقسام
        </Link>
      )}
      <div className="head top sheet-head">
        <h2>
          {services ? <Building2 aria-hidden /> : <Droplets aria-hidden />}
          {panel === 'sheet' ? departmentLabels[d] : panel === 'families' ? 'إدارة العائلات' : 'تسليم الأموال'}
        </h2>
        {panel === 'sheet' ? (
          <div className="sheet-nav">
            <button
              className="btn ghost sm"
              aria-label="تحديث"
              title="تحديث"
              disabled={busy || hasDraft}
              onClick={() => void run(async () => {}, 'تم التحديث')}
            >
              <RotateCw size={16} aria-hidden />
            </button>
            <details className="sheet-menu">
              <summary>
                المزيد <ChevronDown size={15} aria-hidden />
              </summary>
              <div>
                <button disabled={busy} onClick={() => go('families')}>
                  إدارة العائلات
                </button>
                <button disabled={busy} onClick={() => go('cash')}>
                  تسليم الأموال
                </button>
              </div>
            </details>
          </div>
        ) : (
          <button className="btn ghost sm" disabled={busy} onClick={() => go('sheet')}>
            العودة للجدول
          </button>
        )}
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
          {task && (
            <FamilyDialog {...task} department={d} admin={admin} manager={manager} run={run}
              busy={busy} error={error} close={() => setTask(null)}
              row={detail?.rows.find(r => r.family_id === task.family.id)}
              period={period}
            />
          )}
          {adding && (
            <AddFamily
              department={d}
              directory={data.directory}
              run={run}
              busy={busy}
              error={error}
              close={() => setAdding(false)}
            />
          )}
          {panel === 'sheet' && (
            <>
              {last?.status !== 'open' && (!period || period.id === last?.id) && (
                <NewPeriod
                  key={'new-' + (last?.id || 0)}
                  services={services}
                  last={last}
                  busy={busy || hasDraft}
                  families={data.families}
                  familyActions={familyActions}
                  add={add}
                  submit={(body) =>
                    run(
                      async () => {
                        const p = await api<{ id: number }>(url + '/periods', { body });
                        selection.current = p.id;
                      },
                      services ? 'تم فتح الشهر' : 'تم فتح الأسبوع'
                    )
                  }
                />
              )}
              {detail && (
                <PeriodPanel
                  key={'detail-' + detail.period.id}
                  {...detail}
                  services={services}
                  manager={manager}
                  admin={admin}
                  last={last?.id === detail.period.id}
                  busy={busy}
                  run={run}
                  post={post}
                  error={error}
                  familyActions={familyActions}
                  onDraft={setDraft}
                  picker={picker}
                  add={period?.status === 'open' ? add : null}
                  exports={
                    <ReportExports
                      disabled={busy || hasDraft}
                      name={d + '-' + detail.period.starts}
                      url={base + '/reports/collection?' + d + '=' + detail.period.id}
                    />
                  }
                />
              )}
            </>
          )}
          {panel === 'families' && (
            <>
              <div>{add}</div>
              <BuildingFamilies
                familyActions={familyActions}
                department={d}
                families={data.families}
                admin={admin}
                manager={manager}
                busy={busy}
                run={run}
              />
            </>
          )}
          {panel === 'cash' && (
            <>
              <CashTotals funds={data.funds} />
              <section className="card">
                <h3>تسليم الأموال</h3>
                <p className="muted">يُضاف المبلغ للصندوق بعد تأكيد استلامه.</p>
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
          {panel === 'families' && (
            <div className="actions">
              <a className="btn ghost sm" href={url + '/excel/families'} download>
                تصدير الاشتراكات Excel
              </a>
              <a className="btn ghost sm" href={url + '/excel/balances'} download>
                تصدير الأرصدة Excel
              </a>
            </div>
          )}
          {panel === 'cash' && (
            <div>
              <a className="btn ghost sm" href={url + '/excel/transfers'} download>
                تصدير التسليمات Excel
              </a>
            </div>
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
  families,
  familyActions,
  add,
  submit,
}: {
  services: boolean;
  last?: Period;
  busy: boolean;
  families: Family[];
  familyActions: (id: number) => React.ReactNode;
  add: React.ReactNode;
  submit: (body: object) => Promise<boolean>;
}) {
  const date = last ? (services ? shiftDate(last.ends, 1) : last.ends) : today();
  const [start, setStart] = useState(services ? date.slice(0, 7) + '-01' : date);
  const [rate, setRate] = useState(last?.rate ?? (services ? '50' : ''));
  const [unit, setUnit] = useState<Period['unit']>(last?.unit ?? (services ? 'month' : 'm3'));
  const end = start ? endDate(start, services) : '';
  const included = families.filter((f) => f.active || Number(f.remaining) > 0);
  return (
    <>
      {!last && <SheetStats count={included.length} />}
      <section className="card collection-register">
        <form
          className="sheet-bar"
          onSubmit={(e) => {
            e.preventDefault();
            if (!busy && start) void submit({ starts: start, ends: end, rate: Number(rate), unit });
          }}
        >
          <label className="sheet-date">
            {services ? 'الشهر' : 'بداية الأسبوع'}
            <input
              className="input"
              lang="en-GB"
              type={services ? 'month' : 'date'}
              value={services ? start.slice(0, 7) : start}
              required
              disabled={busy}
              onChange={(e) => setStart(e.target.value + (services && e.target.value ? '-01' : ''))}
            />
          </label>
          <PriceFields disabled={busy} {...{ unit, setUnit, rate, setRate }} />
          <button className="btn gold sm" disabled={busy || !start}>
            {services ? 'ابدأ الشهر' : 'ابدأ الأسبوع'}
          </button>
          {!last && add}
        </form>
        {!last && (
          <>
            <table
              className={'collection-table ' + (services ? 'monthly' : 'weekly')}
              aria-label={services ? 'كشف الشهر' : 'كشف الأسبوع'}
            >
              <SheetHeader unit={unit} />
              <tbody>
                {included.map((f) => (
                  <tr key={f.id} className="entry-main">
                    <th className="family-name" scope="row">
                      <details className="family-tools">
                        <summary>{f.name} <small>{f.reference_code}</small></summary>
                        {familyActions(f.id)}
                      </details>
                    </th>
                    {!services && (
                      <>
                        <td className="prior-reading">{f.initial_reading}</td>
                        <td className="new-reading">—</td>
                        <td className="used-units">—</td>
                        <td className="row-rate" data-unit={unit === 'kg' ? 'الكيلو' : 'الكوب'}>
                          {rate || '—'}
                        </td>
                      </>
                    )}
                    <td className="row-amount">{services && f.active ? rate || '—' : '—'}</td>
                    <td className="row-payment">—</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="sheet-start">
              {included.length
                ? services
                  ? 'اضغط «ابدأ الشهر» لتسجيل الدفعات.'
                  : 'حدّد السعر واضغط «ابدأ الأسبوع» لتسجيل القراءات.'
                : 'أضف أول عائلة ليظهر اسمها هنا.'}
            </p>
          </>
        )}
      </section>
    </>
  );
}
