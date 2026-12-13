'use client';
import { useCallback, useEffect, useState, useRef } from 'react';
import Link from 'next/link';
import { useAuth } from '@/components/auth';
import { departmentLabels } from '@/lib/building';
import { api } from '@/lib/api';
import type { Payer } from '@/lib/types';
import { base, type Section, type Run } from '@/lib/operations';
import { ManagerExports } from '@/components/ReportExports';
import { Handover, Totals } from '@/components/BuildingSummary';
import { money } from '@/lib/format';
import { ArrowLeft, Droplets, Building2 } from 'lucide-react';
export default function BuildingIndex() {
  const { user } = useAuth(),
    admin = user?.role === 'admin',
    allowed = admin || user?.role === 'finance';
  const [sections, setSections] = useState<Section[]>([]),
    [payers, setPayers] = useState<Payer[]>([]);
  const [msg, setMsg] = useState(''),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const load = useCallback(async () => {
    if (!allowed) return;
    const [data, list] = await Promise.all([
      api<{ sections: Section[] }>(base + '/finance'),
      admin ? api<{ payers: Payer[] }>('/api/admin/payers') : { payers: [] },
    ]);
    setSections(data.sections);
    setPayers(list.payers);
  }, [admin, allowed]);
  useEffect(() => {
    void load().catch((e) => setError(e.message));
  }, [load]);
  const run: Run = async (fn, message) => {
    if (pending.current) return false;
    pending.current = true;
    setBusy(true);
    setError('');
    setMsg('');
    try {
      await fn();
      await load();
      setMsg(message || 'تم الحفظ');
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    } finally {
      setBusy(false);
      pending.current = false;
    }
  };
  if (!allowed) return <p>غير مصرح</p>;
  const total = (key: 'available' | 'collected' | 'pending' | 'accepted' | 'outstanding') =>
    sections.reduce((s, d) => s + Math.round(d[key] * 100), 0) / 100;
  return (
    <div className="building">
      <div className="head top">
        <div>
          <h2>التحصيل والتسليم</h2>
          <span className="muted">يُسجّل المدخول في الصندوق عند تأكيد الاستلام فقط.</span>
        </div>
        <button className="btn ghost" disabled={busy} onClick={() => void run(async () => {}, 'تم التحديث')}>
          تحديث
        </button>
      </div>
      {error && (
        <p className="alert err" role="alert">
          {error}
        </p>
      )}
      {msg && (
        <p role="status" className="alert ok">
          {msg}
        </p>
      )}
      {!sections.length && !error && <p role="status">جارٍ تحميل الأقسام…</p>}
      {!!sections.length && (
        <>
          <Totals
            items={[
              ['إجمالي التحصيل', total('collected')],
              ['قيد التسليم', total('pending')],
              ['وصل للصندوق', total('accepted')],
              ['متاح للتسليم', total('available')],
              ['مستحقات العائلات', total('outstanding')],
            ]}
          />
          <div className="building-grid">
            {sections.map((s) => (
              <section className="card section-card" key={s.department}>
                <Link className="department-link" href={'/admin/building/' + s.department}>
                  {s.department === 'services' ? <Building2 aria-hidden /> : <Droplets aria-hidden />}
                  <h3>{departmentLabels[s.department]}</h3>
                  <ArrowLeft size={18} aria-hidden />
                </Link>
                <p className="muted">
                  {s.payer.name || 'لم يُربط المسؤول'} · {s.active} اشتراك نشط
                </p>
                <div className="st">
                  <span>التحصيل</span>
                  <bdi>{money(s.collected)}</bdi>
                </div>
                <div className="st">
                  <span>قيد التسليم</span>
                  <bdi>{money(s.pending)}</bdi>
                </div>
                <div className="st">
                  <span>المستلم</span>
                  <bdi>{money(s.accepted)}</bdi>
                </div>
                <div className="st">
                  <span>متاح للتسليم</span>
                  <bdi>{money(s.available)}</bdi>
                </div>
                <div className="st">
                  <span>المستحقات</span>
                  <bdi>{money(s.outstanding)}</bdi>
                </div>
                {admin && (
                  <details>
                    <summary>ربط مسؤول الدفع</summary>
                    <label>
                      مسؤول {departmentLabels[s.department]}
                      <select
                        className="input"
                        value={s.payer.id ?? ''}
                        disabled={busy}
                        onChange={(e) => {
                          const payer_id = Number(e.target.value);
                          if (payer_id && confirm('تغيير مسؤول الدفع للتسليمات القادمة؟'))
                            void run(() =>
                              api(base + '/' + s.department + '/payer', { method: 'PATCH', body: { payer_id } })
                            );
                        }}
                      >
                        <option value="" disabled>
                          اختر المسؤول
                        </option>
                        {payers.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name}
                          </option>
                        ))}
                      </select>
                    </label>
                  </details>
                )}
              </section>
            ))}
          </div>
          <ManagerExports sections={sections} />
          <section className="card">
            <h3>طلبات بانتظار الاستلام</h3>
            {!total('pending') && <p className="muted">لا توجد طلبات معلّقة.</p>}
            {sections.map((s) =>
              s.transfers
                .filter((t) => t.status === 'pending')
                .map((t) => (
                  <div key={t.id}>
                    <h4>{departmentLabels[s.department]}</h4>
                    <Handover t={t} run={run} busy={busy} manager />
                  </div>
                ))
            )}
          </section>
        </>
      )}
    </div>
  );
}
