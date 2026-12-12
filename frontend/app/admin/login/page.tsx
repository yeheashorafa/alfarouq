'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { api } from '@/lib/api';
import {isDepartment} from '@/lib/building';
import type {User} from '@/lib/types';

export default function Login() {
  const router = useRouter();
  const [u, setU] = useState('');
  const [p, setP] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true); setErr('');
    try { const {user}=await api<{user:User}>('/api/auth/login', { body: { username: u, password: p } }); router.replace(isDepartment(user.role)?'/admin/building/'+user.role:'/admin'); }
    catch (x) { setErr((x as Error).message); setBusy(false); }
  };

  return (
    <div className="login">
      <div className="lbrand">
        <img src="/logo.jpg" alt="شعار عمارة الفاروق" />
        <h1>عمارة الفاروق</h1>
        <p>نظام إدارة العمارة</p>
      </div>
      <div className="lform">
        <form onSubmit={submit} className="card lcard">
          <h2>تسجيل الدخول</h2>
          <label>اسم المستخدم<input className="input" value={u} onChange={(e) => setU(e.target.value)} autoComplete="username" autoCapitalize="none" required /></label>
          <label>كلمة المرور<input className="input" type="password" value={p} onChange={(e) => setP(e.target.value)} autoComplete="current-password" required /></label>
          {err && <div className="alert err">{err}</div>}
          <button className="btn gold" disabled={busy}>{busy ? 'جارٍ الدخول…' : 'دخول'}</button>
        </form>
      </div>
    </div>
  );
}
