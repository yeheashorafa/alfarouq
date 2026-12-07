'use client';
import { useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import { ShieldCheck } from 'lucide-react';
import Dashboard from '@/components/Dashboard';
import { api } from '@/lib/api';
import { fmtDateTime, money } from '@/lib/format';
import type { Summary } from '@/lib/types';

export default function PublicPage() {
  const { token } = useParams<{ token: string }>();
  const [d, setD] = useState<Summary | null>(null);
  const [err, setErr] = useState('');

  useEffect(() => {
    let on = true;
    const load = () => api<Summary>(`/api/public/${token}`).then((x) => { if (on) { setD(x); setErr(''); } }).catch((e) => { if (on) { setErr(e.message); if (e.status === 404 || e.status === 401) setD(null); } });
    load();
    const t = setInterval(load, 60000);
    return () => { on = false; clearInterval(t); };
  }, [token]);

  if (err && !d) return <div className="center"><div className="card msg">{err}</div></div>;
  if (!d) return <div className="center"><div className="spinner" /></div>;

  return (
    <>
      <header className="hero">
        <div className="container">
          <div className="hrow">
            <img className="logo" src="/logo.jpg" alt="شعار العمارة" />
            <div>
              <h1>{d.building}</h1>
              <p>الكشف المالي الشفاف · للاطلاع فقط</p>
            </div>
            <div className="meta">
              <span className="live"><i />آخر تحديث: {fmtDateTime(d.updatedAt)}</span>
              {d.officer && <span><ShieldCheck size={14} /> المسؤول المالي: <b>{d.officer}</b></span>}
            </div>
          </div>
          <div className="bigbal">
            <small>الرصيد الحالي للصندوق</small>
            <strong>{money(d.balance)}</strong>
          </div>
        </div>
      </header>
      <main className="container page">
        {err && <div role="alert" className="alert err">تعذر تحديث البيانات: {err}</div>}
        <Dashboard d={d} />
        <footer className="foot">كل حركة مسجلة بتاريخها، والحركات لا تُحذف بل تُلغى مع بقاء أثرها في السجل.</footer>
      </main>
    </>
  );
}
