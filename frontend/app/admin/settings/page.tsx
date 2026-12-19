'use client';
import { useEffect, useState } from 'react';
import { Copy, RefreshCw } from 'lucide-react';
import { useAuth } from '@/components/auth';
import { api } from '@/lib/api';
import { money } from '@/lib/format';
import type { Payer } from '@/lib/types';

export default function SettingsPage() {
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin';
  const [s, setS] = useState({ building: '', officer: '', opening: '0', token: '' });
  const [payers, setPayers] = useState<Payer[]>([]);
  const [np, setNp] = useState({ name: '', duty: '' });
  const [pw, setPw] = useState({ current: '', next: '' });
  const [confirm, setConfirm] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; m: string } | null>(null);
  const flash = (ok: boolean, m: string) => { setMsg({ ok, m }); setTimeout(() => setMsg(null), 3500); };
  const link = typeof window !== 'undefined' ? `${location.origin}/r/${s.token}` : '';

  const load = () => Promise.all([
    api<{ building: string; officer: string; opening: number; token: string }>('/api/admin/settings'),
    api<{ payers: Payer[] }>('/api/admin/payers'),
  ]).then(([a, b]) => { setS({ ...a, opening: String(a.opening) }); setPayers(b.payers); });
  useEffect(() => { load().catch(() => {}); }, []);

  const run = async (fn: () => Promise<unknown>, ok: string) => { try { await fn(); flash(true, ok); load(); } catch (x) { flash(false, (x as Error).message); } };

  return (
    <>
      <div className="head top"><h2>الإعدادات</h2></div>
      {msg && <div className={`alert ${msg.ok ? 'ok' : 'err'}`}>{msg.m}</div>}

      <section className="card">
        <h3>رابط صفحة الأعضاء</h3>
        <p className="muted">شارك هذا الرابط مع المجلس فقط. كل من يملكه يستطيع الاطلاع على أسماء العائلات وديونها وقراءاتها ودفعاتها. الملاحظات الخاصة مخفية.</p>
        <div className="copy"><input className="input" dir="ltr" aria-label="رابط صفحة الأعضاء" readOnly value={link} />
          <button className="btn gold" onClick={() => navigator.clipboard.writeText(link).then(() => flash(true, 'تم نسخ الرابط'))}><Copy size={17} />نسخ</button></div>
        {isAdmin && (confirm ? (
          <div className="inl" style={{ marginTop: 10 }}>
            <span className="muted">سيتوقف الرابط القديم عن العمل. متأكد؟</span>
            <button className="btn sm danger" onClick={() => { setConfirm(false); run(() => api('/api/admin/share/regenerate', { method: 'POST', body: {} }), 'تم إنشاء رابط جديد'); }}>نعم، أنشئ رابطًا جديدًا</button>
            <button className="btn sm ghost" onClick={() => setConfirm(false)}>تراجع</button>
          </div>
        ) : <button className="btn sm ghost" style={{ marginTop: 10 }} onClick={() => setConfirm(true)}><RefreshCw size={15} />إنشاء رابط جديد</button>)}
      </section>

      {isAdmin && (
        <section className="card" style={{ marginTop: 14 }}>
          <h3>بيانات اللوحة</h3>
          <div className="fgrid">
            <label>اسم العمارة<input className="input" value={s.building} onChange={(e) => setS({ ...s, building: e.target.value })} /></label>
            <label>اسم المسؤول المالي (داخلي)<input className="input" value={s.officer} onChange={(e) => setS({ ...s, officer: e.target.value })} /></label>
            <label>الرصيد الافتتاحي (₪)<input className="input" type="number" step="0.01" value={s.opening} onChange={(e) => setS({ ...s, opening: e.target.value })} /></label>
          </div>
          <button className="btn gold" onClick={() => run(() => api('/api/admin/settings', { method: 'PUT', body: { building: s.building, officer: s.officer, opening: Number(s.opening) } }), 'تم الحفظ')}>حفظ</button>
        </section>
      )}

      <section className="card" style={{ marginTop: 14 }}>
        <h3>مسؤولو الدفع</h3>
        <ul className="plist">{payers.map((p) => <li key={p.id}><b>{p.name}</b><span className="tag">{p.duty}</span></li>)}</ul>
        {isAdmin && (
          <div className="fgrid" style={{ marginTop: 10 }}>
            <label>الاسم<input className="input" value={np.name} onChange={(e) => setNp({ ...np, name: e.target.value })} /></label>
            <label>المهمة<input className="input" value={np.duty} onChange={(e) => setNp({ ...np, duty: e.target.value })} /></label>
            <button className="btn gold" onClick={() => run(async () => { await api('/api/admin/payers', { body: np }); setNp({ name: '', duty: '' }); }, 'تمت الإضافة')}>إضافة مسؤول دفع</button>
          </div>
        )}
      </section>

      {isAdmin && (
        <section className="card" style={{ marginTop: 14 }}>
          <h3>نسخة احتياطية</h3>
          <p className="muted">حمّل تصدير JSON لبيانات النظام واحتفظ به في مكان آمن. يتضمن بيانات حساسة. تتم الاستعادة من الخادم إلى قاعدة MySQL فارغة مع فحص سلامة النسخة.</p>
          <div className="actions"><a className="btn ghost" href="/api/admin/backup" download>تنزيل نسخة JSON</a></div>
          <IntegrityCheck />
        </section>
      )}

      <section className="card" style={{ marginTop: 14 }}>
        <h3>تغيير كلمة مروري</h3>
        <div className="fgrid">
          <label>الحالية<input className="input" type="password" value={pw.current} onChange={(e) => setPw({ ...pw, current: e.target.value })} /></label>
          <label>الجديدة (8 أحرف+)<input className="input" type="password" value={pw.next} onChange={(e) => setPw({ ...pw, next: e.target.value })} /></label>
        </div>
        <button className="btn gold" onClick={() => run(async () => { await api('/api/auth/password', { body: pw }); setPw({ current: '', next: '' }); }, 'تم تغيير كلمة المرور')}>تغيير</button>
      </section>
    </>
  );
}

type CheckResult = {
  checks: number; disabled: number; relations: number; badLinks: number;
  violations: number; collation: number;
  review: { similarDeductions: number; paymentEvents: number; receipts: number; received: string; credited: string };
};

function IntegrityCheck() {
  const [report, show] = useState<CheckResult | null>(null);
  const [busy, wait] = useState(false);
  const [error, fail] = useState(false);
  async function check() {
    wait(true);
    fail(false);
    show(null);
    try { show(await api<CheckResult>('/api/admin/integrity')); }
    catch { fail(true); }
    finally { wait(false); }
  }
  const review = report?.review;
  return (
    <div className="mode-info">
      <h3>سلامة قاعدة البيانات</h3>
      <p>يفحص القاعدة المتصلة بالموقع فقط. لا يعدّل البيانات ولا يفحص ملف النسخة المنزّل.</p>
      <button className="btn ghost sm" disabled={busy} onClick={check}>
        {busy ? 'جارٍ الفحص…' : 'فحص قاعدة البيانات'}
      </button>
      {error && <p role="alert" className="exp">تعذّر إكمال الفحص. اطلب مراجعة إعدادات القاعدة.</p>}
      {report && review && (
        <div role="status">
          <p>{report.checks === 6 && !report.disabled ? 'قيود حماية القيم الستة مفعّلة.' : 'بعض قيود الحماية ناقصة أو معطّلة.'}
            {' '}{report.badLinks ? 'توجد علاقات تحتاج مراجعة.' : 'تطابقت العلاقات الـ' + report.relations + '.'}</p>
          {!!report.violations && <p className="exp">توجد بيانات مخالفة أو روابط مفقودة. راجع تقرير الفحص قبل الاستعادة.</p>}
          {!!report.collation && <p className="exp">يختلف ترتيب نصوص البنود عن المطلوب. راجع دعم قاعدة البيانات.</p>}
          <p>مجموع الدفعات الأصلية غير الملغاة <bdi>{money(Number(review.received))}</bdi>،
            والمعتمد في الكشوف بعد التقريب <bdi>{money(Number(review.credited))}</bdi>. لا يُضاف الفرق للصندوق.</p>
          {review.paymentEvents !== review.receipts &&
            <p>سجل التعديلات فيه {review.paymentEvents} عملية تسجيل دفع، وعدد الإيصالات المحفوظة {review.receipts}. راجع عمليات حذف التجارب قبل إجراء أي تسوية.</p>}
          {!!review.similarDeductions &&
            <p>يوجد تشابه في بعض الخصومات. راجع «مديونات العمارة» للتأكد من أن تكرار المبلغ في اليوم نفسه مقصود.</p>}
        </div>
      )}
    </div>
  );
}
