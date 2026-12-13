'use client';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import { today, fmtDate } from '@/lib/format';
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
import BuildingFamilies from './BuildingFamilies';
import { ReportExports } from './ReportExports';
import { PeriodPanel, PriceFields } from './CollectionTable';
import { ArrowRight, NotebookTabs, Users, Wallet } from 'lucide-react';

const tabs = [
  ['الكشف والتحصيل', NotebookTabs],
  ['العائلات', Users],
  ['التسليمات', Wallet],
] as const;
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
  const [tab, setTab] = useState(0),
    [data, setData] = useState<Bundle | null>(null),
    [busy, setBusy] = useState(false);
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
        <button className="btn ghost" disabled={busy || hasDraft} onClick={() => void run(async () => {}, 'تم التحديث')}>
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
              if (i !== tab && !mayLeave()) return;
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
          {tab === 0 && data.periods.length > 0 && (
            <div className="period-picker">
              <label>
                الفترة
                <select
                  className="input"
                  aria-label="الفترة"
                  disabled={busy}
                  value={period?.id || ''}
                  onChange={(e) => {
                    if (!mayLeave()) return;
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
                <ReportExports
                  disabled={busy || hasDraft}
                  name={d + '-' + period.starts}
                  url={base + '/reports/collection?' + d + '=' + period.id}
                />
              )}
            </div>
          )}
          {tab === 0 && (
            <>
              {last?.status !== 'open' && (
                <NewPeriod
                  key={'new-' + (last?.id || 0)}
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
                  onDraft={setDraft}
                />
              )}
              {!detail && (
                <p className="card empty">ابدأ بإضافة الأسماء من «العائلات» ثم أنشئ أول فترة لبدء التحصيل.</p>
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
          {tab === 1 && (
            <div className="actions">
              <a className="btn ghost sm" href={url + '/excel/families'} download>
                تصدير الاشتراكات Excel
              </a>
              <a className="btn ghost sm" href={url + '/excel/balances'} download>
                تصدير الأرصدة Excel
              </a>
            </div>
          )}
          {tab === 2 && (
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
  const [unit, setUnit] = useState<Period['unit']>(last?.unit ?? (services ? 'month' : 'm3'));
  const end = start ? endDate(start, services) : '';
  return (
    <section className="card">
      <h3>إنشاء {services ? 'شهر' : 'أسبوع'} جديد</h3>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit({ starts: start, ends: end, rate: Number(rate), unit });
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
          <PriceFields unit={unit} setUnit={setUnit} rate={rate} setRate={setRate} />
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
