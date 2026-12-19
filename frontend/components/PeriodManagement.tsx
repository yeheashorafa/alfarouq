'use client';

import { useEffect, useRef, useState } from 'react';
import { Trash2 } from 'lucide-react';
import { api } from '@/lib/api';
import { departmentLabels } from '@/lib/building';
import { fmtDate, money, monthName } from '@/lib/format';
import { base, type Period, type Run } from '@/lib/operations';
import type { Department } from '@/lib/types';
import { ReportExports } from './ReportExports';

type Controls = { department: Department; run: Run; busy: boolean; error: string };
type Props = Controls & {
  selected?: number;
  periods: Period[];
  emptyPeriods: Period[];
  admin: boolean;
  trial: boolean;
  paymentProtection: boolean;
  familyCount: number;
};
type Target = number | 'all';
type Preview = {
  version: string; blocked: string; trial: boolean;
  count: number; starts: string | null; ends: string | null;
  rows: number; readings: number; payments: number; reversals: number;
  adjustments: number; paid: string; families: number; kept: number; shared: number;
};

export default function PeriodManagement(props: Props) {
  const { department: d, periods, emptyPeriods, run, busy, error, trial, admin, familyCount } = props;
  const [id, choose] = useState(props.selected);
  const [target, setTarget] = useState<Target | null>(null);
  const monthly = d === 'services';
  const noun = monthly ? 'الشهر' : 'الأسبوع';
  const plural = monthly ? 'الأشهر' : 'الأسابيع';
  const list = [...periods, ...emptyPeriods];
  const current = list.find(p => p.id === id) ?? list[0];
  const cleanup = trial && !props.paymentProtection;
  const canDeleteAll = cleanup
    ? list.length > 0 || familyCount > 0
    : list.length > 0 && list.every(p => p.has_rows === 0);
  const option = (p: Period) => (
    <option key={p.id} value={p.id}>
      {monthly ? monthName(p.starts) + ' ' + p.starts.slice(0, 4) : fmtDate(p.starts) + ' – ' + fmtDate(p.ends)}
      {p.status === 'closed' ? ' · مغلق' : ' · مفتوح'}
      {p.has_rows === 0 && ' · فارغ'}
    </option>
  );
  function startWork() {
    if (!confirm('بدء العمل الفعلي في ' + departmentLabels[d] + '؟\n' +
      'ستبقى البيانات الموجودة، ولن تتمكن من حذف أي كشف فيه عائلات بعد الآن. لا يمكن الرجوع إلى التجربة.')) return;
    void run(() => api(base + '/' + d + '/finish-trial', { body: { confirm: true, department: d } }),
      'بدأ العمل الفعلي في ' + departmentLabels[d]);
  }
  return (
    <section className="card period-admin">
      <h3>{departmentLabels[d]}</h3>
      {current ? (
        <>
          <label>اختر {noun}
            <select className="input" value={current.id} disabled={busy} onChange={e => choose(Number(e.target.value))}>
              {periods.map(option)}
              {!!emptyPeriods.length && <optgroup label="كشوف فارغة">{emptyPeriods.map(option)}</optgroup>}
            </select>
          </label>
          <ReportExports key={current.id} disabled={busy} name={d + '-' + current.starts}
            url={base + '/reports/collection?' + d + '=' + current.id} />
        </>
      ) : <p className="muted">لا توجد كشوف في هذا القسم.</p>}
      {admin && (
        <div className="admin-actions">
          <div className="actions">
            {current && (cleanup || current.has_rows === 0) && (
              <button className="btn remove-family" disabled={busy} onClick={() => setTarget(current.id)}>
                <Trash2 size={16} aria-hidden /> حذف {noun}
              </button>
            )}
            {canDeleteAll && (
              <button className="btn remove-family" disabled={busy} onClick={() => setTarget('all')}>
                <Trash2 size={16} aria-hidden /> {list.length ? 'حذف كل ' + plural : 'حذف عائلات التجربة'}
              </button>
            )}
          </div>
          <div className="mode-info">
            <strong>{props.paymentProtection ? 'حماية دفعات الخدمات' : trial ? 'القسم في مرحلة التجربة' : 'العمل الفعلي'}</strong>
            {trial ? (
              <>
                {props.paymentProtection
                  ? <p>يوجد سجل دفعات في الخدمات. يمكنك حذف الأشهر الفارغة فقط. بدء العمل الفعلي يحفظ البيانات الموجودة ويُنهي وضع التجربة نهائيًا.</p>
                  : <p>بعد تنظيف التجارب، اضغط على «بدء العمل الفعلي» لحماية كشوف هذا القسم من الحذف نهائيًا.</p>}
                <button className="btn gold" disabled={busy} onClick={startWork}>بدء العمل الفعلي</button>
              </>
            ) : <p>يمكن حذف الكشوف الفارغة فقط. تبقى العائلات مسجّلة في القسم.</p>}
          </div>
          {target !== null && (
            <DeleteDialog department={d} run={run} busy={busy} error={error} target={target}
              label={target === 'all' ? (list.length ? 'كل ' + plural : 'عائلات التجربة') : noun}
              close={() => setTarget(null)} />
          )}
        </div>
      )}
    </section>
  );
}

function DeleteDialog({ department: d, run, busy, error, target, label, close }:
  Controls & { target: Target; label: string; close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [data, setData] = useState<Preview | null>(null);
  const [failure, setFailure] = useState('');
  const [checked, setChecked] = useState(false);
  const [failed, setFailed] = useState(false);
  const path = base + '/' + d + '/period-removal/' + target;
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    let active = true;
    void api<Preview>(path).then(s => { if (active) setData(s); })
      .catch(e => { if (active) setFailure(e.message); });
    return () => { active = false; dialog.close(); };
  }, [path]);
  async function remove() {
    if (!data || data.blocked || busy || !checked || failed) return;
    const ok = await run(() => api(path, { method: 'DELETE', body: { confirm: true, version: data.version } }),
      'تم حذف ' + label + ' من ' + departmentLabels[d]);
    if (ok) close();
    else setFailed(true);
  }
  const problem = failure || data?.blocked || (failed && error);
  return (
    <dialog className="pay-dialog period-confirm" ref={ref} aria-labelledby="period-confirm-title"
      onCancel={event => { event.preventDefault(); if (!busy) close(); }}>
      <h3 id="period-confirm-title">حذف {label} من {departmentLabels[d]}؟</h3>
      {!data && !failure && <p role="status">جارٍ مراجعة البيانات…</p>}
      {data && (
        <>
          {data.starts && data.ends && <p>من <bdi>{fmtDate(data.starts)}</bdi> إلى <bdi>{fmtDate(data.ends)}</bdi></p>}
          <dl className="period-totals">
            <div><dt>الكشوف</dt><dd>{data.count}</dd></div>
            <div><dt>صفوف العائلات</dt><dd>{data.rows}</dd></div>
            {d !== 'services' && <div><dt>القراءات</dt><dd>{data.readings}</dd></div>}
            <div><dt>الدفعات</dt><dd>{data.payments}</dd></div>
            <div><dt>المحصّل</dt><dd><bdi>{money(Number(data.paid))}</bdi></dd></div>
            {!!data.reversals && <div><dt>دفعات ملغاة</dt><dd>{data.reversals}</dd></div>}
            {!!data.adjustments && <div><dt>التسويات</dt><dd>{data.adjustments}</dd></div>}
            {data.trial && <div><dt>عائلات ستُحذف من القسم</dt><dd>{data.families}</dd></div>}
          </dl>
          {!!data.kept && <p>ستبقى {data.kept} من العائلات لارتباطها بكشوف أخرى في القسم.</p>}
          {!!data.shared && <p>ستبقى بيانات العائلات المشتركة في الأقسام الأخرى.</p>}
          {!problem && (
            <>
              <p>الحذف نهائي. لن يتغيّر رصيد الصندوق.</p>
              <label className="check">
                <input type="checkbox" checked={checked} disabled={busy} onChange={e => setChecked(e.target.checked)} />
                أؤكد حذف {label} من {departmentLabels[d]}
              </label>
            </>
          )}
        </>
      )}
      {problem && <div role="alert" className="alert err">{problem}</div>}
      <div className="actions">
        <button className="btn ghost" disabled={busy} onClick={close}>إلغاء</button>
        {data && !problem && (
          <button className="btn confirm-remove" disabled={busy || !checked || failed} onClick={remove}>
            نعم، احذف {label}
          </button>
        )}
      </div>
    </dialog>
  );
}
