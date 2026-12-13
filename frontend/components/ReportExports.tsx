'use client';

import { useState, useEffect } from 'react';
import { api } from '@/lib/api';
import { fmtDate, today } from '@/lib/format';
import { departmentLabels } from '@/lib/building';
import { base, endDate, type Period, type Section } from '@/lib/operations';
import type { Department, Payer } from '@/lib/types';
import type { Report } from '@/lib/report-pdf';
import { FileSpreadsheet, FileText } from 'lucide-react';

export function ReportExports({
  url,
  name,
  disabled = false,
}: {
  url: string;
  name: string;
  disabled?: boolean;
}) {
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  async function download(format: 'xlsx' | 'pdf') {
    if (disabled || busy) return;
    setBusy(format);
    setError('');
    try {
      let file: Blob;
      if (format === 'xlsx') {
        const response = await fetch(url + '&format=xlsx', { cache: 'no-store' });
        if (!response.ok) throw Error((await response.json().catch(() => ({}))).error || 'تعذّر تنزيل الكشف');
        file = await response.blob();
      } else {
        const { reports } = await api<{ reports: Report[] }>(url + '&format=json');
        file = await (await import('@/lib/report-pdf')).createPdf(reports);
      }
      const a = document.createElement('a');
      a.download = name + '.' + format;
      a.href = URL.createObjectURL(file);
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(a.href), 60000);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy('');
    }
  }
  return (
    <div className="actions export-buttons">
      <button className="btn ghost sm inc" disabled={disabled || !!busy} onClick={() => void download('xlsx')}>
        <FileSpreadsheet size={17} aria-hidden />
        {busy === 'xlsx' ? 'جاري التجهيز…' : 'تصدير Excel'}
      </button>
      <button className="btn ghost sm exp" disabled={disabled || !!busy} onClick={() => void download('pdf')}>
        <FileText size={17} aria-hidden />
        {busy === 'pdf' ? 'جاري التجهيز…' : 'تصدير PDF'}
      </button>
      {error && (
        <small role="alert" className="exp">
          {error}
        </small>
      )}
    </div>
  );
}

export function ManagerExports({ sections }: { sections: Section[] }) {
  const [scope, choose] = useState('all');
  const [periods, store] = useState<Partial<Record<Department, Period[]>>>({});
  const [selected, set] = useState<Partial<Record<Department, number>>>({});
  const [error, fail] = useState('');
  useEffect(() => {
    let active = true;
    Promise.all(
      sections.map(
        async (s) =>
          [
            s.department,
            (await api<{ periods: Period[] }>(base + '/' + s.department + '/periods')).periods,
          ] as const
      )
    )
      .then((values) => {
        if (active) {
          store(Object.fromEntries(values));
          fail('');
        }
      })
      .catch((e) => {
        if (active) fail(e.message);
      });
    return () => {
      active = false;
    };
  }, [sections]);
  const visible = sections.filter((s) => scope === 'all' || scope === s.department);
  const query = new URLSearchParams();
  const current = (d: Department) => periods[d]?.find((p) => p.id === selected[d])?.id ?? periods[d]?.[0]?.id;
  for (const { department: d } of visible) if (current(d)) query.set(d, String(current(d)));
  return (
    <section className="card">
      <h3>تصدير كشوف التحصيل</h3>
      <p className="muted">
        اختر أسبوع كل قسم مياه وشهر الخدمات. لكل قسم ورقة مستقلة في Excel وصفحات خاصة في PDF.
      </p>
      <div className="fgrid">
        <label>
          مسؤول التحصيل
          <select value={scope} onChange={(e) => choose(e.target.value)} className="input">
            <option value="all">جميع مسؤولي التحصيل</option>
            {sections.map((s) => (
              <option value={s.department} key={s.department}>
                {departmentLabels[s.department]} · {s.payer.name}
              </option>
            ))}
          </select>
        </label>
        {visible.map(({ department: d }) => (
          <label key={d}>
            {departmentLabels[d]}
            <select
              aria-label={'كشف ' + departmentLabels[d]}
              className="input"
              value={current(d) ?? ''}
              onChange={(e) => set({ ...selected, [d]: Number(e.target.value) })}
              disabled={!periods[d]?.length}
            >
              {!periods[d]?.length && <option value="">{!periods[d] ? 'تحميل…' : 'لا توجد فترات'}</option>}
              {periods[d]?.map((p) => (
                <option key={p.id} value={p.id}>
                  {fmtDate(p.starts)} — {fmtDate(p.ends)}
                </option>
              ))}
            </select>
          </label>
        ))}
      </div>
      {error && (
        <p className="exp" role="alert">
          {error}
        </p>
      )}
      {query.size > 0 && query.size < visible.length && (
        <p className="muted">يقتصر التصدير على الأقسام التي لها فترات مسجّلة.</p>
      )}
      <ReportExports
        url={base + '/reports/collection?' + query.toString()}
        disabled={!query.size || !!error}
        name={'collections-' + scope}
      />
    </section>
  );
}

export function FinanceExports({ payers }: { payers: Payer[] }) {
  const [payer, setPayer] = useState('');
  const [from, setFrom] = useState(() => today().slice(0, 7) + '-01');
  const [to, setTo] = useState(() => endDate(today().slice(0, 7) + '-01', true));
  const valid = !!from && !!to && from <= to;
  const query = new URLSearchParams({ from, to });
  if (payer) query.set('payer', payer);
  return (
    <details className="card finance-export">
      <summary>تصدير الحركات حسب مسؤول الدفع والفترة</summary>
      <div className="fgrid">
        <label>
          حساب التصدير
          <select className="input" value={payer} onChange={(e) => setPayer(e.target.value)}>
            <option value="">كل مسؤولي الدفع</option>
            {payers.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          من تاريخ
          <input className="input" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
        </label>
        <label>
          إلى تاريخ
          <input className="input" type="date" value={to} onChange={(e) => setTo(e.target.value)} />
        </label>
      </div>
      {!valid && (
        <p className="exp" role="alert">
          حدّد تواريخ صحيحة.
        </p>
      )}
      <ReportExports
        disabled={!valid}
        url={'/api/admin/reports/transactions?' + query.toString()}
        name={'finance-' + from + '-' + to}
      />
    </details>
  );
}
