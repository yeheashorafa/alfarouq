import { useState } from 'react';
import type { Department } from '@/lib/types';
import { base, type Period, type Run } from '@/lib/operations';
import { money, fmtDate } from '@/lib/format';
import { Download } from 'lucide-react';

type Preview = {
  digest: string;
  count: number;
  replayed?: boolean;
  imported?: boolean;
  preview?: { name: string; ref: string; reading: number; amount: string; active?: boolean }[];
};
const mime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

export default function BuildingExcel({
  department,
  period,
  manager,
  run,
  busy,
}: {
  department: Department;
  period?: Period;
  manager: boolean;
  run: Run;
  busy: boolean;
}) {
  const url = base + '/' + department;
  const [readings, setReadings] = useState(false),
    [file, setFile] = useState<File | null>(null),
    [preview, setPreview] = useState<Preview | null>(null);
  const [version, setVersion] = useState(0);
  const selected = period ? '?period=' + period.id : '';
  const reset = () => {
    setPreview(null);
    setFile(null);
    setVersion((v) => v + 1);
  };
  async function upload(save: boolean) {
    if (!file) return;
    const copy = file;
    const result = await run(
      async () => {
        const params = new URLSearchParams();
        if (readings && period) params.set('period', String(period.id));
        if (save && preview) params.set('confirm', preview.digest);
        if (copy.size > 1048576 || !copy.name.toLowerCase().endsWith('.xlsx'))
          throw Error('اختر ملف xlsx حتى 1 ميجابايت');
        const res = await fetch(url + '/import/' + (readings ? 'readings' : 'families') + '?' + params, {
          method: 'POST',
          headers: { 'Content-Type': mime },
          body: copy,
          credentials: 'same-origin',
        });
        const data = (await res.json()) as Preview & { error?: string };
        if (!res.ok) throw Error(data.error || 'تعذر الاستيراد');
        if (data.replayed) throw Error('تم استيراد هذا الملف مسبقًا');
        setPreview(save ? null : data);
      },
      save ? 'تم استيراد البيانات' : 'راجع الصفوف قبل تأكيد الاستيراد'
    );
    if (save && result) reset();
  }
  return (
    <div className="building-block">
      <section className="card">
        <h3>تصدير ملفات Excel</h3>
        <div className="actions">
          {[
            ['families', 'بيانات الاشتراكات'],
            ['balances', 'الأرصدة الحالية'],
            ['transfers', 'سجل التسليمات'],
            ...(period ? [['period' + selected, 'كشف ' + fmtDate(period.starts)]] : []),
          ].map(([target, name]) => (
            <a key={target} className="btn ghost" href={url + '/excel/' + target} download>
              <Download size={16} aria-hidden />
              {name}
            </a>
          ))}
        </div>
      </section>
      {manager && (
        <section className="card">
          <h3>استيراد بيانات من Excel</h3>
          <label>
            نوع الاستيراد
            <select
              className="input"
              disabled={busy}
              value={readings ? 'readings' : 'families'}
              onChange={(e) => {
                setReadings(e.target.value === 'readings');
                reset();
              }}
            >
              <option value="families">عائلات وأرصدة افتتاحية</option>
              {department !== 'services' && period?.status === 'open' && (
                <option value="readings">قراءات أسبوع {fmtDate(period.starts)}</option>
              )}
            </select>
          </label>
          <p className="muted">
            {readings
              ? 'أدخل القراءة الحالية أمام العائلة في القالب. يُتجاوز الصف الفارغ وتُحفظ القراءات الجديدة فقط.'
              : 'يُضاف كل صف كاشتراك جديد. استخدم 1 للنشط أو 0 للمستثنى. اترك القراءة فارغة للخدمات. اكتب المرجع كنص للحفاظ على الأصفار.'}
          </p>
          <a
            className="btn ghost"
            href={url + '/excel/' + (readings ? 'readings' + selected : 'template')}
            download
          >
            تنزيل قالب {readings ? 'القراءات' : 'العائلات'}
          </a>
          <div className="fgrid">
            <label>
              ملف Excel ‏(.xlsx)
              <input
                key={version}
                className="input"
                type="file"
                accept=".xlsx"
                disabled={busy}
                onChange={(e) => {
                  setFile(e.target.files?.[0] || null);
                  setPreview(null);
                }}
              />
            </label>
          </div>
          <p className="muted">ورقة واحدة، حتى 500 صف و1 ميجابايت. استخدم قيمًا مباشرة دون معادلات.</p>
          <button className="btn gold" disabled={busy || !file} onClick={() => void upload(false)}>
            معاينة البيانات
          </button>
          {preview?.preview && (
            <>
              <h4>عدد الصفوف المراد حفظها ({preview.count})</h4>
              <div className="preview-list" tabIndex={0} role="region" aria-label="معاينة الصفوف">
                <table className="tbl">
                  <thead>
                    <tr>
                      <th>العائلة</th>
                      <th>المرجع</th>
                      <th>القراءة</th>
                      <th>{readings ? 'المبلغ' : 'الرصيد السابق'}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {preview.preview.map((r, i) => (
                      <tr key={i}>
                        <td data-label="العائلة">
                          {r.name}
                          {r.active === false ? ' · موقوف' : ''}
                        </td>
                        <td data-label="المرجع">{r.ref}</td>
                        <td data-label="القراءة">{r.reading}</td>
                        <td data-label="المبلغ">{money(Number(r.amount))}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="actions">
                <button className="btn gold" disabled={busy} onClick={() => void upload(true)}>
                  تأكيد الاستيراد
                </button>
                <button className="btn ghost" disabled={busy} onClick={reset}>
                  إلغاء
                </button>
              </div>
            </>
          )}
        </section>
      )}
    </div>
  );
}
