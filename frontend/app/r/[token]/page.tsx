'use client';
import { useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import CouncilNav from '@/components/CouncilNav';
import Dashboard from '@/components/Dashboard';
import { api } from '@/lib/api';
import { fmtDateTime, money } from '@/lib/format';
import type { Summary } from '@/lib/types';

export default function PublicPage() {
  const { token } = useParams<{ token: string }>();
  const [d, setD] = useState<Summary | null>(null);
  const [err, setErr] = useState('');

  useEffect(() => {
    let latest = 0;
    const load = async () => {
      const request = ++latest;
      try {
        const result = await api<Summary>('/api/public/'+encodeURIComponent(token));
        if (request===latest) {setD(result);setErr('');}
      } catch(e) {
        if (request===latest) {setD(null);setErr((e as Error).message);}
      }
    };
    load();
    const t = setInterval(load, 60000);
    window.addEventListener('focus',load);
    return () => { latest++; clearInterval(t); window.removeEventListener('focus',load); };
  }, [token]);

  if (err && !d) return <div className="center"><div className="card msg">{err}</div></div>;
  if (!d) return <div className="center"><div className="spinner" /></div>;

  return (
    <>
      <CouncilNav token={token} />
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
        <footer className="foot">تُحدّث الأرقام تلقائيًا كل دقيقة.</footer>
      </main>
    </>
  );
}
