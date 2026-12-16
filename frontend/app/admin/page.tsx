'use client';
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { Eye, Plus, Hand } from 'lucide-react';
import Dashboard from '@/components/Dashboard';
import { useAuth } from '@/components/auth';
import { api } from '@/lib/api';
import { fmtDateTime } from '@/lib/format';
import type { Summary } from '@/lib/types';

export default function Overview() {
  const { user } = useAuth();
  const [error, setError] = useState('');
  const [d, setD] = useState<Summary | null>(null);
  const latest = useRef(0);
  const load = () => {
    const id = ++latest.current;
    api<Summary>('/api/admin/summary').then(data => {
      if (id === latest.current) {setD(data);setError('');}
    }).catch(e => {
      if (id === latest.current) setError(e.message || 'تعذر تحميل البيانات');
    });
  };
  useEffect(() => {
    load();
    const timer = setInterval(() => { if (!document.hidden) load(); }, 60000);
    window.addEventListener('focus', load);
    window.addEventListener('pageshow', load);
    return () => {
      latest.current++;
      clearInterval(timer);
      window.removeEventListener('focus', load);
      window.removeEventListener('pageshow', load);
    };
  }, []);
  if (error) return <div className="card" role="alert"><p>{error}</p><button className="btn gold" onClick={load}>إعادة المحاولة</button></div>;
  if (!d) return <div className="center"><div className="spinner" /></div>;
  return (
    <>
      <div className="head top">
        <div><h2><Hand size={22} aria-hidden="true" /> أهلًا {user?.name}</h2><p className="muted">آخر تحديث: {fmtDateTime(d.updatedAt)}</p></div>
        <div className="actions">
          <Link className="btn gold" href="/admin/transactions"><Plus size={18} />حركة جديدة</Link>
          <Link className="btn ghost" href={`/r/${d.token}`} target="_blank"><Eye size={18} />صفحة الأعضاء</Link>
        </div>
      </div>
      <Dashboard d={d} showBalance />
    </>
  );
}
